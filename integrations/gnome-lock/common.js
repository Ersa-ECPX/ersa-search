// What the lock screen and the login screen share.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';

export function place(actor, x, y, width, height) {
    const box = new Clutter.ActorBox();
    box.set_origin(Math.round(x), Math.round(y));
    box.set_size(Math.round(width), Math.round(height));
    actor.allocate(box);
}

// The thin clock and date. stop() ends its ticking.
export function makeClock(owner) {
    const actor = new St.BoxLayout({style_class: 'ersa-lock-clock', orientation: Clutter.Orientation.VERTICAL});
    // The day stands out; the date follows it, quieter, above the time.
    const line = new St.BoxLayout({style_class: 'ersa-lock-date'});
    const day = new St.Label({style_class: 'ersa-lock-day'});
    const date = new St.Label({style_class: 'ersa-lock-month'});
    const time = new St.Label({style_class: 'ersa-lock-time'});
    line.add_child(day);
    line.add_child(date);
    actor.add_child(line);
    actor.add_child(time);
    const wallClock = new GnomeDesktop.WallClock({time_only: true});
    const tick = () => {
        time.text = wallClock.clock.trim();
        const now = new Date();
        day.text = new Intl.DateTimeFormat(undefined, {weekday: 'long'}).format(now);
        date.text = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'long'}).format(now);
    };
    wallClock.connectObject('notify::clock', tick, owner);
    tick();
    return {actor, stop: () => {
        wallClock.disconnectObject(owner);
        wallClock.run_dispose();
    }};
}

// The bar's tint recipe, mixed from the foot of the wallpaper on show here.
// The bar's own last colour would be that of whatever window was open.
export function surface() {
    let color = [54, 54, 58];
    try {
        const dark = St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK;
        const uri = new Gio.Settings({schema_id: 'org.gnome.desktop.background'})
            .get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        const small = GdkPixbuf.Pixbuf.new_from_file_at_scale(Gio.File.new_for_uri(uri).get_path(), 32, 32, false);
        const pixels = small.get_pixels();
        const step = small.get_n_channels();
        const total = [0, 0, 0];
        // The lower third, where the cards sit.
        for (let y = 22; y < 32; y++) {
            for (let x = 0; x < 32; x++)
                total.forEach((_, i) => (total[i] += pixels[y * small.get_rowstride() + x * step + i] / 320));
        }
        const mixed = total.map((value, i) => (color[i] + value) / 2);
        const luminance = 0.2126 * mixed[0] + 0.7152 * mixed[1] + 0.0722 * mixed[2];
        color = mixed.map(value => Math.round(value * Math.min(1, 80 / luminance)));
    } catch (error) {
        // A wallpaper that cannot be read as a picture, such as a slideshow.
        console.debug(`Ersa: ${error.message}`);
    }
    return `background-color: rgb(${color.join(',')});`;
}

// GNOME stacks the picture over the name; here they share a row.
export function dressPrompt(prompt, {owner, undo, icon, tint, back = false}) {
    if (!prompt._userWell)
        return;
    prompt.x_align = Clutter.ActorAlign.FILL;
    prompt.add_style_class_name('ersa-lock-live');
    // The hidden Back button still takes room on both sides. Escape goes back.
    if (prompt.cancelButton && !back)
        prompt.cancelButton.set({style: 'min-width: 0; padding: 0; margin: 0; border: none; icon-size: 0;', width: 0});
    // An empty line GNOME keeps for the Caps Lock warning.
    const spacer = prompt._inputWell?.get_children()
        .find(child => child instanceof St.Label && !child.style_class);
    if (spacer)
        spacer.style = 'font-size: 1px;';
    let gone = false;
    prompt.connectObject('destroy', () => (gone = true), owner);
    // The card is the name and the field. Errors get a card of their own above
    // it, so that a long one does not stretch the card below the field.
    for (const [part, name] of [[prompt._userWell, 'ersa-lock-who'], [prompt._inputWell, 'ersa-lock-input']]) {
        part.add_style_class_name(name);
        part.style = tint;
        undo.push(() => {
            if (gone)
                return;
            part.remove_style_class_name(name);
            part.style = null;
        });
    }
    const message = prompt._message;
    if (message) {
        const home = message.get_parent();
        home.remove_child(message);
        prompt.insert_child_at_index(message, 0);
        message.set({x_align: Clutter.ActorAlign.FILL, style: tint});
        const fit = () => (message.visible = !!message.text);
        message.connectObject('notify::text', fit, owner);
        fit();
        undo.push(() => {
            if (gone)
                return;
            prompt.remove_child(message);
            home.add_child(message);
            message.set({x_align: Clutter.ActorAlign.CENTER, style: null, visible: true});
        });
    }
    const next = prompt._nextButton;
    if (next) {
        next.child = new St.Icon({gicon: icon('arrow'), icon_size: 18, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER});
        undo.push(() => !gone && (next.icon_name = 'go-next-symbolic'));
    }
    const sideways = () => {
        const who = prompt._userWell.get_child();
        if (!who)
            return;
        who.orientation = Clutter.Orientation.HORIZONTAL;
        who.x_align = Clutter.ActorAlign.START;
        who.x_expand = true;
        who.remove_style_class_name('vertical');
        who.add_style_class_name('horizontal');
    };
    prompt._userWell.connectObject('notify::child', sideways, owner);
    sideways();
}
