mod actions;
mod asr;
mod calc;
mod chatgpt;
mod client;
mod editing;
mod intelligence;
mod manager;
mod models;
mod progress;
mod search;
mod service;
mod settings;
mod shortcut;
mod speech;
mod tools;
mod voice;

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::Duration;

use actions::SystemAction;
use adw::prelude::*;
use gio::prelude::*;
use gtk::gdk;
use gtk::prelude::*;
use libadwaita as adw;
use search::{FileMatch, LocalIndex};
use shortcut::ShortcutEvent;

#[derive(Clone)]
enum ResultKind {
    App(gio::AppInfo),
    File(PathBuf),
    Action(SystemAction),
    Sum(String),
    Ask,
}

#[derive(Clone)]
struct SearchResult {
    title: String,
    detail: String,
    icon: Option<gio::Icon>,
    icon_name: String,
    kind: ResultKind,
}

/// What the spotlight buttons narrow the results to.
#[derive(Clone, Copy, PartialEq)]
enum Category {
    All,
    Apps,
    Files,
    Actions,
}

struct UiState {
    category: Cell<Category>,
    window: adw::ApplicationWindow,
    entry: gtk::Entry,
    list: gtk::ListBox,
    scroll: gtk::ScrolledWindow,
    status: gtk::Label,
    empty: gtk::Label,
    results: RefCell<Vec<SearchResult>>,
    panels: RefCell<Vec<SystemAction>>,
    apps: RefCell<Vec<gio::AppInfo>>,
    local_index: LocalIndex,
    file_receiver: RefCell<Receiver<(u64, String, Vec<FileMatch>)>>,
    generation: Cell<u64>,
    speech: speech::Speech,
    microphone: gtk::Button,
    assistant: gtk::Box,
    proposal: RefCell<Option<SystemAction>>,
    request: RefCell<Option<glib::JoinHandle<()>>>,
}

fn summarize_selection() -> Result<(), String> {
    let result = std::process::Command::new("python3")
        .args(["-I", "-B", "-c", include_str!("../scripts/selection.py")])
        .output()
        .map_err(|e| e.to_string())?;
    if result.status.success() {
        return Ok(());
    }
    let error = String::from_utf8_lossy(&result.stderr);
    if error.contains("No module named") || error.contains("Namespace Atspi") {
        return Err("Install Python GObject and AT-SPI for global editing.".into());
    }
    Err(error
        .lines()
        .last()
        .unwrap_or("Could not summarize the selection.")
        .to_owned())
}

fn main() -> glib::ExitCode {
    match std::env::args().nth(1).as_deref() {
        Some("--service") => return service::run(),
        Some("--intelligence") => return manager::run(),
        Some("--mcp") => return tools::serve_mcp(),
        Some("--listen") => return voice_command(|stop| voice::listen(stop, false).map(Some)),
        Some("--listen-chat") => return voice_command(|stop| voice::listen(stop, true).map(Some)),
        Some("--say") => {
            let mut text = String::new();
            let _ = std::io::stdin().read_line(&mut text);
            return voice_command(move |stop| speech::say(&text, stop).map(|()| None));
        }
        Some("--summarize-selection") => {
            return match summarize_selection() {
                Ok(()) => glib::ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("{error}");
                    glib::ExitCode::FAILURE
                }
            };
        }
        _ => {}
    }
    adw::init().expect("libadwaita initialization failed");
    let background = std::env::args().nth(1).as_deref() == Some("--background");
    if background {
        std::thread::spawn(download_chosen_at_setup);
        std::thread::spawn(setup_accessibility_voice);
    }
    let app = adw::Application::builder()
        .application_id("dev.ersa.search")
        .build();
    let hold = Rc::new(RefCell::new(None));
    let lifetime = hold.clone();
    app.connect_shutdown(move |_| {
        lifetime.borrow_mut().take();
    });
    app.connect_activate(move |app| {
        if let Some(window) = app.windows().first() {
            reveal_window(window);
        } else {
            *hold.borrow_mut() = Some(app.hold());
            client::follow();
            build_ui(app, background);
        }
    });
    app.run_with_args(&["ersa-search"])
}

// Voice for the desktop's chat. Closing standard input stops it; a reason for failing goes to standard error.
fn voice_command(
    work: impl FnOnce(&std::sync::atomic::AtomicBool) -> Result<Option<String>, &'static str>,
) -> glib::ExitCode {
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let closed = stop.clone();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        closed.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    if !settings::enabled() {
        eprintln!("Ersa Intelligence is turned off.");
        return glib::ExitCode::FAILURE;
    }
    match work(&stop) {
        Ok(words) => {
            if let Some(words) = words {
                println!("{words}");
            }
            glib::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            glib::ExitCode::FAILURE
        }
    }
}

// Matched by the GNOME extension, which positions the window by its edges.
const SHADOW: i32 = 24;
// GNOME will not let the window overlap the bar, so the room below the pill is the gap to it.
const BELOW: i32 = 8;

fn position_launcher(root: &gtk::Box, right: bool) {
    root.set_halign(if right {
        gtk::Align::End
    } else {
        gtk::Align::Center
    });
    root.set_margin_end(if right { 24 } else { 0 });
}

fn installed_apps() -> Vec<gio::AppInfo> {
    gio::AppInfo::all()
        .into_iter()
        .filter(|app| app.should_show())
        .collect()
}

fn build_ui(app: &adw::Application, background: bool) {
    install_css();
    let (local_index, index_ready) = LocalIndex::build_async();
    let (file_sender, file_receiver) = mpsc::channel();
    let apps = installed_apps();

    let window = adw::ApplicationWindow::builder()
        .application(app)
        .default_width(740)
        .default_height(610)
        .resizable(true)
        .decorated(false)
        .build();
    window.add_css_class("launcher-window");

    let compact = settings::gnome();
    let overlay = gtk::Overlay::new();

    let root = gtk::Box::new(gtk::Orientation::Vertical, if compact { 8 } else { 10 });

    position_launcher(&root, client::bottom_right());
    root.set_valign(gtk::Align::End);
    root.set_margin_bottom(52);
    root.set_size_request(if compact { 420 } else { 520 }, -1);

    let search_box = gtk::Box::new(gtk::Orientation::Horizontal, if compact { 8 } else { 12 });
    search_box.add_css_class("search-box");
    let search_icon = search_image();
    search_icon.set_pixel_size(if compact { 20 } else { 23 });
    search_icon.add_css_class("search-icon");
    let entry = gtk::Entry::new();
    entry.set_placeholder_text(Some("Search"));
    entry.set_hexpand(true);
    entry.add_css_class("search-entry");
    search_box.append(&search_icon);
    search_box.append(&entry);

    let microphone = gtk::Button::new();
    microphone.add_css_class("voice-button");
    microphone.set_valign(gtk::Align::Center);

    let mic_icon = gtk::Image::from_gicon(&gio::BytesIcon::new(&glib::Bytes::from_static(
        include_bytes!("../data/icons/microphone.svg"),
    )));
    mic_icon.set_pixel_size(if compact { 20 } else { 22 });
    microphone.set_child(Some(&mic_icon));
    search_box.append(&microphone);

    let results_shell = gtk::Box::new(gtk::Orientation::Vertical, 8);

    results_shell.add_css_class("results-shell");
    let list = gtk::ListBox::new();
    list.add_css_class("results-list");
    list.set_selection_mode(gtk::SelectionMode::Single);
    list.set_activate_on_single_click(true);
    list.set_hexpand(true);
    list.set_halign(gtk::Align::Fill);
    let empty = gtk::Label::new(Some("No results found"));
    empty.set_xalign(0.0);
    empty.add_css_class("empty-state");

    empty.set_visible(false);
    results_shell.append(&empty);
    let scroll = gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::Never)
        .propagate_natural_height(true)
        .max_content_height(280)
        .child(&list)
        .build();

    scroll.set_visible(false);
    results_shell.append(&scroll);

    let status = gtk::Label::new(None);
    status.add_css_class("status-label");
    status.set_ellipsize(gtk::pango::EllipsizeMode::End);
    status.set_max_width_chars(48);
    status.set_halign(gtk::Align::Start);
    status.set_hexpand(true);

    status.set_visible(false);

    let panel = gtk::Box::new(gtk::Orientation::Vertical, 0);
    panel.add_css_class("launcher-card");
    panel.set_vexpand(false);
    panel.set_valign(gtk::Align::Start);
    panel.set_visible(false);
    panel.set_overflow(gtk::Overflow::Hidden);
    root.append(&panel);

    results_shell.set_visible(false);
    panel.append(&results_shell);
    panel.append(&status);
    let assistant = gtk::Box::new(gtk::Orientation::Vertical, 8);
    assistant.add_css_class("assistant");
    assistant.set_visible(false);
    panel.append(&assistant);
    // The search field, with the spotlight's round category buttons beside it.
    let search_row = gtk::Box::new(gtk::Orientation::Horizontal, 10);
    search_box.set_hexpand(true);
    search_row.append(&search_box);
    let category_buttons: Vec<gtk::Button> = [
        ("view-app-grid-symbolic", "Applications"),
        ("folder-symbolic", "Files"),
        ("system-run-symbolic", "Actions"),
        ("ersa-ask", "Ask Ersa"),
    ]
    .into_iter()
    .map(|(icon_name, label)| {
        let image = match system_icon(icon_name) {
            Some(svg) => {
                gtk::Image::from_gicon(&gio::BytesIcon::new(&glib::Bytes::from_static(svg)))
            }
            None => gtk::Image::from_icon_name(icon_name),
        };
        image.set_pixel_size(20);
        let button = gtk::Button::new();
        button.set_child(Some(&image));
        button.set_tooltip_text(Some(label));
        button.set_valign(gtk::Align::Center);
        button.add_css_class("category-button");
        button.set_visible(false);
        search_row.append(&button);
        button
    })
    .collect();
    root.append(&search_row);

    if compact {
        window.add_css_class("compact");
        // libadwaita windows otherwise keep a 360x200 minimum size.
        window.set_size_request(420 + 2 * SHADOW, 46 + SHADOW + BELOW);
        // No default size: the window takes the natural height of its results.
        window.set_default_size(-1, -1);
        window.set_resizable(false);
        // Clear space around the cards, for their shadows.
        root.set_margin_start(SHADOW);
        root.set_margin_end(SHADOW);
        root.set_margin_top(SHADOW);
        root.set_margin_bottom(BELOW);
        root.set_halign(gtk::Align::Fill);
        root.set_valign(gtk::Align::Start);
        window.set_content(Some(&root));
        window.connect_is_active_notify(|window| {
            if !window.is_active() && !MENU_OPEN.get() {
                dismiss_window(window);
            }
        });
    } else {
        let scrim = gtk::Button::new();
        scrim.add_css_class("launcher-scrim");
        scrim.set_hexpand(true);
        scrim.set_vexpand(true);
        overlay.set_child(Some(&scrim));
        overlay.add_overlay(&root);
        window.set_content(Some(&overlay));
        let dismiss = window.clone();
        scrim.connect_clicked(move |_| dismiss_window(&dismiss));
    }

    let state = Rc::new(UiState {
        category: Cell::new(Category::All),
        window: window.clone(),
        entry: entry.clone(),
        list: list.clone(),
        scroll: scroll.clone(),
        status: status.clone(),
        empty: empty.clone(),
        results: RefCell::new(Vec::new()),
        panels: RefCell::new(Vec::new()),
        apps: RefCell::new(apps),
        local_index,
        file_receiver: RefCell::new(file_receiver),
        generation: Cell::new(0),
        speech: speech::Speech::default(),
        microphone: microphone.clone(),
        assistant: assistant.clone(),
        proposal: RefCell::new(None),
        request: RefCell::new(None),
    });

    for child in [
        scroll.clone().upcast::<gtk::Widget>(),
        empty.clone().upcast(),
        status.clone().upcast(),
        assistant.clone().upcast(),
    ] {
        let panel = panel.downgrade();
        let scroll = scroll.downgrade();
        let empty = empty.downgrade();
        let status = status.downgrade();
        let assistant = assistant.downgrade();
        child.connect_visible_notify(move |_| {
            if let Some(panel) = panel.upgrade() {
                panel.set_visible(
                    scroll.upgrade().is_some_and(|w| w.get_visible())
                        || empty.upgrade().is_some_and(|w| w.get_visible())
                        || status.upgrade().is_some_and(|w| w.get_visible())
                        || assistant.upgrade().is_some_and(|w| w.get_visible()),
                );
            }
        });
    }

    microphone.set_visible(client::enabled());
    let control = state.clone();
    let mut right = client::bottom_right();
    let positioned = root.clone();
    glib::timeout_add_local(Duration::from_millis(250), move || {
        let next = client::bottom_right();
        if next != right {
            if !compact {
                position_launcher(&positioned, next);
            }
            right = next;
        }
        let enabled = client::enabled();
        if enabled != control.microphone.get_visible() {
            control.microphone.set_visible(enabled);
            let query = control.entry.text();
            if !query.trim().is_empty() && !query.to_lowercase().starts_with("ask ") {
                show_apps(&control, &query, Vec::new());
                control
                    .empty
                    .set_visible(control.results.borrow().is_empty());
            }
            if !enabled {
                control.speech.stop();
                client::cancel();
                if let Some(request) = control.request.borrow_mut().take() {
                    request.abort();
                }
                control.proposal.borrow_mut().take();
                control.assistant.set_visible(false);
                control.status.set_visible(false);
                if assistant_query(&control.entry.text()).is_some() {
                    control.entry.set_text("");
                }
            }
        }
        glib::ControlFlow::Continue
    });
    editing::attach(&state);
    let voice_state = state.clone();
    voice::connect(
        &microphone,
        &entry,
        &status,
        state.speech.clone(),
        move |text| {
            voice_state.entry.set_text(&format!("ask {text}"));
            voice_state.entry.set_position(-1);
            voice_state.entry.grab_focus();
            ask(&voice_state, &text, true);
        },
    );
    let shell_for_categories = results_shell.clone();
    let shell_for_spotlight = results_shell.clone();
    let state_changed = state.clone();
    entry.connect_changed(move |entry| {
        state_changed.speech.stop();
        state_changed.assistant.set_visible(false);
        state_changed.proposal.borrow_mut().take();
        if let Some(request) = state_changed.request.borrow_mut().take() {
            request.abort();
            client::cancel();
        }
        empty.set_visible(false);
        state_changed.scroll.set_visible(false);

        results_shell.set_visible(
            !entry.text().trim().is_empty() || state_changed.category.get() != Category::All,
        );
        state_changed.results.borrow_mut().clear();
        state_changed.list.unselect_all();
        state_changed.status.set_visible(false);
        let current = state_changed.generation.get().wrapping_add(1);
        state_changed.generation.set(current);
        let query = entry.text().to_string();
        if assistant_query(&query).is_some() {
            results_shell.set_visible(false);
            return;
        }
        let file_sender = file_sender.clone();
        let state_debounce = state_changed.clone();
        glib::timeout_add_local_once(Duration::from_millis(120), move || {
            if state_debounce.generation.get() == current {
                show_apps(&state_debounce, &query, Vec::new());
                if !query.trim().is_empty() {
                    let local = state_debounce.local_index.clone();
                    let sender = file_sender.clone();
                    std::thread::spawn(move || {
                        let files = search::search_files(&local, &query, 30);
                        let _ = sender.send((current, query, files));
                    });
                }
            }
        });
    });

    let panel_worker = gio::spawn_blocking(actions::panels);
    let panel_state = state.clone();
    glib::spawn_future_local(async move {
        if let Ok(panels) = panel_worker.await {
            *panel_state.panels.borrow_mut() = panels;
            let query = panel_state.entry.text();
            if !query.trim().is_empty() && assistant_query(&query).is_none() {
                show_apps(&panel_state, &query, Vec::new());
                panel_state.empty.set_visible(false);
            }
        }
    });
    let empty = state.empty.clone();
    let state_poll = state.clone();
    glib::timeout_add_local(Duration::from_millis(60), move || {
        loop {
            match state_poll.file_receiver.borrow_mut().try_recv() {
                Ok((generation, query, files)) if generation == state_poll.generation.get() => {
                    show_apps(&state_poll, &query, files);
                    empty.set_visible(state_poll.results.borrow().is_empty());
                    break;
                }
                Ok(_) => continue,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return glib::ControlFlow::Break,
            }
        }
        let _ = index_ready.try_recv();
        glib::ControlFlow::Continue
    });

    let state_activate = state.clone();
    list.connect_row_activated(move |_, row| {
        activate_result(&state_activate, row.index() as usize);
    });

    let window_key = window.clone();
    let key_state = state.clone();
    let list_key = list.clone();
    let adjustment = scroll.vadjustment();
    let key_controller = gtk::EventControllerKey::new();
    key_controller.connect_key_pressed(move |_, key, _, _| {
        if key == gdk::Key::Escape {
            dismiss_window(&window_key);
            return glib::Propagation::Stop;
        }
        if matches!(key, gdk::Key::Down | gdk::Key::Up) {
            let step = if key == gdk::Key::Down { 1 } else { -1 };
            let index = list_key.selected_row().map_or(0, |row| row.index() + step);
            if let Some(row) = list_key.row_at_index(index) {
                list_key.select_row(Some(&row));
                let bounds = row.allocation();
                let top = f64::from(bounds.y());
                adjustment.clamp_page(top, top + f64::from(bounds.height()));
            }
            return glib::Propagation::Stop;
        }
        if key == gdk::Key::Return || key == gdk::Key::KP_Enter {
            if let Some(action) = key_state.proposal.borrow_mut().take() {
                key_state.assistant.set_visible(false);
                perform_action(&key_state, action);
                return glib::Propagation::Stop;
            }
            if let Some(text) = assistant_query(&key_state.entry.text()) {
                if !text.is_empty() {
                    ask(&key_state, text, false);
                }
                return glib::Propagation::Stop;
            }
            if let Some(row) = list_key.selected_row() {
                list_key.emit_by_name::<()>("row-activated", &[&row]);
                return glib::Propagation::Stop;
            }
        }
        glib::Propagation::Proceed
    });
    key_controller.set_propagation_phase(gtk::PropagationPhase::Capture);
    window.add_controller(key_controller);

    let on_hide = state.clone();
    window.connect_hide(move |_| {
        on_hide.speech.stop();
        if let Some(request) = on_hide.request.borrow_mut().take() {
            request.abort();
            client::cancel();
        }
        on_hide.proposal.borrow_mut().take();
        on_hide.assistant.set_visible(false);
        on_hide.entry.set_text("");
    });
    window.connect_close_request(|window| {
        dismiss_window(window);
        glib::Propagation::Stop
    });

    // Alt+Space turns the launcher into a centred spotlight until it is hidden. The
    // GNOME extension positions the window by its title.
    let set_spotlight: Rc<dyn Fn(bool)> = {
        let window = window.clone();
        let root = root.clone();
        let search_row = search_row.clone();
        let panel = panel.clone();
        let scroll = scroll.clone();
        let buttons = category_buttons.clone();
        let state = state.clone();
        let results_shell = shell_for_spotlight.clone();
        Rc::new(move |on| {
            state.category.set(Category::All);
            for button in &buttons {
                button.set_visible(on);
                button.remove_css_class("selected");
            }
            // Spotlight floats clear of the bar, so its shadow needs the full room below.
            if compact {
                root.set_margin_bottom(if on { SHADOW } else { BELOW });
            }
            if on {
                window.add_css_class("spotlight");
                window.set_title(Some("Ersa Spotlight"));
                root.reorder_child_after(&panel, Some(&search_row));
                root.set_size_request(600, -1);
                scroll.set_max_content_height(420);
            } else {
                window.remove_css_class("spotlight");
                window.set_title(Some("Ersa Search"));
                root.reorder_child_after(&search_row, Some(&panel));
                root.set_size_request(420, -1);
                scroll.set_max_content_height(280);
                window.set_default_size(-1, -1);
                // Hidden individually too: the card's visibility follows these.
                results_shell.set_visible(false);
                for widget in [
                    scroll.upcast_ref::<gtk::Widget>(),
                    state.empty.upcast_ref(),
                    state.status.upcast_ref(),
                ] {
                    widget.set_visible(false);
                }
            }
        })
    };
    if compact {
        let set_spotlight = set_spotlight.clone();
        window.connect_hide(move |_| set_spotlight(false));
    }
    let morphing: Rc<RefCell<Option<adw::TimedAnimation>>> = Rc::default();
    for (index, button) in category_buttons.iter().enumerate() {
        let morphing = morphing.clone();
        let state = state.clone();
        let buttons = category_buttons.clone();
        let results_shell = shell_for_categories.clone();
        button.connect_clicked(move |button| {
            state.entry.grab_focus();
            let Some(&category) = [Category::Apps, Category::Files, Category::Actions].get(index)
            else {
                state.entry.set_text("ask ");
                state.entry.set_position(-1);
                return;
            };
            // Finish a running change first, so it starts from a settled height.
            if let Some(animation) = morphing.take() {
                animation.skip();
            }
            let height = if state.scroll.is_visible() {
                state.scroll.height()
            } else {
                0
            };
            // A second press on the selected category returns to searching everything.
            let selected = state.category.get() != category;
            buttons
                .iter()
                .for_each(|other| other.remove_css_class("selected"));
            if selected {
                button.add_css_class("selected");
            }
            state
                .category
                .set(if selected { category } else { Category::All });
            state.entry.set_position(-1);
            let query = state.entry.text().to_string();
            state.generation.set(state.generation.get().wrapping_add(1));
            results_shell.set_visible(selected || !query.trim().is_empty());
            show_apps(&state, &query, Vec::new());
            state
                .empty
                .set_visible(selected && state.results.borrow().is_empty());
            *morphing.borrow_mut() = morph_results(&state, height);
        });
    }

    // The launcher runs from login, so it follows later installs and removals.
    let monitor = gio::AppInfoMonitor::get();
    let apps_state = state.clone();
    monitor.connect_changed(move |_| {
        apps_state.apps.replace(installed_apps());
    });
    // Dropping the monitor would stop the notifications.
    std::mem::forget(monitor);

    let shortcut_events = shortcut::start_global_shortcut();
    let shortcut_state = state.clone();
    let app = app.clone();
    let mut summarizing = false;
    let (finished, completed) = mpsc::channel::<Result<(), String>>();
    let shortcut_events = RefCell::new(shortcut_events);
    glib::timeout_add_local(Duration::from_millis(100), move || {
        if let Ok(result) = completed.try_recv() {
            summarizing = false;
            if let Err(error) = result {
                let notification = gio::Notification::new("Ersa Intelligence");
                notification.set_body(Some(&error));
                app.send_notification(Some("ersa-summary"), &notification);
            }
        }
        loop {
            match shortcut_events.borrow().try_recv() {
                Ok(ShortcutEvent::Ready) => {}
                Ok(ShortcutEvent::Summarize) => {
                    if !summarizing && client::enabled() && !shortcut_state.window.is_visible() {
                        summarizing = true;
                        let sender = finished.clone();
                        std::thread::spawn(move || {
                            let _ = sender.send(summarize_selection());
                        });
                    }
                }
                Ok(ShortcutEvent::Toggle) => {
                    if shortcut_state.window.is_visible() && !CLOSING.get() {
                        dismiss_window(&shortcut_state.window);
                    } else {
                        shortcut_state.entry.set_text("");
                        if compact {
                            set_spotlight(true);
                        } else {
                            shortcut_state.window.fullscreen();
                        }
                        reveal_window(&shortcut_state.window);
                        shortcut_state.entry.grab_focus();
                    }
                }
                Ok(ShortcutEvent::Error(error)) => {
                    eprintln!("Shortcut: {error}");
                    return glib::ControlFlow::Break;
                }
                Err(TryRecvError::Empty) => return glib::ControlFlow::Continue,
                Err(TryRecvError::Disconnected) => return glib::ControlFlow::Break,
            }
        }
    });

    if !compact {
        window.fullscreen();
    }
    if !background {
        reveal_window(&window);
        entry.grab_focus();
    }
}

fn user_folders() -> Vec<FileMatch> {
    use glib::UserDirectory::{Desktop, Documents, Downloads, Music, Pictures, Videos};
    [Desktop, Documents, Downloads, Pictures, Music, Videos]
        .into_iter()
        .filter_map(glib::user_special_dir)
        .filter_map(|path| {
            let name = path.file_name()?.to_string_lossy().into_owned();
            Some(FileMatch {
                path,
                name,
                source: "Folder",
            })
        })
        .collect()
}

fn show_apps(state: &Rc<UiState>, query: &str, files: Vec<FileMatch>) {
    let query = query.trim().to_lowercase();
    let needle = query.strip_prefix("open ").unwrap_or(&query);
    let category = state.category.get();
    let wants = |kind: Category| category == Category::All || category == kind;
    let files = if category == Category::Files && needle.is_empty() {
        user_folders()
    } else {
        files
    };
    let mut results = Vec::new();
    if !needle.is_empty() || category != Category::All {
        let mut apps = state
            .apps
            .borrow()
            .iter()
            .filter(|_| wants(Category::Apps))
            .filter_map(|app| {
                let title = app.display_name().to_string();
                let lower = title.to_lowercase();
                let score = if lower == needle {
                    0
                } else if lower.starts_with(needle) {
                    1
                } else if lower.contains(needle) {
                    2
                } else {
                    return None;
                };
                Some((score, title, app.clone()))
            })
            .collect::<Vec<_>>();
        apps.sort_by(|left, right| {
            left.0
                .cmp(&right.0)
                .then_with(|| left.1.to_lowercase().cmp(&right.1.to_lowercase()))
        });
        for (_, title, app) in apps.into_iter().take(if category == Category::Apps {
            usize::MAX
        } else {
            8
        }) {
            results.push(SearchResult {
                title,
                detail: "Application".to_owned(),
                icon: app.icon(),
                icon_name: "application-x-executable-symbolic".to_owned(),
                kind: ResultKind::App(app),
            });
        }
        for file in files
            .into_iter()
            .filter(|_| wants(Category::Files))
            .take(12)
        {
            results.push(SearchResult {
                title: file.name,
                detail: format!(
                    "{} · {}",
                    file.source,
                    file.path
                        .parent()
                        .map(|path| path.display().to_string())
                        .unwrap_or_default()
                ),
                icon: None,
                icon_name: file_icon(&file.path),
                kind: ResultKind::File(file.path),
            });
        }
        for action in available_actions(state)
            .into_iter()
            .filter(|_| wants(Category::Actions))
            // Volume and brightness are commands to type or say, not rows to browse.
            .filter(|action| {
                !matches!(
                    action,
                    SystemAction::VolumeDown
                        | SystemAction::VolumeUp
                        | SystemAction::BrightnessDown
                        | SystemAction::BrightnessUp
                )
            })
        {
            if action.keywords().iter().any(|keyword| {
                keyword.contains(needle) || action.title().to_lowercase().contains(needle)
            }) {
                results.push(SearchResult {
                    title: action.title().to_owned(),
                    detail: action.description().to_owned(),
                    icon: None,
                    icon_name: action.icon().to_owned(),
                    kind: ResultKind::Action(action),
                });
            }
        }
    }

    results.sort_by_key(|result| match &result.kind {
        ResultKind::Action(action) if action.keywords().contains(&needle) => 0,
        _ => 1,
    });
    if category == Category::All && !query.is_empty() && client::enabled() {
        results.push(SearchResult {
            title: "Ask Ersa".to_owned(),
            detail: "Ask Ersa Intelligence about this query".to_owned(),
            icon: None,
            icon_name: "ersa-ask".to_owned(),
            kind: ResultKind::Ask,
        });
    }
    if let Some(value) = calc::evaluate(&query).filter(|_| category == Category::All) {
        results.insert(
            0,
            SearchResult {
                title: format!("= {value}"),
                detail: "Press Enter to copy".to_owned(),
                icon: None,
                icon_name: "accessories-calculator-symbolic".to_owned(),
                kind: ResultKind::Sum(value),
            },
        );
    }
    let previous = state.list.selected_row().and_then(|row| {
        state
            .results
            .borrow()
            .get(row.index() as usize)
            .filter(|result| !matches!(result.kind, ResultKind::Ask) || row.index() != 0)
            .map(|result| result.title.clone())
    });
    while let Some(child) = state.list.row_at_index(0) {
        state.list.remove(&child);
    }
    for result in &results {
        state.list.append(&make_result_row(result));
    }
    state.scroll.set_visible(!results.is_empty());
    *state.results.borrow_mut() = results;

    let index = previous
        .and_then(|title| state.results.borrow().iter().position(|r| r.title == title))
        .unwrap_or(0);
    if let Some(first) = state.list.row_at_index(index as i32) {
        state.list.select_row(Some(&first));
    }
}

fn make_result_row(result: &SearchResult) -> gtk::ListBoxRow {
    let row = gtk::ListBoxRow::new();
    row.add_css_class("result-row");
    row.set_hexpand(true);
    row.set_halign(gtk::Align::Fill);
    let content = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    content.set_hexpand(true);
    content.set_halign(gtk::Align::Fill);
    content.set_margin_top(2);
    content.set_margin_bottom(2);
    content.set_margin_start(8);
    content.set_margin_end(10);
    let icon = if let Some(svg) = system_icon(&result.icon_name) {
        gtk::Image::from_gicon(&gio::BytesIcon::new(&glib::Bytes::from_static(svg)))
    } else if let Some(icon) = &result.icon {
        gtk::Image::from_gicon(icon)
    } else {
        gtk::Image::from_icon_name(&result.icon_name)
    };
    icon.set_pixel_size(24);
    icon.add_css_class("result-icon");
    let labels = gtk::Box::new(gtk::Orientation::Vertical, 3);
    labels.set_hexpand(true);
    labels.set_halign(gtk::Align::Fill);
    labels.set_valign(gtk::Align::Center);
    let title = gtk::Label::new(Some(&result.title));
    title.set_halign(gtk::Align::Fill);
    title.set_xalign(0.0);
    title.set_hexpand(true);
    title.set_ellipsize(gtk::pango::EllipsizeMode::End);
    title.add_css_class("result-title");
    labels.append(&title);
    if matches!(&result.kind, ResultKind::File(_)) {
        let detail = gtk::Label::new(Some(&result.detail));
        detail.set_halign(gtk::Align::Start);
        detail.set_ellipsize(gtk::pango::EllipsizeMode::Middle);
        detail.set_max_width_chars(58);
        detail.add_css_class("result-detail");
        labels.append(&detail);
    }
    let kind = gtk::Label::new(Some(match &result.kind {
        ResultKind::App(_) => "App",
        ResultKind::File(_) => "File",
        ResultKind::Action(_) => "Action",
        ResultKind::Sum(_) => "Copy",
        ResultKind::Ask => "Intelligence",
    }));
    kind.set_valign(gtk::Align::Center);
    kind.set_halign(gtk::Align::End);
    kind.add_css_class("result-kind");
    content.append(&icon);
    content.append(&labels);
    content.append(&kind);
    row.set_tooltip_text(Some(&result.detail));
    row.set_child(Some(&content));
    if let ResultKind::App(app) = &result.kind {
        add_dock_menu(&row, app);
    }
    row
}

thread_local! {
    /// A result's menu takes the focus from the window while it is open.
    static MENU_OPEN: Cell<bool> = const { Cell::new(false) };
}

/// GNOME's pinned applications, which the dock shows. None on other desktops.
fn pinned_apps() -> Option<gio::Settings> {
    gio::SettingsSchemaSource::default()?.lookup("org.gnome.shell", true)?;
    Some(gio::Settings::new("org.gnome.shell"))
}

/// A right click on an application offers to pin it to the dock, or unpin it.
fn add_dock_menu(row: &gtk::ListBoxRow, app: &gio::AppInfo) {
    let (Some(id), Some(settings)) = (app.id(), pinned_apps()) else {
        return;
    };
    let gesture = gtk::GestureClick::new();
    gesture.set_button(gdk::BUTTON_SECONDARY);
    gesture.connect_pressed(move |gesture, _, x, y| {
        let Some(row) = gesture.widget() else {
            return;
        };
        gesture.set_state(gtk::EventSequenceState::Claimed);
        let pinned = settings
            .strv("favorite-apps")
            .iter()
            .any(|other| *other == id);
        let button = gtk::Button::with_label(if pinned {
            "Remove from Dock"
        } else {
            "Add to Dock"
        });
        button.add_css_class("flat");
        let popover = gtk::Popover::new();
        popover.add_css_class("dock-menu");
        popover.set_child(Some(&button));
        popover.set_has_arrow(false);
        popover.set_parent(&row);
        popover.set_pointing_to(Some(&gdk::Rectangle::new(x as i32, y as i32, 1, 1)));
        let settings = settings.clone();
        let id = id.clone();
        let menu = popover.downgrade();
        button.connect_clicked(move |_| {
            let mut apps: Vec<String> = settings
                .strv("favorite-apps")
                .iter()
                .map(|app| app.to_string())
                .collect();
            apps.retain(|other| *other != id);
            if !pinned {
                apps.push(id.to_string());
            }
            if let Err(error) = settings.set_strv("favorite-apps", apps) {
                eprintln!("Could not change the dock: {error}");
            }
            if let Some(menu) = menu.upgrade() {
                menu.popdown();
            }
        });
        // Freed after the click has been handled.
        popover.connect_closed(|popover| {
            MENU_OPEN.set(false);
            let popover = popover.clone();
            glib::idle_add_local_once(move || popover.unparent());
        });
        MENU_OPEN.set(true);
        popover.popup();
    });
    row.add_controller(gesture);
}

fn activate_result(state: &Rc<UiState>, index: usize) {
    let Some(result) = state.results.borrow().get(index).cloned() else {
        return;
    };
    if matches!(result.kind, ResultKind::Ask) {
        ask_fallback(state);
        return;
    }
    if let ResultKind::Sum(value) = &result.kind {
        state.window.clipboard().set_text(value);
        dismiss_window(&state.window);
        return;
    }
    if let ResultKind::Action(action) = result.kind {
        perform_action(state, action);
        return;
    }
    launch(state, result);
}

fn perform_action(state: &Rc<UiState>, action: SystemAction) {
    state.speech.stop();
    let state = state.clone();
    let generation = state.generation.get();
    let worker = gio::spawn_blocking(move || action.run());
    glib::spawn_future_local(async move {
        let outcome = worker.await;
        if generation != state.generation.get() {
            return;
        }
        match outcome {
            Ok(Ok(message)) if message.is_empty() || message.starts_with("Opening ") => {
                dismiss_window(&state.window)
            }
            Ok(Ok(message)) => {
                state.status.set_text(&message);
                state.status.set_visible(true);
            }
            _ => {
                state.status.set_text("Could not open settings");
                state.status.set_visible(true);
            }
        }
    });
}

fn launch(state: &Rc<UiState>, result: SearchResult) {
    let outcome = match result.kind {
        ResultKind::App(app) => app
            .launch(&[], None::<&gio::AppLaunchContext>)
            .map(|_| format!("Launching {}…", result.title))
            .map_err(|error| error.to_string()),
        ResultKind::File(path) => gio::AppInfo::launch_default_for_uri(
            &gio::File::for_path(&path).uri(),
            None::<&gio::AppLaunchContext>,
        )
        .map(|_| format!("Opening {}…", result.title))
        .map_err(|error| error.to_string()),
        ResultKind::Action(_) | ResultKind::Sum(_) | ResultKind::Ask => unreachable!(),
    };
    match outcome {
        Ok(message) => {
            state.status.set_visible(false);
            state.status.set_text(&message);
            dismiss_window(&state.window);
        }
        Err(error) => {
            eprintln!("{error}");
            state.status.set_text("Could not open result");
            state.status.set_visible(true);
        }
    }
}

/// Grows or shrinks the results from their old height while the new ones fade
/// in, as macOS Spotlight does. Follows the desktop's animation setting.
fn morph_results(state: &UiState, from: i32) -> Option<adw::TimedAnimation> {
    let scroll = state.scroll.clone();
    let list = state.list.clone();
    if !scroll.is_visible() {
        return None;
    }
    let limit = scroll.max_content_height();
    let to = list
        // -1 while the list has no width yet; GTK warns about widths that are too small.
        .measure(
            gtk::Orientation::Vertical,
            if scroll.width() > 0 {
                scroll.width()
            } else {
                -1
            },
        )
        .1
        .min(limit);
    let target = adw::CallbackAnimationTarget::new({
        let scroll = scroll.clone();
        let list = list.clone();
        move |progress| {
            let height = from + (f64::from(to - from) * progress).round() as i32;
            // The minimum may never pass the maximum, even for a moment.
            scroll.set_min_content_height(-1);
            scroll.set_max_content_height(height);
            scroll.set_min_content_height(height);
            list.set_opacity(progress.clamp(0.0, 1.0));
        }
    });
    let animation = adw::TimedAnimation::new(&scroll, 0.0, 1.0, 220, target);
    animation.set_easing(adw::Easing::EaseOutCubic);
    animation.connect_done({
        let scroll = scroll.clone();
        move |_| {
            scroll.set_min_content_height(-1);
            scroll.set_max_content_height(limit);
        }
    });
    animation.play();
    Some(animation)
}

fn search_image() -> gtk::Image {
    let svg = glib::Bytes::from_static(include_bytes!("../data/icons/search.svg"));
    gtk::Image::from_gicon(&gio::BytesIcon::new(&svg))
}

fn file_icon(path: &PathBuf) -> String {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" => "image-x-generic-symbolic",
        "mp4" | "mkv" | "mov" | "webm" => "video-x-generic-symbolic",
        "mp3" | "flac" | "wav" | "ogg" => "audio-x-generic-symbolic",
        "pdf" | "doc" | "docx" | "odt" | "txt" | "md" => "text-x-generic-symbolic",
        _ if path.is_dir() => "folder-symbolic",
        _ => "unknown-symbolic",
    }
    .to_owned()
}

thread_local! {
    static FADE: RefCell<Option<adw::TimedAnimation>> = const { RefCell::new(None) };
    static CLOSING: Cell<bool> = const { Cell::new(false) };
}

fn fade(
    window: &gtk::Window,
    to: f64,
    milliseconds: u32,
    easing: adw::Easing,
) -> adw::TimedAnimation {
    if let Some(running) = FADE.take() {
        running.pause();
    }
    let target = adw::PropertyAnimationTarget::new(window, "opacity");
    let animation = adw::TimedAnimation::new(window, window.opacity(), to, milliseconds, target);
    animation.set_easing(easing);
    FADE.set(Some(animation.clone()));
    animation
}

fn reveal_window(window: &impl IsA<gtk::Window>) {
    let window = window.upcast_ref();
    CLOSING.set(false);
    if !window.is_visible() {
        window.set_opacity(0.0);
    }
    window.present();
    fade(window, 1.0, 180, adw::Easing::EaseOutCubic).play();
}

fn dismiss_window(window: &impl IsA<gtk::Window>) {
    let window = window.upcast_ref();
    if !window.is_visible() || CLOSING.replace(true) {
        return;
    }
    let animation = fade(window, 0.0, 130, adw::Easing::EaseInQuad);
    let hidden = window.clone();
    animation.connect_done(move |_| {
        CLOSING.set(false);
        hidden.set_visible(false);
        hidden.set_opacity(1.0);
    });
    animation.play();
}

/// The bar writes its colour to a file in the runtime directory; follow it.
fn follow_tint(display: &gdk::Display) {
    let file = gio::File::for_path(glib::user_runtime_dir().join("ersa-tint"));
    let provider = gtk::CssProvider::new();
    gtk::style_context_add_provider_for_display(
        display,
        &provider,
        gtk::STYLE_PROVIDER_PRIORITY_APPLICATION + 1,
    );
    let path = file.path();
    let apply = move || {
        let color = path
            .as_ref()
            .and_then(|path| std::fs::read_to_string(path).ok());
        provider.load_from_data(&color.as_deref().map(tint_css).unwrap_or_default());
    };
    apply();
    match file.monitor_file(gio::FileMonitorFlags::NONE, None::<&gio::Cancellable>) {
        Ok(monitor) => {
            monitor.connect_changed(move |_, _, _, _| apply());
            // Dropping the monitor would stop the notifications.
            std::mem::forget(monitor);
        }
        Err(error) => eprintln!("Tint: {error}"),
    }
}

/// Styles for the colour in "r,g,b" form; nothing for anything else.
fn tint_css(color: &str) -> String {
    let parts: Vec<u8> = color
        .trim()
        .split(',')
        .filter_map(|part| part.parse().ok())
        .collect();
    let [r, g, b] = parts[..] else {
        return String::new();
    };
    let base = format!("rgb({r},{g},{b})");
    format!(
        ".compact .launcher-card, .compact .search-box, .category-button, \
         .category-button:active {{ background: {base}; }}
         .category-button:hover, .category-button.selected, .dock-menu > contents \
         {{ background: mix({base}, white, 0.12); }}"
    )
}

fn install_css() {
    let Some(display) = gdk::Display::default() else {
        return;
    };
    let provider = gtk::CssProvider::new();
    provider.load_from_data(include_str!("../data/style.css"));
    gtk::style_context_add_provider_for_display(
        &display,
        &provider,
        gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
    adw::StyleManager::default().set_color_scheme(adw::ColorScheme::PreferDark);
    follow_tint(&display);
}

fn system_icon(name: &str) -> Option<&'static [u8]> {
    match name {
        "ersa-ask" => Some(include_bytes!("../data/icons/ask.svg")),
        "audio-input-microphone-symbolic" => Some(include_bytes!("../data/icons/microphone.svg")),
        "network-wireless-symbolic" => Some(include_bytes!("../data/icons/network-wireless.svg")),
        "preferences-system-symbolic" => {
            Some(include_bytes!("../data/icons/preferences-system.svg"))
        }
        "network-cellular-symbolic" => Some(include_bytes!("../data/icons/network-cellular.svg")),
        "battery-symbolic" => Some(include_bytes!("../data/icons/battery.svg")),
        "input-keyboard-symbolic" => Some(include_bytes!("../data/icons/input-keyboard.svg")),
        "input-mouse-symbolic" => Some(include_bytes!("../data/icons/input-mouse.svg")),
        "video-display-symbolic" => Some(include_bytes!("../data/icons/video-display.svg")),
        "audio-volume-high-symbolic" => Some(include_bytes!("../data/icons/audio-volume-high.svg")),
        "display-brightness-symbolic" => {
            Some(include_bytes!("../data/icons/display-brightness.svg"))
        }
        "weather-clear-night-symbolic" => {
            Some(include_bytes!("../data/icons/weather-clear-night.svg"))
        }
        "bluetooth-symbolic" => Some(include_bytes!("../data/icons/bluetooth.svg")),
        _ => None,
    }
}

fn available_actions(state: &UiState) -> Vec<SystemAction> {
    let mut actions = vec![
        SystemAction::VolumeDown,
        SystemAction::VolumeUp,
        SystemAction::BrightnessDown,
        SystemAction::BrightnessUp,
        SystemAction::SoundSettings,
        SystemAction::DisplaySettings,
    ];
    actions.extend(state.panels.borrow().iter().copied());
    actions
}

fn ask_fallback(state: &Rc<UiState>) {
    if !client::enabled() {
        return;
    }
    let query = state.entry.text();
    let text = query.trim();
    if text.is_empty() {
        return;
    }
    state.entry.set_text(&format!("ask {text}"));
    state.entry.set_position(-1);
    state.entry.grab_focus();
    ask(state, text, false);
}

fn assistant_query(input: &str) -> Option<&str> {
    if !client::enabled() {
        return None;
    }
    let input = input.trim_start();
    if input.eq_ignore_ascii_case("ask") {
        return Some("");
    }
    input
        .get(..4)
        .filter(|prefix| prefix.eq_ignore_ascii_case("ask "))
        .map(|_| input[4..].trim())
}

fn answer(state: &Rc<UiState>, text: &str, proposal: Option<SystemAction>) {
    state.status.set_visible(false);
    while let Some(child) = state.assistant.first_child() {
        state.assistant.remove(&child);
    }
    let label = gtk::Label::new(Some(text));
    label.set_wrap(true);
    label.set_wrap_mode(gtk::pango::WrapMode::WordChar);
    label.set_xalign(0.);
    label.set_selectable(true);
    label.set_max_width_chars(54);
    let scroll = gtk::ScrolledWindow::builder()
        .child(&label)
        .hscrollbar_policy(gtk::PolicyType::Never)
        .propagate_natural_height(true)
        .max_content_height(260)
        .build();
    state.assistant.append(&scroll);
    *state.proposal.borrow_mut() = proposal;
    if proposal.is_some() {
        let button = gtk::Button::with_label("Confirm");
        button.set_halign(gtk::Align::End);
        button.add_css_class("flat");
        let weak = Rc::downgrade(state);
        button.connect_clicked(move |_| {
            if let Some(state) = weak.upgrade() {
                if let Some(action) = state.proposal.borrow_mut().take() {
                    state.assistant.set_visible(false);
                    perform_action(&state, action);
                }
            }
        });
        state.assistant.append(&button);
    }
    state.assistant.set_visible(true);
}

/// The voice can be requested independently of Intelligence. Keep the request
/// for the next sign-in if the download or registration fails.
fn setup_accessibility_voice() {
    let request = glib::user_config_dir().join("ersa-search/setup-accessibility");
    if !request.is_file()
        || glib::user_name()
            .to_string_lossy()
            .starts_with("gnome-initial-setup")
    {
        return;
    }
    match std::process::Command::new("ersa-setup-accessibility").status() {
        Ok(status) if status.success() => {
            if let Err(error) = std::fs::remove_file(request) {
                eprintln!("Ersa accessibility: {error}");
            }
        }
        Ok(status) => eprintln!("Ersa accessibility setup: {status}"),
        Err(error) => eprintln!("Ersa accessibility: {error}"),
    }
}

/// Initial setup cannot download the model itself: it runs before the account
/// has a session. It leaves a note, which the first sign-in acts on.
fn download_chosen_at_setup() {
    let note = glib::user_config_dir().join("ersa-search/download-model");
    // The setup session is not the account the note is for.
    let user = glib::user_name();
    if !note.is_file() || user.to_string_lossy().starts_with("gnome-initial-setup") {
        return;
    }
    let asked = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).and_then(|bus| {
        bus.call_sync(
            Some(service::NAME),
            service::PATH,
            service::PROVIDER,
            "Run",
            Some(&("model",).to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            30_000,
            gio::Cancellable::NONE,
        )
    });
    match asked {
        Ok(_) => {
            let _ = std::fs::remove_file(note);
        }
        // Tried again at the next sign-in.
        Err(error) => eprintln!("Ersa Intelligence: {error}"),
    }
}

/// What is wanted of a request such as "make me a widget for the time in Tokyo".
fn widget_wish(command: &str) -> Option<String> {
    fn without<'a>(mut text: &'a str, leading: &[&str]) -> &'a str {
        loop {
            text = text.trim();
            let (first, rest) = text.split_once(' ').unwrap_or((text, ""));
            if first.is_empty() || !leading.contains(&first) {
                return text;
            }
            text = rest;
        }
    }
    let (verb, rest) = command.split_once(' ')?;
    if !["make", "create", "add"].contains(&verb) {
        return None;
    }
    let (before, after) = rest.split_once("widget")?;
    let before = without(before, &["me", "a", "an", "new", "desktop"]);
    let after = without(
        after,
        &[
            "for", "of", "with", "showing", "that", "which", "shows", "to",
        ],
    );
    let wish = format!("{before} {after}").trim().to_owned();
    (!wish.is_empty()).then_some(wish)
}

fn ask(state: &Rc<UiState>, text: &str, spoken: bool) {
    if !client::enabled() || state.request.borrow().is_some() {
        return;
    }
    state.assistant.set_visible(false);
    state.proposal.borrow_mut().take();
    let command = text.trim().trim_end_matches(['.', '?', '!']).to_lowercase();
    let command = command.strip_prefix("please ").unwrap_or(&command);
    let clock = match command {
        "what time is it" | "time" | "current time" => Some("%H:%M"),
        "what is the date" | "what's the date" | "date" | "what day is it" => Some("%A, %d %B %Y"),
        _ => None,
    };
    if let Some(format) = clock {
        if let Ok(now) = glib::DateTime::now_local().and_then(|now| now.format(format)) {
            answer(state, &now, None);
            if spoken {
                let speech = if format == "%H:%M" {
                    glib::DateTime::now_local()
                        .and_then(|time| time.format("%I:%M %p"))
                        .unwrap_or(now)
                } else {
                    now
                };
                state
                    .speech
                    .speak(&speech, &state.microphone, &state.status);
            }
            return;
        }
    }
    if let Some(wish) = widget_wish(command).filter(|_| settings::gnome()) {
        state.status.set_text("Making a widget…");
        state.status.set_visible(true);
        let current = state.clone();
        let task = glib::spawn_future_local(async move {
            let result = client::widget(wish).await;
            current.request.borrow_mut().take();
            match result {
                Ok(title) => {
                    let done = format!("Added “{title}” to your desktop.");
                    answer(&current, &done, None);
                    if spoken {
                        current
                            .speech
                            .speak(&done, &current.microphone, &current.status);
                    }
                }
                Err(error) => {
                    current.status.set_text(&error);
                    current.status.set_visible(true);
                }
            }
        });
        *state.request.borrow_mut() = Some(task);
        return;
    }
    let actions = available_actions(state);
    let target = command
        .strip_prefix("open ")
        .or_else(|| command.strip_prefix("launch "));
    let name = target.unwrap_or(command);
    let name = match name {
        "turn up the volume" | "volume up" | "increase volume" | "increase the volume" => {
            "raise volume"
        }
        "turn down the volume" | "volume down" | "decrease volume" | "decrease the volume" => {
            "lower volume"
        }
        "increase brightness" | "brightness up" => "raise brightness",
        "decrease brightness" | "brightness down" => "lower brightness",
        other => other,
    };
    let name = match name {
        "wifi settings" | "wi-fi settings" | "wireless settings" => "wi-fi",
        "bluetooth settings" => "bluetooth",
        "system settings" => "settings",
        other => other,
    };
    if let Some(action) = actions.iter().find(|action| {
        action.title().eq_ignore_ascii_case(name)
            || (target.is_some()
                && matches!(action, SystemAction::Panel(_))
                && action.keywords().contains(&name))
    }) {
        perform_action(state, *action);
        return;
    }
    if let Some(target) = target {
        let installed = state.apps.borrow().clone();
        let mut apps = installed
            .iter()
            .filter(|app| app.display_name().eq_ignore_ascii_case(target));
        if let Some(app) = apps.next().filter(|_| apps.next().is_none()) {
            launch(
                state,
                SearchResult {
                    title: app.display_name().to_string(),
                    detail: String::new(),
                    icon: None,
                    icon_name: String::new(),
                    kind: ResultKind::App(app.clone()),
                },
            );
            return;
        }
    }
    let names = actions
        .iter()
        .map(|action| action.title().to_owned())
        .collect();
    let prompt = text.to_owned();
    state
        .status
        .set_text(&format!("{} · Thinking…", client::model()));
    state.status.set_visible(true);
    let current = state.clone();
    let task = glib::spawn_future_local(async move {
        let result = client::ask(prompt, names).await;
        current.request.borrow_mut().take();
        match result {
            Ok(intelligence::Reply::Answer(text)) => {
                answer(&current, &text, None);
                if spoken {
                    current
                        .speech
                        .speak(&text, &current.microphone, &current.status);
                }
            }
            Ok(intelligence::Reply::WebAnswer(text, sources)) => {
                answer(&current, &text, None);
                let links = gtk::Box::new(gtk::Orientation::Vertical, 0);
                for (title, url) in sources {
                    let link = gtk::LinkButton::with_label(&url, &title);
                    link.set_halign(gtk::Align::Start);
                    link.set_tooltip_text(Some(&url));
                    if let Some(label) = link.child().and_downcast::<gtk::Label>() {
                        label.set_max_width_chars(48);
                        label.set_ellipsize(gtk::pango::EllipsizeMode::End);
                    }
                    links.append(&link);
                }
                current.assistant.append(&links);
                if spoken {
                    current
                        .speech
                        .speak(&text, &current.microphone, &current.status);
                }
            }
            Ok(intelligence::Reply::Proposal(name)) => {
                if let Some(action) = actions.into_iter().find(|action| action.title() == name) {
                    answer(&current, &format!("{}?", action.title()), Some(action));
                    if spoken {
                        current.speech.speak(
                            &format!("Should I {}?", action.title().to_lowercase()),
                            &current.microphone,
                            &current.status,
                        );
                    }
                }
            }
            Err(error) => {
                current.status.set_text(&error);
                current.status.set_visible(true);
            }
        }
    });
    *state.request.borrow_mut() = Some(task);
}

#[cfg(test)]
mod widget_tests {
    use super::widget_wish;

    #[test]
    fn widget_requests_are_recognised() {
        let wish = |text| widget_wish(text);
        assert_eq!(
            wish("make me a widget for time in tokyo").as_deref(),
            Some("time in tokyo")
        );
        assert_eq!(
            wish("add a days until new year widget").as_deref(),
            Some("days until new year")
        );
        assert_eq!(
            wish("create a new widget to remind me to stretch").as_deref(),
            Some("remind me to stretch")
        );
        assert_eq!(wish("make me a widget"), None);
        assert_eq!(wish("what is a widget"), None);
    }
}
