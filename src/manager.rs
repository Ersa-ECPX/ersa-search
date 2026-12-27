use crate::models::{self, Model};
use adw::prelude::*;
use libadwaita as adw;
use std::{
    cell::RefCell,
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    rc::Rc,
    time::Duration,
};

fn position_path() -> PathBuf {
    glib::user_config_dir().join("ersa-search/position")
}

pub fn gnome() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|desktop| {
        desktop.split(':').any(|name| name.eq_ignore_ascii_case("GNOME"))
    })
}

pub fn bottom_right() -> bool {
    std::fs::read_to_string(position_path()).is_ok_and(|value| value.trim() == "bottom-right")
}

fn web_flag() -> PathBuf {
    glib::user_config_dir().join("ersa-search/web.disabled")
}

pub fn web_enabled() -> bool {
    enabled() && !web_flag().exists()
}

fn flag() -> PathBuf {
    glib::user_config_dir().join("ersa-search/intelligence.disabled")
}

pub fn enabled() -> bool {
    !flag().exists()
}

fn set_enabled(value: bool) -> std::io::Result<()> {
    set_flag(flag(), value)
}

fn set_flag(flag: PathBuf, value: bool) -> std::io::Result<()> {
    if value {
        if flag.exists() {
            std::fs::remove_file(flag)?;
        }
    } else {
        std::fs::create_dir_all(flag.parent().unwrap())?;
        std::fs::write(flag, b"disabled\n")?;
    }
    Ok(())
}

fn setup_script() -> PathBuf {
    let installed = glib::user_data_dir().join("ersa-search/scripts/setup-intelligence.sh");
    if installed.is_file() {
        installed
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scripts/setup-intelligence.sh")
    }
}

fn ready(key: &str) -> bool {
    let data = glib::user_data_dir().join("ersa-search");
    match key {
        "model" => models::selected().ready(),
        "whisper" => std::env::var_os("ERSA_WHISPER_MODEL")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let file = data.join("ggml-base.en.bin");
                if file.is_file() {
                    file
                } else {
                    glib::home_dir().join("Dev/whisper.cpp/models/ggml-base.en.bin")
                }
            })
            .is_file(),
        "piper" => {
            let model = std::env::var_os("ERSA_PIPER_MODEL")
                .map(PathBuf::from)
                .unwrap_or_else(|| data.join("voices/en_US-lessac-medium.onnx"));
            model.is_file()
                && model.with_extension("onnx.json").is_file()
                && (data.join("piper/bin/python").is_file()
                    || std::env::var_os("ERSA_PIPER_CLI").is_some())
        }
        _ => false,
    }
}

struct Task {
    child: Child,
    key: &'static str,
    model: Option<Model>,
}

impl Drop for Task {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            // The installer and its download subprocesses share a dedicated process group.
            unsafe {
                libc::kill(-(self.child.id() as i32), libc::SIGTERM);
            }
            let _ = self.child.wait();
        }
    }
}

type ActiveTask = Rc<RefCell<Option<Task>>>;

fn start(task: &ActiveTask, key: &'static str, status: &gtk::Label) {
    task.borrow_mut().take();
    let mut command = if key == "delete" {
        let Model::Hub(id) = models::selected() else {
            return;
        };
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg(
                r#"
            if [ ! -S "$1" ]; then "$2" service start || exit 1; fi
            exec curl -q -fsS --noproxy '*' --max-time 20 --unix-socket "$1" \
                --request DELETE --get --data-urlencode "model=$3" http://localhost/models
        "#,
            )
            .arg("ersa-delete")
            .arg(crate::intelligence::service_socket())
            .arg(crate::intelligence::llama())
            .arg(id);
        command
    } else if key == "model" {
        let Model::Hub(id) = models::selected() else {
            status.set_text("Choose an existing GGUF file.");
            return;
        };
        let mut command = Command::new(crate::intelligence::llama());
        command.args(["download", "-hf", &id, "--no-mmproj"]);
        command
    } else {
        let mut command = Command::new("sh");
        command.arg(setup_script()).arg(key);
        command
    };
    let result = command
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn();
    match result {
        Ok(child) => {
            let model = matches!(key, "model" | "delete").then(models::selected);
            *task.borrow_mut() = Some(Task { child, key, model });
            status.set_text(match key {
                "delete" => "Deleting model…",
                "disable" => "Stopping Intelligence…",
                "enable" => "Starting Intelligence…",
                _ => "Downloading…",
            });
        }
        Err(_) => status.set_text("Could not start setup."),
    }
}

pub fn build(app: &adw::Application) {
    let window = adw::ApplicationWindow::builder()
        .application(app)
        .title("Ersa Intelligence")
        .default_width(420)
        .resizable(false)
        .build();
    let body = gtk::Box::new(gtk::Orientation::Vertical, 12);
    body.add_css_class("intelligence-settings");
    let header = adw::HeaderBar::new();
    header.add_css_class("flat");
    body.append(&header);
    let master = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    master.add_css_class("intelligence-row");
    let title = gtk::Label::new(Some("Ersa Intelligence"));
    title.set_xalign(0.);
    title.set_hexpand(true);
    title.add_css_class("heading");
    master.append(&title);
    let switch = gtk::Switch::builder()
        .active(enabled())
        .valign(gtk::Align::Center)
        .build();
    master.append(&switch);
    body.append(&master);
    let group = gtk::Box::new(gtk::Orientation::Vertical, 0);
    group.add_css_class("intelligence-group");
    body.append(&group);
    let status = gtk::Label::new(None);
    status.set_wrap(true);
    status.add_css_class("dim-label");
    let web = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    web.add_css_class("intelligence-row");
    let web_text = gtk::Box::new(gtk::Orientation::Vertical, 3);
    web_text.set_hexpand(true);
    let web_title = gtk::Label::new(Some("Web search"));
    web_title.set_xalign(0.);
    let web_detail = gtk::Label::new(Some("DuckDuckGo · Wikipedia fallback"));
    if std::env::var_os("BRAVE_SEARCH_API_KEY").is_some() {
        web_detail.set_text("Brave Search API");
    }
    web_detail.set_xalign(0.);
    web_detail.add_css_class("dim-label");
    web_detail.add_css_class("caption");
    web_text.append(&web_title);
    web_text.append(&web_detail);
    web.append(&web_text);
    let web_switch = gtk::Switch::builder()
        .active(!web_flag().exists())
        .valign(gtk::Align::Center)
        .build();
    let feedback = status.clone();
    web_switch.connect_state_set(move |widget, active| {
        if set_flag(web_flag(), active).is_ok() {
            widget.set_state(active);
        } else {
            feedback.set_text("Could not save web search preference.");
        }
        glib::Propagation::Stop
    });
    web.append(&web_switch);
    body.append(&web);
    let placement = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    placement.add_css_class("intelligence-row");
    let caption = gtk::Label::new(Some(if gnome() { "Results card" } else { "Launcher position" }));
    caption.set_xalign(0.);
    caption.set_hexpand(true);
    placement.append(&caption);
    let position = if gnome() {
        gtk::DropDown::from_strings(&["Below search", "Above search"])
    } else {
        gtk::DropDown::from_strings(&["Bottom center", "Bottom right"])
    };
    position.set_selected(u32::from(bottom_right()));
    position.set_valign(gtk::Align::Center);
    let feedback = status.clone();
    position.connect_selected_notify(move |choice| {
        let path = position_path();
        let value = if choice.selected() == 1 {
            "bottom-right"
        } else {
            "bottom-center"
        };
        if std::fs::create_dir_all(path.parent().unwrap())
            .and_then(|_| std::fs::write(&path, value))
            .is_err()
        {
            feedback.set_text("Could not save launcher position.");
            choice.set_selected(u32::from(bottom_right()));
        }
    });
    placement.append(&position);
    body.append(&placement);
    let task: ActiveTask = Rc::new(RefCell::new(None));
    let mut rows = Vec::new();
    let (picker, forget) = model_picker(&window, &group, &status);
    let download = gtk::Button::new();
    download.set_valign(gtk::Align::Center);
    let model_task = task.clone();
    let feedback = status.clone();
    download.connect_clicked(move |_| {
        if model_task.borrow().is_some() {
            model_task.borrow_mut().take();
            feedback.set_text("Download stopped.");
        } else if enabled() {
            start(&model_task, "model", &feedback);
        }
    });
    let buttons = gtk::Box::new(gtk::Orientation::Vertical, 4);
    buttons.set_valign(gtk::Align::Center);
    buttons.append(&download);
    let remove = gtk::Button::with_label("Delete");
    remove.add_css_class("flat");
    remove.add_css_class("destructive-action");
    let owner = window.downgrade();
    let active = task.clone();
    let feedback = status.clone();
    remove.connect_clicked(move |_| {
        let Some(parent) = owner.upgrade() else { return };
        let model = models::selected();
        if matches!(model, Model::File(_)) {
            if forget() {
                feedback.set_text("Local file removed from the selection.");
            }
            return;
        }
        let dialog = adw::AlertDialog::new(Some("Delete downloaded model?"),
            Some(&format!("Remove {} from the shared llama.cpp cache? Other apps may need to download it again.", model.label())));
        dialog.add_response("cancel", "Cancel");
        dialog.add_response("delete", "Delete");
        dialog.set_response_appearance("delete", adw::ResponseAppearance::Destructive);
        dialog.set_default_response(Some("cancel"));
        dialog.set_close_response("cancel");
        let active = active.clone();
        let feedback = feedback.clone();
        dialog.connect_response(None, move |_, response| {
            if response == "delete" && active.borrow().is_none() && models::selected() == model {
                start(&active, "delete", &feedback);
            }
        });
        dialog.present(Some(&parent));
    });
    buttons.append(&remove);
    picker.append(&buttons);
    rows.push(("model", download));
    for (key, title, detail, icon) in [
        (
            "whisper",
            "Whisper · Base English",
            "Voice input",
            "audio-input-microphone-symbolic",
        ),
        (
            "piper",
            "Piper · Lessac",
            "Spoken replies",
            "audio-volume-high-symbolic",
        ),
    ] {
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
        row.add_css_class("intelligence-row");
        let image = if let Some(bytes) = crate::system_icon(icon) {
            gtk::Image::from_gicon(&gio::BytesIcon::new(&glib::Bytes::from_static(bytes)))
        } else {
            gtk::Image::from_icon_name(icon)
        };
        image.set_pixel_size(22);
        row.append(&image);
        let labels = gtk::Box::new(gtk::Orientation::Vertical, 3);
        labels.set_hexpand(true);
        let name = gtk::Label::new(Some(title));
        name.set_xalign(0.);
        let subtitle = gtk::Label::new(Some(detail));
        subtitle.set_xalign(0.);
        subtitle.add_css_class("dim-label");
        subtitle.add_css_class("caption");
        labels.append(&name);
        labels.append(&subtitle);
        row.append(&labels);
        let button = gtk::Button::new();
        button.set_valign(gtk::Align::Center);
        let active = task.clone();
        let feedback = status.clone();
        button.connect_clicked(move |_| {
            if active.borrow().is_some() {
                active.borrow_mut().take();
                feedback.set_text("Download stopped.");
            } else if enabled() {
                start(&active, key, &feedback);
            }
        });
        row.append(&button);
        group.append(&row);
        rows.push((key, button));
    }
    body.append(&status);
    let active = task.clone();
    let feedback = status.clone();
    switch.connect_state_set(move |switch, value| {
        if set_enabled(value).is_err() {
            feedback.set_text("Could not save your preference.");
            return glib::Propagation::Stop;
        }
        switch.set_state(value);
        start(&active, if value { "enable" } else { "disable" }, &feedback);
        glib::Propagation::Stop
    });
    let closing = task.clone();
    window.connect_close_request(move |_| {
        if closing
            .borrow()
            .as_ref()
            .is_some_and(|job| matches!(job.key, "enable" | "disable" | "delete"))
        {
            return glib::Propagation::Stop;
        }
        closing.borrow_mut().take();
        glib::Propagation::Proceed
    });
    let weak = window.downgrade();
    let refresh = move || {
        if weak.upgrade().is_none() {
            return glib::ControlFlow::Break;
        }
        let mut current = task.borrow_mut();
        if let Some(job) = current.as_mut() {
            match job.child.try_wait() {
                Ok(None) => (),
                result => {
                    let ok = result.is_ok_and(|code| code.is_some_and(|code| code.success()));
                    let model = job.model.clone();
                    let key = job.key;
                    if ok && let Some(model) = &model {
                        if model.mark_removed(key == "delete").is_err() {
                            status.set_text("Could not update the saved model status.");
                            current.take();
                            return glib::ControlFlow::Continue;
                        }
                    }
                    status.set_text(if key == "delete" && !ok {
                        "Could not delete this model. Check that llama is running and the model is idle."
                    } else if key == "delete" {
                        "Model deleted. Choose another model or download it again."
                    } else if key == "model" && ok {
                        "Model downloaded."
                    } else if !ok {
                        "Setup failed. Check your connection and try again."
                    } else if enabled() {
                        "Intelligence is on."
                    } else {
                        "Intelligence is off."
                    });
                    current.take();
                }
            }
        }
        web_switch.set_sensitive(enabled());
        switch.set_sensitive(
            !current
                .as_ref()
                .is_some_and(|job| matches!(job.key, "enable" | "disable" | "delete")),
        );
        picker
            .first_child()
            .unwrap()
            .set_sensitive(enabled() && current.is_none());
        let selected = models::selected();
        let local = matches!(selected, Model::File(_));
        remove.set_label(if local { "Forget" } else { "Delete" });
        remove.set_visible(local || (selected.ready() && !selected.removed()));
        remove.set_sensitive(current.is_none());
        for (key, button) in &rows {
            let downloading = current.as_ref().is_some_and(|job| job.key == *key);
            let installed = ready(key) && (*key != "model" || !selected.removed());
            button.set_label(if downloading {
                "Cancel"
            } else if installed {
                "Installed"
            } else {
                "Download"
            });
            button.set_sensitive(
                downloading
                    || (enabled()
                        && !installed
                        && current.is_none()
                        && (*key != "model" || matches!(models::selected(), Model::Hub(_)))),
            );
        }
        glib::ControlFlow::Continue
    };
    let scroll = gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::Never)
        .propagate_natural_height(true)
        .max_content_height(650)
        .child(&body)
        .build();
    window.set_content(Some(&scroll));
    window.present();
    refresh();
    glib::timeout_add_local(Duration::from_millis(400), refresh);
}

fn model_picker(
    parent: &adw::ApplicationWindow,
    group: &gtk::Box,
    status: &gtk::Label,
) -> (gtk::Box, impl Fn() -> bool + use<>) {
    let row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    row.add_css_class("intelligence-row");
    let controls = gtk::Box::new(gtk::Orientation::Vertical, 6);
    controls.set_hexpand(true);
    let title = gtk::Label::new(Some("Language model"));
    title.set_xalign(0.);
    title.add_css_class("dim-label");
    title.add_css_class("caption");
    controls.append(&title);
    let current = models::selected();
    let mut models = vec![
        Model::Hub(models::DEFAULT.to_owned()),
        Model::Hub(models::BALANCED.to_owned()),
        Model::Hub("ggml-org/Qwen3.5-0.8B-GGUF:Q8_0".into()),
        Model::Hub("ggml-org/LFM3-1.7B-GGUF:Q8_0".into()),
    ];
    if !models.contains(&current) {
        models.push(current.clone());
    }
    let labels = gtk::StringList::new(&[]);
    for model in &models {
        labels.append(&model.label());
    }
    let choices = gtk::DropDown::new(Some(labels.clone()), None::<gtk::Expression>);
    choices.set_hexpand(true);
    choices.set_selected(models.iter().position(|m| m == &current).unwrap() as u32);
    choices.set_tooltip_text(Some("Model for answers, actions and summaries"));
    let models = Rc::new(RefCell::new(models));
    let options = models.clone();
    let message = status.clone();
    choices.connect_selected_notify(move |choice| {
        if let Some(model) = options.borrow().get(choice.selected() as usize) {
            if model.save().is_err() {
                message.set_text("Could not save the model choice.");
            } else if model.removed() {
                message.set_text("Download this model to use it again.");
            } else if model.ready() {
                message.set_text("Selected for the next request.");
            } else {
                message.set_text("Download the model or ask Ersa to load it.");
            }
        }
    });
    controls.append(&choices);
    let custom = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let browse = gtk::Button::with_label("Local GGUF");
    let hub = gtk::Button::with_label("Hugging Face");
    browse.add_css_class("flat");
    hub.add_css_class("flat");
    custom.append(&browse);
    custom.append(&hub);
    controls.append(&custom);
    let input = gtk::Entry::builder()
        .placeholder_text("owner/repo:Q4_K_M")
        .visible(false)
        .build();
    controls.append(&input);
    input.set_width_chars(18);
    let field = input.clone();
    hub.connect_clicked(move |_| {
        field.set_visible(!field.get_visible());
        if field.get_visible() {
            field.grab_focus();
        }
    });
    let chosen = choices.clone();
    let forget_options = models.clone();
    let forget_labels = labels.clone();
    let forget = move || {
        let index = choices.selected() as usize;
        if !matches!(forget_options.borrow().get(index), Some(Model::File(_))) {
            return false;
        }
        if Model::Hub(models::DEFAULT.into()).save().is_err() {
            return false;
        }
        choices.set_selected(0);
        forget_options.borrow_mut().remove(index);
        forget_labels.remove(index as u32);
        true
    };
    let select = Rc::new(move |model: Model| {
        let index = {
            let mut options = models.borrow_mut();
            if let Some(index) = options.iter().position(|m| m == &model) {
                index
            } else {
                labels.append(&model.label());
                options.push(model);
                options.len() - 1
            }
        };
        chosen.set_selected(index as u32);
    });
    let choose = select.clone();
    let message = status.clone();
    input.connect_activate(move |field| {
        let value = field.text();
        let id = value.trim();
        if !models::valid_id(id) {
            message.set_text("Use owner/repository:quantization, such as Q4_K_M.");
            return;
        }
        choose(Model::Hub(id.to_string()));
        field.set_visible(false);
    });
    let parent = parent.downgrade();
    let message = status.clone();
    browse.connect_clicked(move |_| {
        let Some(parent) = parent.upgrade() else {
            return;
        };
        let chooser = gtk::FileChooserNative::new(
            Some("Select a GGUF model"),
            Some(&parent),
            gtk::FileChooserAction::Open,
            Some("Select"),
            Some("Cancel"),
        );
        let filter = gtk::FileFilter::new();
        filter.add_pattern("*.gguf");
        filter.add_pattern("*.GGUF");
        chooser.add_filter(&filter);
        let choose = select.clone();
        let message = message.clone();
        chooser.connect_response(move |dialog, response| {
            if response == gtk::ResponseType::Accept {
                if let Some(path) = dialog
                    .file()
                    .and_then(|file| file.path())
                    .filter(|path| models::is_gguf(path))
                {
                    choose(Model::File(path));
                } else {
                    message.set_text("Choose a readable GGUF model.");
                }
            }
            dialog.destroy();
        });
        chooser.show();
    });
    row.append(&controls);
    group.append(&row);
    (row, forget)
}
