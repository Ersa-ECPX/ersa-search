//! Ersa Intelligence on the session bus. It alone holds the model and the settings: the launcher, the desktop, the editors and
//! Deck are its clients. `org.ersa.Intelligence1` does the work; `org.ersa.Deck.Provider1` is its page in Deck.
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use futures_util::future::{Either, select};
use glib::variant::ToVariant;
use serde_json::{Value, json};

use crate::chatgpt;
use crate::intelligence::{Intelligence, Reply};
use crate::models::{self, Model};
use crate::progress::{self, Measure};
use crate::settings;

pub const NAME: &str = "org.ersa.Intelligence1";
pub const PATH: &str = "/org/ersa/Intelligence";
pub const PROVIDER: &str = "org.ersa.Deck.Provider1";

const XML: &str = r#"<node>
  <interface name="org.ersa.Intelligence1">
    <method name="GetStatus"><arg name="status" type="a{sv}" direction="out"/></method>
    <method name="Transform">
      <arg name="task" type="s" direction="in"/><arg name="text" type="s" direction="in"/>
      <arg name="result" type="s" direction="out"/>
    </method>
    <method name="Ask">
      <arg name="text" type="s" direction="in"/><arg name="actions" type="as" direction="in"/>
      <arg name="kind" type="s" direction="out"/><arg name="reply" type="s" direction="out"/>
      <arg name="sources" type="a(ss)" direction="out"/>
    </method>
    <method name="Chat">
      <arg name="history" type="a(ss)" direction="in"/>
      <arg name="reply" type="s" direction="out"/><arg name="sources" type="a(ss)" direction="out"/>
    </method>
    <method name="Cancel"/>
    <signal name="Changed"/>
  </interface>
  <interface name="org.ersa.Deck.Provider1">
    <method name="Describe"><arg name="page" type="s" direction="out"/></method>
    <method name="Set"><arg name="id" type="s" direction="in"/><arg name="value" type="v" direction="in"/></method>
    <method name="Run"><arg name="id" type="s" direction="in"/></method>
    <signal name="Changed"/>
    <signal name="Progress"><arg name="id" type="s"/><arg name="value" type="d"/><arg name="text" type="s"/></signal>
  </interface>
</node>"#;

const MODELS: [&str; 4] = [
    models::DEFAULT,
    models::BALANCED,
    "ggml-org/Qwen3.5-0.8B-GGUF:Q8_0",
    "ggml-org/LFM3-1.7B-GGUF:Q8_0",
];

struct Service {
    connection: gio::DBusConnection,
    intelligence: Intelligence,
    task: RefCell<Option<settings::Task>>,
    message: RefCell<String>,
    // What the running download is measured by, and its full size once the server has said.
    measure: RefCell<Measure>,
    total: std::cell::Cell<Option<u64>>,
    // Set to stop waiting for the browser.
    signing_in: RefCell<Option<Arc<AtomicBool>>>,
    // One sender per caller, to drop the request it is waiting for.
    waiting: RefCell<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
}

fn ready() -> bool {
    let model = models::selected();
    settings::enabled()
        && if settings::chatgpt() {
            chatgpt::signed_in()
        } else {
            model.ready() && !model.removed()
        }
}

fn open_in_browser(url: &str) {
    if let Err(error) = gio::AppInfo::launch_default_for_uri(url, None::<&gio::AppLaunchContext>) {
        eprintln!("Ersa Intelligence: {error}");
    }
}

fn id(model: &Model) -> String {
    match model {
        Model::Hub(id) => format!("hf:{id}"),
        Model::File(path) => format!("file:{}", path.display()),
    }
}

impl Service {
    fn changed(&self) {
        for interface in [NAME, PROVIDER] {
            let _ = self
                .connection
                .emit_signal(None, PATH, interface, "Changed", None);
        }
    }

    fn busy(&self, key: &str) -> bool {
        self.task
            .borrow()
            .as_ref()
            .is_some_and(|task| task.key == key)
    }

    fn start(self: &Rc<Self>, key: &'static str) -> Result<(), String> {
        if self.task.borrow().is_some() {
            return Err("Wait for the current download, or cancel it.".into());
        }
        let measure = Measure::of(key);
        *self.task.borrow_mut() = Some(settings::start(key)?);
        *self.measure.borrow_mut() = measure;
        self.total.set(None);
        if key != "delete" {
            let service = self.clone();
            glib::spawn_future_local(async move {
                if let Ok(total) = gio::spawn_blocking(move || progress::expected(key)).await
                    && service.busy(key)
                {
                    service.total.set(total);
                }
            });
        }
        *self.message.borrow_mut() = match key {
            "delete" => "Deleting the model…",
            _ => "Downloading…",
        }
        .into();
        let service = self.clone();
        glib::timeout_add_local(Duration::from_millis(500), move || service.poll());
        Ok(())
    }

    fn poll(&self) -> glib::ControlFlow {
        let mut task = self.task.borrow_mut();
        let Some(job) = task.as_mut() else {
            return glib::ControlFlow::Break;
        };
        let ok = match job.child.try_wait() {
            Ok(None) => {
                if job.key != "delete" {
                    let (value, text) = self.progress();
                    let parameters = ("progress", value, text).to_variant();
                    let _ = self.connection.emit_signal(
                        None,
                        PATH,
                        PROVIDER,
                        "Progress",
                        Some(&parameters),
                    );
                }
                return glib::ControlFlow::Continue;
            }
            result => result.is_ok_and(|code| code.is_some_and(|code| code.success())),
        };
        let mut message = match (job.key, ok) {
            ("delete", false) => {
                "Could not delete this model. Check that llama is running and the model is idle."
            }
            ("delete", true) => "Model deleted.",
            (_, false) => "Setup failed. Check your connection and try again.",
            (_, true) => "Downloaded.",
        };
        if ok
            && let Some(model) = &job.model
            && model.mark_removed(job.key == "delete").is_err()
        {
            message = "Could not update the saved model status.";
        }
        *self.message.borrow_mut() = message.into();
        task.take();
        drop(task);
        self.intelligence.stop();
        self.changed();
        glib::ControlFlow::Break
    }

    fn progress(&self) -> (f64, String) {
        progress::describe(self.measure.borrow().arrived(), self.total.get())
    }

    fn status(&self) -> glib::Variant {
        let status: HashMap<&str, glib::Variant> = HashMap::from([
            ("Enabled", settings::enabled().to_variant()),
            ("Ready", ready().to_variant()),
            ("WebSearch", settings::web_enabled().to_variant()),
            (
                "Model",
                if settings::chatgpt() {
                    chatgpt::label().to_variant()
                } else {
                    models::selected().label().to_variant()
                },
            ),
            ("Online", settings::chatgpt().to_variant()),
            ("BottomRight", settings::bottom_right().to_variant()),
        ]);
        (status,).to_variant()
    }

    fn describe(&self) -> String {
        let selected = models::selected();
        let downloaded = selected.ready() && !selected.removed();
        let enabled = settings::enabled();
        let idle = self.task.borrow().is_none();
        let mut choices: Vec<Model> = MODELS.iter().map(|id| Model::Hub((*id).into())).collect();
        if !choices.contains(&selected) {
            choices.push(selected.clone());
        }
        let choices: Vec<Value> = choices
            .iter()
            .map(|model| json!([id(model), model.label()]))
            .collect();
        // A download button becomes Cancel while its own download runs.
        let download = |key: &str, title: &str, detail: &str, have: bool| {
            let running = self.busy(key);
            json!({"kind": "action", "id": if running { "cancel" } else { key }, "title": title, "subtitle": detail,
                "label": if running { "Cancel" } else if have { "Installed" } else { "Download" },
                "sensitive": running || (enabled && idle && !have)})
        };
        let mut model_rows = vec![
            json!({"kind": "choice", "id": "model", "title": "Language model", "value": id(&selected),
                "choices": choices, "sensitive": enabled && idle}),
            download(
                "model",
                &selected.label(),
                "Stays on this computer",
                downloaded,
            ),
            json!({"kind": "entry", "id": "hub", "title": "Another Hugging Face model (owner/repo:quant)", "value": "",
                "sensitive": enabled && idle}),
            json!({"kind": "file", "id": "file", "title": "A GGUF file on this computer", "label": "Choose…",
                "patterns": ["*.gguf", "*.GGUF"], "sensitive": enabled && idle}),
        ];
        if downloaded && matches!(selected, Model::Hub(_)) {
            model_rows.push(json!({"kind": "action", "id": "delete", "title": "Delete the downloaded model",
                "label": "Delete", "destructive": true, "sensitive": idle,
                "confirm": format!("Remove {} from the shared llama.cpp cache? Other apps may need to download it again.",
                    selected.label())}));
        }
        let switched_on = enabled && (downloaded || self.busy("model") || settings::chatgpt());
        // The bar sits under the button that started the download.
        let bar = |title: String| {
            let (value, text) = self.progress();
            json!({"kind": "progress", "id": "progress", "title": title, "subtitle": text, "value": value})
        };
        if self.busy("model") {
            model_rows.insert(2, bar(format!("Downloading {}", selected.label())));
        }
        let voice = crate::asr::selected();
        let mut languages: Vec<_> = crate::asr::LANGUAGES.iter().collect();
        languages.sort_by_key(|language| language.name);
        let mut voice_rows = vec![
            json!({"kind": "choice", "id": "voice-language", "title": "Speech language", "value": voice.code,
                "choices": languages.iter().map(|language| json!([language.code, language.name])).collect::<Vec<_>>(),
                "sensitive": enabled && idle}),
            download(
                "tinyasr",
                "Voice input",
                &format!("TinyASR · {}", voice.name),
                settings::ready("tinyasr"),
            ),
            download(
                "piper",
                "Spoken replies",
                "Piper · Lessac",
                settings::ready("piper"),
            ),
        ];
        if self.busy("tinyasr") {
            voice_rows.insert(2, bar(format!("Downloading {}", voice.name)));
        } else if self.busy("piper") {
            voice_rows.push(bar("Setting up Piper".into()));
        }
        let source = if !settings::search("searxng").is_empty() {
            "Through your SearXNG instance"
        } else if !settings::search("brave").is_empty() {
            "Through the Brave Search API"
        } else {
            "Wikipedia only. Add a source below to search the web."
        };
        let online = settings::chatgpt();
        let signed_in = chatgpt::signed_in();
        let waiting = self.signing_in.borrow().is_some();
        let mut account_rows = vec![
            json!({"kind": "choice", "id": "engine", "title": "Answers come from",
                "subtitle": if online { "What you select or ask is sent to OpenAI" } else { "Nothing you select leaves this computer" },
                "value": if online { "chatgpt" } else { "local" },
                "choices": [["local", "This computer"], ["chatgpt", "Your ChatGPT plan"]], "sensitive": enabled}),
            if waiting {
                json!({"kind": "action", "id": "chatgpt-cancel", "title": "Waiting for your browser", "label": "Cancel"})
            } else if signed_in {
                json!({"kind": "action", "id": "chatgpt-sign-out", "title": "Using ChatGPT plan", "subtitle": chatgpt::email(),
                    "label": "Sign Out"})
            } else {
                json!({"kind": "action", "id": "chatgpt-sign-in", "title": "Use your ChatGPT plan",
                    "subtitle": "Needs ChatGPT Plus or Pro", "label": "Continue with ChatGPT", "sensitive": enabled})
            },
        ];
        if signed_in {
            let choices: Vec<Value> = chatgpt::models()
                .iter()
                .map(|(slug, name)| json!([slug, name]))
                .collect();
            account_rows.push(
                json!({"kind": "choice", "id": "chatgpt-model", "title": "ChatGPT model",
                "value": chatgpt::model(), "choices": choices, "sensitive": enabled}),
            );
            account_rows.push(json!({"kind": "action", "id": "chatgpt-usage", "title": "Plan usage", "label": "Manage Usage"}));
        }
        json!({
            "title": "Intelligence",
            "description": "A language model that runs on this computer. Nothing you select or ask leaves it, apart from web searches.",
            "message": self.message.borrow().clone(),
            "groups": [
                {"title": "General", "icon": "preferences-system-symbolic", "rows": [{"kind": "switch", "id": "enabled", "title": "Ersa Intelligence",
                    "subtitle": "Turning it on downloads the chosen model once", "value": switched_on}]},
                {"title": "ChatGPT", "icon": "user-available-symbolic", "rows": account_rows},
                {"title": "Model", "icon": "application-x-firmware-symbolic", "rows": model_rows},
                {"title": "Voice", "icon": "audio-input-microphone-symbolic", "rows": voice_rows},
                {"title": "Search", "icon": "system-search-symbolic", "rows": [
                    {"kind": "switch", "id": "web", "title": "Web search", "subtitle": source,
                        "value": !settings::web_flag().exists(), "sensitive": enabled},
                    {"kind": "entry", "id": "searxng", "title": "SearXNG address, with JSON results allowed",
                        "value": settings::search("searxng"), "sensitive": enabled},
                    {"kind": "entry", "id": "brave", "title": if settings::search("brave").is_empty() {
                            "Brave Search API key" } else { "Brave Search API key (saved; apply empty to remove)" },
                        "value": "", "sensitive": enabled},
                    {"kind": "choice", "id": "position", "title": if settings::gnome() { "Results card" } else { "Launcher position" },
                        "value": if settings::bottom_right() { "bottom-right" } else { "bottom-center" },
                        "choices": if settings::gnome() {
                            json!([["bottom-center", "Below search"], ["bottom-right", "Above search"]])
                        } else {
                            json!([["bottom-center", "Bottom centre"], ["bottom-right", "Bottom right"]])
                        }},
                ]},
            ],
        })
        .to_string()
    }

    fn choose(&self, model: Model) -> Result<(), String> {
        model
            .save()
            .map_err(|_| "Could not save the model choice.")?;
        *self.message.borrow_mut() = if model.ready() && !model.removed() {
            "Selected for the next request.".into()
        } else {
            "Download this model to use it.".into()
        };
        Ok(())
    }

    fn set(self: &Rc<Self>, key: &str, value: &glib::Variant) -> Result<(), String> {
        let saved = |result: std::io::Result<()>| result.map_err(|_| "Could not save.".to_owned());
        let flag = || value.get::<bool>().ok_or("Expected on or off.".to_owned());
        let text = || {
            value
                .str()
                .map(str::trim)
                .ok_or("Expected text.".to_owned())
        };
        match key {
            "enabled" => {
                let on = flag()?;
                saved(settings::set_enabled(on))?;
                // The voice socket follows; nothing waits for it.
                if let Ok(mut task) = settings::start(if on { "enable" } else { "disable" }) {
                    std::thread::spawn(move || {
                        let _ = task.child.wait();
                    });
                }
                let model = models::selected();
                if !on {
                    self.task.borrow_mut().take();
                    self.intelligence.stop();
                    self.message.borrow_mut().clear();
                } else if !settings::chatgpt() && (!model.ready() || model.removed()) {
                    self.start("model")?;
                }
            }
            "web" => saved(settings::set_flag(settings::web_flag(), flag()?))?,
            "position" => {
                let position = text()?;
                if !matches!(position, "bottom-center" | "bottom-right") {
                    return Err("Unknown position.".into());
                }
                let path = settings::position_path();
                saved(
                    std::fs::create_dir_all(path.parent().unwrap())
                        .and_then(|_| std::fs::write(&path, position)),
                )?;
            }
            "engine" => {
                let on = match text()? {
                    "chatgpt" => true,
                    "local" => false,
                    _ => return Err("Unknown choice.".into()),
                };
                saved(settings::set_chatgpt(on))?;
                self.intelligence.stop();
            }
            "chatgpt-model" => chatgpt::choose(text()?)?,
            "voice-language" => {
                if self.busy("tinyasr") {
                    return Err("Wait for the current download, or cancel it.".into());
                }
                crate::asr::choose(text()?)?;
            }
            "searxng" => {
                let address = text()?;
                if !(address.is_empty()
                    || address.starts_with("https://")
                    || address.starts_with("http://"))
                {
                    return Err("Enter an address starting with https://".into());
                }
                saved(settings::set_search(key, address))?;
            }
            "brave" => saved(settings::set_search(key, text()?))?,
            "model" => {
                let value = text()?;
                let model = if let Some(path) = value.strip_prefix("file:") {
                    Model::File(path.into())
                } else {
                    let hub = value.strip_prefix("hf:").filter(|id| models::valid_id(id));
                    Model::Hub(hub.ok_or("Unknown model.")?.into())
                };
                self.choose(model)?;
            }
            "hub" => {
                let value = text()?;
                if !models::valid_id(value) {
                    return Err("Use owner/repository:quantization, such as Q4_K_M.".into());
                }
                self.choose(Model::Hub(value.into()))?;
            }
            "file" => {
                let path = std::path::PathBuf::from(text()?);
                if !models::is_gguf(&path) {
                    return Err("Choose a readable GGUF model.".into());
                }
                self.choose(Model::File(path))?;
            }
            _ => return Err("Unknown setting.".into()),
        }
        self.changed();
        Ok(())
    }

    fn run_action(self: &Rc<Self>, key: &str) -> Result<(), String> {
        match key {
            "cancel" => {
                self.task.borrow_mut().take();
                *self.message.borrow_mut() = "Download stopped.".into();
            }
            "model" => self.start("model")?,
            "tinyasr" => self.start("tinyasr")?,
            "piper" => self.start("piper")?,
            "delete" => self.start("delete")?,
            "chatgpt-sign-in" => self.sign_in(),
            "chatgpt-sign-out" => self.sign_out(),
            "chatgpt-cancel" => {
                if let Some(cancel) = self.signing_in.borrow().as_ref() {
                    cancel.store(true, Ordering::Relaxed);
                }
            }
            "chatgpt-usage" => open_in_browser(chatgpt::USAGE),
            _ => return Err("Unknown action.".into()),
        }
        self.changed();
        Ok(())
    }

    // The browser may take minutes, so this runs beside the bus and reports when it ends.
    fn sign_in(self: &Rc<Self>) {
        if self.signing_in.borrow().is_some() {
            return;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *self.signing_in.borrow_mut() = Some(cancel.clone());
        self.message.borrow_mut().clear();
        let service = self.clone();
        glib::spawn_future_local(async move {
            let result = gio::spawn_blocking(move || {
                chatgpt::sign_in(
                    |url| {
                        glib::MainContext::default().invoke(move || open_in_browser(&url));
                    },
                    &cancel,
                )
            })
            .await
            .unwrap_or_else(|_| Err("Sign-in failed.".into()));
            service.signing_in.borrow_mut().take();
            *service.message.borrow_mut() = match result {
                Ok(()) => {
                    let _ = settings::set_chatgpt(true);
                    service.intelligence.stop();
                    "You're using your ChatGPT plan.".into()
                }
                Err(error) => error,
            };
            service.changed();
        });
    }

    fn sign_out(self: &Rc<Self>) {
        let service = self.clone();
        glib::spawn_future_local(async move {
            let result = gio::spawn_blocking(chatgpt::sign_out).await;
            let _ = settings::set_chatgpt(false);
            service.intelligence.stop();
            *service.message.borrow_mut() = match result {
                Ok(Ok(())) => "Signed out of ChatGPT.".into(),
                Ok(Err(error)) => error,
                Err(_) => "Could not sign out.".into(),
            };
            service.changed();
        });
    }

    fn call(
        self: &Rc<Self>,
        sender: String,
        method: &str,
        parameters: glib::Variant,
        invocation: gio::DBusMethodInvocation,
    ) {
        let finish = |invocation: gio::DBusMethodInvocation,
                      result: Result<Option<glib::Variant>, String>| {
            match result {
                Ok(value) => invocation.return_value(value.as_ref()),
                Err(error) => invocation.return_dbus_error("org.ersa.Error.Failed", &error),
            }
        };
        match method {
            "GetStatus" => finish(invocation, Ok(Some(self.status()))),
            "Describe" => finish(invocation, Ok(Some((self.describe(),).to_variant()))),
            "Set" => {
                let result = match parameters.get::<(String, glib::Variant)>() {
                    Some((key, value)) => self.set(&key, &value),
                    None => Err("Bad arguments.".into()),
                };
                finish(invocation, result.map(|_| None));
            }
            "Run" => {
                let result = match parameters.get::<(String,)>() {
                    Some((key,)) => self.run_action(&key),
                    None => Err("Bad arguments.".into()),
                };
                finish(invocation, result.map(|_| None));
            }
            "Cancel" => {
                if let Some(cancel) = self.waiting.borrow_mut().remove(&sender) {
                    let _ = cancel.send(());
                }
                finish(invocation, Ok(None));
            }
            "Transform" | "Ask" | "Chat" => {
                if !ready() {
                    finish(invocation, Err("Set up Ersa Intelligence first.".into()));
                    return;
                }
                let (cancel, cancelled) = tokio::sync::oneshot::channel();
                self.waiting.borrow_mut().insert(sender, cancel);
                let service = self.clone();
                let ask = method == "Ask";
                let chat = method == "Chat";
                glib::spawn_future_local(async move {
                    let work = async {
                        if chat {
                            let (turns,) = parameters
                                .get::<(Vec<(String, String)>,)>()
                                .ok_or("Bad arguments.")?;
                            let none: Vec<(String, String)> = Vec::new();
                            Ok(match service.intelligence.converse(turns).await? {
                                Reply::Answer(text) => (text, none).to_variant(),
                                Reply::WebAnswer(text, sources) => (text, sources).to_variant(),
                                Reply::Proposal(_) => return Err("Unexpected response.".into()),
                            })
                        } else if ask {
                            let (text, actions) = parameters
                                .get::<(String, Vec<String>)>()
                                .ok_or("Bad arguments.")?;
                            if text.len() > 8192 {
                                return Err("Ask something shorter.".into());
                            }
                            let none: Vec<(String, String)> = Vec::new();
                            Ok(match service.intelligence.ask(text, actions).await? {
                                Reply::Answer(text) => ("answer", text, none).to_variant(),
                                Reply::WebAnswer(text, sources) => {
                                    ("web", text, sources).to_variant()
                                }
                                Reply::Proposal(name) => ("proposal", name, none).to_variant(),
                            })
                        } else {
                            let (task, text) = parameters
                                .get::<(String, String)>()
                                .ok_or("Bad arguments.")?;
                            Ok((service.intelligence.transform(&task, text).await?,).to_variant())
                        }
                    };
                    let result: Result<glib::Variant, String> =
                        match select(Box::pin(work), cancelled).await {
                            Either::Left((result, _)) => result,
                            Either::Right(_) => Err("Cancelled".into()),
                        };
                    finish(invocation, result.map(Some));
                });
            }
            _ => finish(invocation, Err("Unknown method.".into())),
        }
    }
}

fn register(connection: &gio::DBusConnection) -> Result<(), glib::Error> {
    let service = Rc::new(Service {
        connection: connection.clone(),
        intelligence: Intelligence::new(),
        task: RefCell::new(None),
        signing_in: RefCell::new(None),
        measure: RefCell::new(Measure::Unknown),
        total: Default::default(),
        message: RefCell::new(String::new()),
        waiting: RefCell::new(HashMap::new()),
    });
    let node = gio::DBusNodeInfo::for_xml(XML)?;
    for interface in [NAME, PROVIDER] {
        let service = service.clone();
        connection
            .register_object(
                PATH,
                &node.lookup_interface(interface).expect("declared above"),
            )
            .method_call(move |_, sender, _, _, method, parameters, invocation| {
                service.call(
                    sender.unwrap_or_default().to_owned(),
                    method,
                    parameters,
                    invocation,
                );
            })
            .build()?;
    }
    Ok(())
}

pub fn run() -> glib::ExitCode {
    let main_loop = glib::MainLoop::new(None, false);
    let quit = main_loop.clone();
    gio::bus_own_name(
        gio::BusType::Session,
        NAME,
        gio::BusNameOwnerFlags::NONE,
        |connection, _| {
            if let Err(error) = register(&connection) {
                eprintln!("Ersa Intelligence: {error}");
                std::process::exit(1);
            }
        },
        |_, _| {},
        move |_, _| quit.quit(),
    );
    main_loop.run();
    glib::ExitCode::SUCCESS
}
