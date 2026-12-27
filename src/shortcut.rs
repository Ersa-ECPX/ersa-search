use std::sync::mpsc::{self, Receiver};
use std::{fs, path::PathBuf};

use ashpd::desktop::CreateSessionOptions;
use ashpd::desktop::global_shortcuts::{BindShortcutsOptions, GlobalShortcuts, NewShortcut};
use ashpd::{AppID, register_host_app_with_connection};
use futures_util::StreamExt;

pub enum ShortcutEvent {
    Ready,
    Toggle,
    Summarize,
    Error(String),
}

pub fn start_global_shortcut() -> Receiver<ShortcutEvent> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let event_sender = sender.clone();
        if let Err(error) = ensure_desktop_entry() {
            let _ = sender.send(ShortcutEvent::Error(error));
            return;
        }
        allow_shortcuts();
        let result: Result<(), String> = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| error.to_string())
            .and_then(|runtime| {
                runtime.block_on(async move {
                    // Newer desktop portals require the host process to identify
                    // itself before opening a global-shortcut session. Older
                    // portals do not expose Registry, so keep going if absent.
                    let connection = ashpd::zbus::connection::Builder::session()
                        .map_err(|e| e.to_string())?
                        .build()
                        .await
                        .map_err(|e| e.to_string())?;
                    if let Ok(app_id) = AppID::try_from("dev.ersa.search") {
                        if let Err(error) =
                            register_host_app_with_connection(connection.clone(), app_id).await
                        {
                            eprintln!("Portal registration: {error}");
                        }
                    }
                    let portal = GlobalShortcuts::with_connection(connection)
                        .await
                        .map_err(|error| format!("Global shortcuts are unavailable: {error}"))?;
                    let session = portal
                        .create_session(CreateSessionOptions::default())
                        .await
                        .map_err(|error| error.to_string())?;
                    let request = portal
                        .bind_shortcuts(
                            &session,
                            &[
                                NewShortcut::new("show-ersa-search", "Show Ersa Search")
                                    .preferred_trigger("ALT+space"),
                                NewShortcut::new(
                                    "summarize-selection",
                                    "Summarize selection with Ersa",
                                )
                                .preferred_trigger("CTRL+ALT+s"),
                            ],
                            None,
                            BindShortcutsOptions::default(),
                        )
                        .await
                        .map_err(|error| error.to_string())?;
                    let bound = request.response().map_err(|error| error.to_string())?;
                    for shortcut in bound.shortcuts() {
                        eprintln!("Ersa Search shortcut: {}", shortcut.trigger_description());
                    }
                    let mut activated = portal
                        .receive_activated()
                        .await
                        .map_err(|error| error.to_string())?;
                    let _ = event_sender.send(ShortcutEvent::Ready);
                    while let Some(event) = activated.next().await {
                        if event.shortcut_id() == "show-ersa-search" {
                            let _ = event_sender.send(ShortcutEvent::Toggle);
                        } else if event.shortcut_id() == "summarize-selection" {
                            let _ = event_sender.send(ShortcutEvent::Summarize);
                        }
                    }
                    Err("The shortcut session ended".to_owned())
                })
            });
        if let Err(error) = result {
            let _ = sender.send(ShortcutEvent::Error(error));
        }
    });
    receiver
}

/// GNOME asks before it grants an application global shortcuts. These two are
/// what Search is for, so record them as already allowed, the way the dialog
/// would. Anything saved earlier is the person's choice and is left alone.
fn allow_shortcuts() {
    use gio::prelude::*;

    const LIST: &str = "org.gnome.settings-daemon.global-shortcuts";
    const APPLICATION: &str = "org.gnome.settings-daemon.global-shortcuts.application";
    const ID: &str = "dev.ersa.search";
    let Some(source) = gio::SettingsSchemaSource::default() else {
        return;
    };
    if source.lookup(LIST, true).is_none() || source.lookup(APPLICATION, true).is_none() {
        return;
    }
    let path = format!("/org/gnome/settings-daemon/global-shortcuts/{ID}/");
    let application = gio::Settings::with_path(APPLICATION, &path);
    if application.value("shortcuts").n_children() > 0 {
        return;
    }
    let saved = glib::Variant::parse(
        Some(&application.value("shortcuts").type_().to_owned()),
        "[('show-ersa-search', {'shortcuts': <['<Alt>space']>, \
          'description': <'Show Ersa Search'>}), \
          ('summarize-selection', {'shortcuts': <['<Control><Alt>s']>, \
          'description': <'Summarize selection with Ersa'>})]",
    );
    let Ok(saved) = saved else {
        return;
    };
    let list = gio::Settings::new(LIST);
    let mut applications: Vec<String> = list
        .strv("applications")
        .iter()
        .map(ToString::to_string)
        .collect();
    if !applications.iter().any(|known| known == ID) {
        applications.push(ID.to_owned());
    }
    if application.set_value("shortcuts", &saved).is_err()
        || list.set_strv("applications", applications).is_err()
    {
        eprintln!("Could not record the shortcuts; GNOME will ask for them.");
    }
    // GNOME keeps Alt+Space for the window menu, and its own keys come first.
    if source
        .lookup("org.gnome.desktop.wm.keybindings", true)
        .is_some()
    {
        let window = gio::Settings::new("org.gnome.desktop.wm.keybindings");
        let menu = window.strv("activate-window-menu");
        if menu.len() == 1
            && menu[0] == "<Alt>space"
            && window
                .set_strv("activate-window-menu", Vec::<String>::new())
                .is_err()
        {
            eprintln!("Alt+Space still opens the window menu.");
        }
    }
    gio::Settings::sync();
}

fn ensure_desktop_entry() -> Result<(), String> {
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .ok_or_else(|| "Could not locate the user applications directory".to_owned())?;
    let applications = data_home.join("applications");
    let entry_path = applications.join("dev.ersa.search.desktop");
    if entry_path.exists() {
        return Ok(());
    }

    fs::create_dir_all(&applications)
        .map_err(|error| format!("Could not prepare the launcher desktop entry: {error}"))?;
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not locate the launcher executable: {error}"))?;
    let escaped_executable = executable
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let entry = include_str!("../data/dev.ersa.search.desktop").replace(
        "Exec=ersa-search",
        &format!("Exec=\"{escaped_executable}\""),
    );
    fs::write(entry_path, entry)
        .map_err(|error| format!("Could not install the launcher desktop entry: {error}"))
}
