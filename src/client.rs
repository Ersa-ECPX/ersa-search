//! The launcher's side of `org.ersa.Intelligence1`.
use std::cell::{Cell, RefCell};

use glib::variant::ToVariant;

use crate::intelligence::Reply;
use crate::service::{NAME, PATH};

thread_local! {
    // Kept current by the service's Changed signal, so nothing has to wait for the bus while drawing.
    static READY: Cell<bool> = const { Cell::new(false) };
    static BOTTOM_RIGHT: Cell<bool> = const { Cell::new(false) };
    static MODEL: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Whether Intelligence has been set up and switched on.
pub fn enabled() -> bool {
    READY.get()
}

/// The name of what answers.
pub fn model() -> String {
    MODEL.with_borrow(Clone::clone)
}

pub fn bottom_right() -> bool {
    BOTTOM_RIGHT.get()
}

fn bus() -> Option<gio::DBusConnection> {
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()
}

async fn call(method: &str, parameters: Option<glib::Variant>) -> Result<glib::Variant, String> {
    let bus = bus().ok_or("There is no session bus.")?;
    bus.call_future(
        Some(NAME),
        PATH,
        NAME,
        method,
        parameters.as_ref(),
        None,
        gio::DBusCallFlags::NONE,
        // A first answer waits for the model to load.
        660_000,
    )
    .await
    .map_err(|mut error| {
        gio::DBusError::strip_remote_error(&mut error);
        error.message().to_owned()
    })
}

fn refresh() {
    glib::spawn_future_local(async {
        let Ok(reply) = call("GetStatus", None).await else {
            READY.set(false);
            return;
        };
        let status = glib::VariantDict::new(Some(&reply.child_value(0)));
        READY.set(status.lookup::<bool>("Ready").ok().flatten() == Some(true));
        MODEL.set(
            status
                .lookup::<String>("Model")
                .ok()
                .flatten()
                .unwrap_or_default(),
        );
        BOTTOM_RIGHT.set(status.lookup::<bool>("BottomRight").ok().flatten() == Some(true));
    });
}

/// Reads the status now and again whenever the service says it changed.
pub fn follow() {
    if let Some(bus) = bus() {
        let subscription = bus.subscribe_to_signal(
            Some(NAME),
            Some(NAME),
            Some("Changed"),
            Some(PATH),
            None,
            gio::DBusSignalFlags::NONE,
            |_| refresh(),
        );
        // Dropping it would stop the notifications.
        std::mem::forget(subscription);
    }
    refresh();
}

pub async fn ask(text: String, actions: Vec<String>) -> Result<Reply, String> {
    let reply = call("Ask", Some((text, actions).to_variant())).await?;
    let (kind, text, sources) = reply
        .get::<(String, String, Vec<(String, String)>)>()
        .ok_or("Could not read the reply.")?;
    Ok(match kind.as_str() {
        "web" => Reply::WebAnswer(text, sources),
        "proposal" => Reply::Proposal(text),
        _ => Reply::Answer(text),
    })
}

pub async fn transform(task: &str, text: String) -> Result<String, String> {
    let reply = call("Transform", Some((task, text).to_variant())).await?;
    reply
        .get::<(String,)>()
        .map(|(result,)| result)
        .ok_or_else(|| "Could not read the reply.".into())
}

/// Has the desktop make a widget; returns its title.
pub async fn widget(wish: String) -> Result<String, String> {
    let bus = bus().ok_or("There is no session bus.")?;
    bus.call_future(
        Some("org.gnome.Shell"),
        "/org/ersa/Widgets",
        "org.ersa.Widgets1",
        "Make",
        Some(&(wish,).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        660_000,
    )
    .await
    .map_err(|mut error| {
        gio::DBusError::strip_remote_error(&mut error);
        error.message().to_owned()
    })?
    .get::<(String,)>()
    .map(|(title,)| title)
    .ok_or_else(|| "Could not add the widget.".into())
}

/// Stops the service working on what was asked.
pub fn cancel() {
    glib::spawn_future_local(async {
        let _ = call("Cancel", None).await;
    });
}
