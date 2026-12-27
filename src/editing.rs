use crate::UiState;
use gtk::prelude::*;
use std::rc::Rc;

pub fn attach(state: &Rc<UiState>) {
    let menu = gio::Menu::new();
    menu.append(Some("Summarize with Ersa"), Some("ersa.summarize"));
    state.entry.set_extra_menu(Some(&menu));
    let group = gio::SimpleActionGroup::new();
    let action = gio::SimpleAction::new("summarize", None);
    group.add_action(&action);
    state.entry.insert_action_group("ersa", Some(&group));
    let entry = state.entry.clone();
    let update = action.clone();
    let refresh = move |entry: &gtk::Entry| {
        update.set_enabled(
            entry.is_editable() && entry.selection_bounds().is_some() && crate::client::enabled(),
        );
    };
    refresh(&entry);
    let settings = refresh.clone();
    let weak_entry = entry.downgrade();
    glib::timeout_add_local(std::time::Duration::from_millis(500), move || {
        let Some(entry) = weak_entry.upgrade() else {
            return glib::ControlFlow::Break;
        };
        settings(&entry);
        glib::ControlFlow::Continue
    });
    let selection = refresh.clone();
    entry.connect_selection_bound_notify(move |entry| selection(entry));
    entry.connect_cursor_position_notify(move |entry| refresh(entry));
    let weak = Rc::downgrade(state);
    action.connect_activate(move |_, _| {
        let Some(state) = weak.upgrade() else { return };
        if state.request.borrow().is_some() || !crate::client::enabled() {
            return;
        }
        let Some((start, end)) = state.entry.selection_bounds() else {
            return;
        };
        let selected = state.entry.chars(start, end).to_string();
        let generation = state.generation.get();
        state.status.set_text("Summarizing…");
        state.status.set_visible(true);
        let current = state.clone();
        let task = glib::spawn_future_local(async move {
            let result = crate::client::transform("summarize", selected).await;
            current.request.borrow_mut().take();
            if current.generation.get() != generation || !crate::client::enabled() {
                return;
            }
            current.status.set_visible(false);
            if current.entry.selection_bounds() != Some((start, end))
                || !current.entry.is_editable()
            {
                return;
            }
            match result {
                Ok(summary) => {
                    let mut position = start;
                    current.entry.delete_text(start, end);
                    current.entry.insert_text(&summary, &mut position);
                    current.entry.set_position(position);
                }
                Err(error) => {
                    current.status.set_text(&error);
                    current.status.set_visible(true);
                }
            }
        });
        *state.request.borrow_mut() = Some(task);
    });
}
