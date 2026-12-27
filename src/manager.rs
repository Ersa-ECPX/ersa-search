//! The Ersa Intelligence window, for systems without Deck. It draws the same page description Deck does, one sidebar entry per
//! group, and only talks to `org.ersa.Intelligence1`.
use std::{cell::RefCell, collections::HashMap, os::unix::process::CommandExt, rc::Rc};

use adw::prelude::*;
use gio::prelude::*;
use glib::variant::ToVariant;
use libadwaita as adw;
use serde_json::Value;

use crate::service::{NAME, PATH, PROVIDER};

struct Window {
    bus: gio::DBusConnection,
    window: adw::ApplicationWindow,
    sidebar: gtk::ListBox,
    stack: gtk::Stack,
    title: adw::NavigationPage,
    split: adw::NavigationSplitView,
    banner: adw::Banner,
    // Set while the rows are being filled, so that filling them changes nothing.
    drawing: std::cell::Cell<bool>,
    names: RefCell<Vec<String>>,
    // The bars on show, moved in place as a download goes on.
    bars: RefCell<HashMap<String, (gtk::ProgressBar, gtk::Label)>>,
}

/// A share of the whole, or a pulse when there is none to tell.
fn fill(bar: &gtk::ProgressBar, value: f64) {
    if value < 0.0 {
        bar.pulse();
    } else {
        bar.set_fraction(value);
    }
}

pub fn run() -> glib::ExitCode {
    // Where Deck is installed, it is the one place these are set.
    if let Some(deck) = glib::find_program_in_path("ersa-deck") {
        let error = std::process::Command::new(deck)
            .args(["--page", "intelligence"])
            .exec();
        eprintln!("Deck: {error}");
    }
    adw::init().expect("libadwaita initialization failed");
    let app = adw::Application::builder()
        .application_id("dev.ersa.Intelligence")
        .build();
    app.connect_activate(|app| match app.windows().first() {
        Some(window) => window.present(),
        None => build(app),
    });
    app.run_with_args(&["ersa-search"])
}

fn build(app: &adw::Application) {
    let window = adw::ApplicationWindow::builder()
        .application(app)
        .title("Ersa Intelligence")
        .default_width(860)
        .default_height(600)
        .width_request(360)
        .height_request(360)
        .build();
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        window.set_content(Some(
            &adw::StatusPage::builder()
                .title("There is no session bus")
                .build(),
        ));
        window.present();
        return;
    };

    let sidebar = gtk::ListBox::new();
    sidebar.add_css_class("navigation-sidebar");
    let side = adw::ToolbarView::new();
    side.add_top_bar(&adw::HeaderBar::new());
    side.set_content(Some(
        &gtk::ScrolledWindow::builder()
            .hscrollbar_policy(gtk::PolicyType::Never)
            .child(&sidebar)
            .build(),
    ));

    let stack = gtk::Stack::new();
    stack.set_transition_type(gtk::StackTransitionType::Crossfade);
    let banner = adw::Banner::new("");
    let view = adw::ToolbarView::new();
    view.add_top_bar(&adw::HeaderBar::new());
    view.add_top_bar(&banner);
    view.set_content(Some(&stack));
    let title = adw::NavigationPage::new(&view, "Ersa Intelligence");

    let split = adw::NavigationSplitView::new();
    split.set_min_sidebar_width(200.0);
    split.set_sidebar(Some(&adw::NavigationPage::new(&side, "Intelligence")));
    split.set_content(Some(&title));
    window.set_content(Some(&split));
    let narrow = adw::Breakpoint::new(
        adw::BreakpointCondition::parse("max-width: 560sp").expect("valid condition"),
    );
    narrow.add_setter(&split, "collapsed", Some(&true.to_value()));
    window.add_breakpoint(narrow);

    let this = Rc::new(Window {
        bus: bus.clone(),
        window: window.clone(),
        sidebar: sidebar.clone(),
        stack,
        title,
        split,
        banner,
        drawing: Default::default(),
        names: Default::default(),
        bars: Default::default(),
    });
    let moving = this.clone();
    let progress = bus.subscribe_to_signal(
        Some(NAME),
        Some(PROVIDER),
        Some("Progress"),
        Some(PATH),
        None,
        gio::DBusSignalFlags::NONE,
        move |signal| {
            if let Some((id, value, text)) = signal.parameters.get::<(String, f64, String)>()
                && let Some((bar, label)) = moving.bars.borrow().get(&id)
            {
                fill(bar, value);
                label.set_label(&text);
            }
        },
    );
    std::mem::forget(progress);
    let shown = this.clone();
    sidebar.connect_row_selected(move |_, row| {
        let Some(row) = row else { return };
        let Some(name) = shown.names.borrow().get(row.index() as usize).cloned() else {
            return;
        };
        shown.stack.set_visible_child_name(&name);
        shown.title.set_title(&name);
        shown.split.set_show_content(true);
    });
    let changed = this.clone();
    let subscription = bus.subscribe_to_signal(
        Some(NAME),
        Some(PROVIDER),
        Some("Changed"),
        Some(PATH),
        None,
        gio::DBusSignalFlags::NONE,
        move |_| changed.clone().load(),
    );
    // The subscription lasts as long as the window.
    std::mem::forget(subscription);
    this.load();
    window.present();
}

impl Window {
    fn call(
        self: &Rc<Self>,
        method: &'static str,
        parameters: Option<glib::Variant>,
        done: impl FnOnce(Rc<Self>, glib::Variant) + 'static,
    ) {
        let this = self.clone();
        self.bus.call(
            Some(NAME),
            PATH,
            PROVIDER,
            method,
            parameters.as_ref(),
            None,
            gio::DBusCallFlags::NONE,
            30_000,
            gio::Cancellable::NONE,
            move |result| match result {
                Ok(reply) => done(this, reply),
                Err(mut error) => {
                    gio::DBusError::strip_remote_error(&mut error);
                    this.banner.set_title(error.message());
                    this.banner.set_revealed(true);
                }
            },
        );
    }

    fn load(self: Rc<Self>) {
        self.call("Describe", None, |this, reply| {
            let page = reply.get::<(String,)>().map(|(page,)| page);
            if let Some(page) = page.and_then(|page| serde_json::from_str(&page).ok()) {
                this.draw(&page);
            }
        });
    }

    fn set(self: &Rc<Self>, id: &str, value: glib::Variant) {
        if self.drawing.get() {
            return;
        }
        // A refusal is shown, and the rows go back to what is really set.
        let this = self.clone();
        let parameters = (id, value).to_variant();
        self.bus.call(
            Some(NAME),
            PATH,
            PROVIDER,
            "Set",
            Some(&parameters),
            None,
            gio::DBusCallFlags::NONE,
            30_000,
            gio::Cancellable::NONE,
            move |result| {
                if let Err(mut error) = result {
                    gio::DBusError::strip_remote_error(&mut error);
                    let message = error.message().to_owned();
                    this.call("Describe", None, move |this, reply| {
                        let page = reply.get::<(String,)>().map(|(page,)| page);
                        if let Some(page) = page.and_then(|page| serde_json::from_str(&page).ok()) {
                            this.draw(&page);
                        }
                        this.banner.set_title(&message);
                        this.banner.set_revealed(true);
                    });
                }
            },
        );
    }

    fn draw(self: &Rc<Self>, page: &Value) {
        self.drawing.set(true);
        let message = page["message"].as_str().unwrap_or_default();
        self.banner.set_title(message);
        self.banner.set_revealed(!message.is_empty());
        let current = self.stack.visible_child_name();
        while let Some(row) = self.sidebar.row_at_index(0) {
            self.sidebar.remove(&row);
        }
        while let Some(child) = self.stack.first_child() {
            self.stack.remove(&child);
        }
        let mut names = Vec::new();
        self.bars.borrow_mut().clear();
        for (index, group) in page["groups"].as_array().into_iter().flatten().enumerate() {
            let name = group["title"].as_str().unwrap_or("General").to_owned();
            let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
            row.set_margin_top(8);
            row.set_margin_bottom(8);
            row.set_margin_start(4);
            row.append(&gtk::Image::from_icon_name(
                group["icon"]
                    .as_str()
                    .unwrap_or("preferences-system-symbolic"),
            ));
            row.append(&gtk::Label::new(Some(&name)));
            self.sidebar.append(&row);

            let preferences = adw::PreferencesPage::new();
            let rows = adw::PreferencesGroup::new();
            if index == 0 {
                rows.set_description(page["description"].as_str());
            }
            for spec in group["rows"].as_array().into_iter().flatten() {
                rows.add(&self.row(spec));
            }
            preferences.add(&rows);
            self.stack.add_named(&preferences, Some(&name));
            names.push(name);
        }
        let selected = current
            .and_then(|current| names.iter().position(|name| *name == current.as_str()))
            .unwrap_or(0);
        *self.names.borrow_mut() = names;
        let show = self.split.shows_content();
        if let Some(row) = self.sidebar.row_at_index(selected as i32) {
            self.sidebar.select_row(Some(&row));
        }
        self.split.set_show_content(show);
        self.drawing.set(false);
    }

    fn row(self: &Rc<Self>, spec: &Value) -> gtk::Widget {
        let text = |key: &str| spec[key].as_str().unwrap_or_default().to_owned();
        let (id, title, subtitle) = (text("id"), text("title"), text("subtitle"));
        let sensitive = spec["sensitive"].as_bool().unwrap_or(true);
        let this = self.clone();
        if spec["kind"].as_str() == Some("progress") {
            let body = gtk::Box::new(gtk::Orientation::Vertical, 8);
            for side in [gtk::Widget::set_margin_top, gtk::Widget::set_margin_bottom] {
                side(body.upcast_ref(), 12);
            }
            body.set_margin_start(12);
            body.set_margin_end(12);
            let heading = gtk::Label::new(Some(&title));
            heading.set_xalign(0.0);
            let bar = gtk::ProgressBar::new();
            fill(&bar, spec["value"].as_f64().unwrap_or(-1.0));
            let label = gtk::Label::new(Some(&subtitle));
            label.set_xalign(0.0);
            label.add_css_class("dim-label");
            label.add_css_class("caption");
            body.append(&heading);
            body.append(&bar);
            body.append(&label);
            let row = adw::PreferencesRow::new();
            row.set_child(Some(&body));
            row.set_activatable(false);
            self.bars.borrow_mut().insert(id, (bar, label));
            return row.upcast();
        }
        let widget: adw::PreferencesRow = match spec["kind"].as_str().unwrap_or_default() {
            "switch" => {
                let row = adw::SwitchRow::new();
                row.set_subtitle(&subtitle);
                row.set_active(spec["value"].as_bool().unwrap_or(false));
                row.connect_active_notify(move |row| this.set(&id, row.is_active().to_variant()));
                row.upcast()
            }
            "choice" => {
                let choices: Vec<(String, String)> = spec["choices"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|choice| {
                        Some((
                            choice[0].as_str()?.to_owned(),
                            choice[1].as_str()?.to_owned(),
                        ))
                    })
                    .collect();
                let labels: Vec<&str> = choices.iter().map(|(_, label)| label.as_str()).collect();
                let row = adw::ComboRow::new();
                row.set_model(Some(&gtk::StringList::new(&labels)));
                let value = text("value");
                let selected = choices.iter().position(|(id, _)| *id == value);
                row.set_selected(selected.unwrap_or(0) as u32);
                row.connect_selected_notify(move |row| {
                    if let Some((value, _)) = choices.get(row.selected() as usize) {
                        this.set(&id, value.to_variant());
                    }
                });
                row.upcast()
            }
            "entry" => {
                let row = adw::EntryRow::new();
                row.set_show_apply_button(true);
                row.set_text(&text("value"));
                row.connect_apply(move |row| this.set(&id, row.text().to_variant()));
                row.upcast()
            }
            kind => {
                let row = adw::ActionRow::new();
                row.set_subtitle(&subtitle);
                let button = gtk::Button::with_label(&text("label"));
                button.set_valign(gtk::Align::Center);
                if spec["destructive"].as_bool() == Some(true) {
                    button.add_css_class("destructive-action");
                }
                row.add_suffix(&button);
                if kind == "file" {
                    let patterns: Vec<String> = spec["patterns"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|pattern| pattern.as_str().map(str::to_owned))
                        .collect();
                    button.connect_clicked(move |_| this.choose_file(id.clone(), &patterns));
                } else {
                    let confirm = spec["confirm"].as_str().map(str::to_owned);
                    let (label, heading) = (text("label"), title.clone());
                    button.connect_clicked(move |_| match &confirm {
                        Some(body) => this.confirm(&heading, body, &label, id.clone()),
                        None => this.act(id.clone()),
                    });
                }
                row.upcast()
            }
        };
        widget.set_use_markup(false);
        widget.set_title(&title);
        widget.set_sensitive(sensitive);
        widget.upcast()
    }

    fn act(self: &Rc<Self>, id: String) {
        self.call("Run", Some((id,).to_variant()), |_, _| {});
    }

    fn confirm(self: &Rc<Self>, heading: &str, body: &str, label: &str, id: String) {
        let dialog = adw::AlertDialog::new(Some(heading), Some(body));
        dialog.add_response("cancel", "Cancel");
        dialog.add_response("yes", label);
        dialog.set_response_appearance("yes", adw::ResponseAppearance::Destructive);
        dialog.set_close_response("cancel");
        let this = self.clone();
        dialog.connect_response(Some("yes"), move |_, _| this.act(id.clone()));
        dialog.present(Some(&self.window));
    }

    fn choose_file(self: &Rc<Self>, id: String, patterns: &[String]) {
        let chooser = gtk::FileChooserNative::new(
            None,
            Some(&self.window),
            gtk::FileChooserAction::Open,
            None,
            None,
        );
        let filter = gtk::FileFilter::new();
        patterns
            .iter()
            .for_each(|pattern| filter.add_pattern(pattern));
        chooser.add_filter(&filter);
        let this = self.clone();
        // The chooser must be kept alive until it answers.
        let keep = Rc::new(RefCell::new(Some(chooser.clone())));
        chooser.connect_response(move |chooser, response| {
            if response == gtk::ResponseType::Accept
                && let Some(path) = chooser.file().and_then(|file| file.path())
            {
                this.set(&id, path.display().to_string().to_variant());
            }
            keep.borrow_mut().take();
        });
        chooser.show();
    }
}
