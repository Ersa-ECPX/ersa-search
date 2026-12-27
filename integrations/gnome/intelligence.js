// Ersa Intelligence from anywhere: select text in any application, press the
// shortcut, and a small card offers what the local model can do with it. The
// same card makes a desktop widget from a description. The service decides
// whether the model on this computer or ChatGPT answers.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {countdown} from './dates.js';
import {cancel, caption, transform} from './ersa.js';

const WIDTH = 360;
const EDGE = 8;
const TASKS = [['summarize', 'Summarize'], ['proofread', 'Proofread'], ['shorten', 'Shorten'], ['explain', 'Explain']];
// Where Ctrl+V does not paste.
const TERMINALS = /term|ghostty|kitty|alacritty|console|konsole|foot|ptyxis/i;

const vertical = Clutter.Orientation.VERTICAL;

// Lets Ersa Search ask for a widget. It is served from GNOME Shell's own bus name.
const WIDGETS = `<node><interface name="org.ersa.Widgets1">
  <method name="Make"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
  <method name="Add"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
</interface></node>`;

function wrapped(styleClass, text = '') {
    const label = new St.Label({style_class: styleClass, text});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

function button(text, action, styleClass = 'ersa-intel-button') {
    const actor = new St.Button({style_class: styleClass, label: text, can_focus: true, x_expand: true});
    actor.connect('clicked', action);
    return actor;
}

export class Intelligence {
    constructor(settings, addWidget) {
        this.settings = settings;
        this.addWidget = addWidget;
        this.bus = Gio.DBusExportedObject.wrapJSObject(WIDGETS, this);
        this.bus.export(Gio.DBus.session, '/org/ersa/Widgets');
        Main.wm.addKeybinding('intelligence-shortcut', settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.open());

        this.card = new St.BoxLayout({style_class: 'ersa-intel', orientation: vertical, reactive: true,
            visible: false, width: WIDTH});
        this.heading = new St.Label({style_class: 'ersa-micro', text: 'Ersa'});
        this.card.add_child(this.heading);
        this.passage = new St.BoxLayout({orientation: vertical, style_class: 'ersa-intel-group'});
        this.preview = wrapped('ersa-intel-preview');
        this.passage.add_child(this.preview);
        const tasks = new St.BoxLayout({style_class: 'ersa-intel-row'});
        for (const [task, name] of TASKS)
            tasks.add_child(button(name, () => this.transform(task)));
        this.passage.add_child(tasks);
        this.card.add_child(this.passage);

        this.answer = wrapped('ersa-intel-answer');
        const holder = new St.BoxLayout({orientation: vertical});
        holder.add_child(this.answer);
        this.scroll = new St.ScrollView({style_class: 'ersa-intel-scroll', child: holder});
        this.card.add_child(this.scroll);
        this.actions = new St.BoxLayout({style_class: 'ersa-intel-row'});
        this.actions.add_child(button('Copy', () => {
            this.copy(this.answer.text);
            this.close();
        }));
        this.replaceButton = button('Replace selection', () => this.replace(), 'ersa-intel-button accent');
        this.actions.add_child(this.replaceButton);
        this.card.add_child(this.actions);

        this.request = new St.Entry({style_class: 'ersa-intel-entry', can_focus: true,
            hint_text: 'Describe a widget, e.g. time in Tokyo'});
        this.request.clutter_text.connect('activate', () => this.makeWidget());
        this.card.add_child(this.request);
        this.card.connect('captured-event', (_, event) => this.filter(event));
        Main.layoutManager.addTopChrome(this.card);

        // "New widget" in the desktop's right-click menu.
        this.items = new Set();
        const group = Main.layoutManager._backgroundGroup;
        group.get_children().forEach(actor => this.offer(actor));
        group.connectObject('child-added', (_, actor) => GLib.idle_add_once(GLib.PRIORITY_DEFAULT,
            () => this.items && this.offer(actor)), this.card);
    }

    offer(actor) {
        const menu = actor._backgroundMenu;
        if (!menu)
            return;
        const item = menu.addAction('New Ersa Widget…', () => this.open({widget: true}));
        this.items.add(item);
        item.connect('destroy', () => this.items?.delete(item));
    }

    open({widget = false} = {}) {
        if (this.card.visible) {
            this.close();
            return;
        }
        const window = global.display.focus_window;
        this.pastes = !!window && !TERMINALS.test(window.get_wm_class() ?? '');
        St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_, text) =>
            this.items && this.show(widget ? '' : (text ?? '').trim()));
    }

    show(text) {
        caption(this.heading, 'Ersa');
        this.text = text;
        this.passage.visible = !!text;
        this.preview.text = text.length > 120 ? `${text.slice(0, 120).replace(/\s+/g, ' ')}…` : text.replace(/\s+/g, ' ');
        this.scroll.visible = this.actions.visible = false;
        this.request.text = '';
        this.card.show();
        this.place();
        this.grab = Main.pushModal(this.card, {actionMode: Shell.ActionMode.POPUP});
        if (!text)
            this.request.grab_key_focus();
    }

    // At the pointer, kept on its monitor; it grows downwards until it would not fit.
    place() {
        const [x, y] = global.get_pointer();
        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        this.spot = {x: Math.max(area.x + EDGE, Math.min(x, area.x + area.width - WIDTH - EDGE)), y, area};
        this.fit();
    }

    // Moved up as it grows, so that the answer never leaves the screen.
    fit() {
        const {x, y, area} = this.spot;
        const [, height] = this.card.get_preferred_height(WIDTH);
        this.card.set_position(x, Math.max(area.y + EDGE, Math.min(y, area.y + area.height - height - EDGE)));
    }

    filter(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) &&
            !this.card.contains(global.stage.get_event_actor(event))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Asks the local model and hands its answer, or shows its complaint.
    run(task, input, done) {
        this.cancel();
        this.scroll.visible = true;
        this.actions.visible = false;
        this.answer.text = 'Thinking…';
        this.fit();
        const cancellable = this.cancellable = new Gio.Cancellable();
        transform(task, input, cancellable, (output, problem) => {
            this.cancellable = null;
            try {
                if (problem)
                    throw new Error(problem);
                done(output);
            } catch (error) {
                this.answer.text = error.message;
            }
            if (this.card?.visible)
                this.fit();
        });
    }

    transform(task) {
        this.run(task, this.text, output => {
            this.answer.text = output;
            this.actions.visible = true;
            this.replaceButton.visible = this.pastes && task !== 'explain';
        });
    }

    // A countdown is worked out here; anything else the model designs.
    design(wish, cancellable, done) {
        const finish = (spec, problem) => {
            try {
                if (problem)
                    throw new Error(problem);
                this.addWidget(spec);
                done(spec.title);
            } catch (error) {
                done(null, error.message);
            }
        };
        const dated = countdown(wish);
        if (dated) {
            finish(dated);
            return;
        }
        transform('design', `Request: ${wish}`, cancellable, (output, problem) => {
            let spec = null;
            try {
                spec = output && JSON.parse(output);
            } catch {
                problem = 'Could not read the widget.';
            }
            finish(spec, problem);
        });
    }

    makeWidget() {
        const wish = this.request.text.trim();
        if (!wish)
            return;
        this.cancel();
        this.scroll.visible = true;
        this.actions.visible = false;
        this.answer.text = 'Thinking…';
        this.fit();
        const cancellable = this.cancellable = new Gio.Cancellable();
        this.design(wish, cancellable, (title, problem) => {
            // Closed or asked for something else in the meantime.
            if (cancellable.is_cancelled())
                return;
            this.cancellable = null;
            if (!problem) {
                this.close();
                return;
            }
            this.answer.text = problem;
            this.fit();
        });
    }

    // A widget already written out, by ChatGPT or another app. It is checked like any other.
    AddAsync([source], invocation) {
        try {
            const {title, blocks, accent} = JSON.parse(source);
            this.addWidget({title, blocks, accent});
            invocation.return_value(new GLib.Variant('(s)', [String(title)]));
        } catch (error) {
            invocation.return_dbus_error('org.ersa.Widgets1.Failed', error.message);
        }
    }

    MakeAsync([wish], invocation) {
        this.design(wish.slice(0, 500), new Gio.Cancellable(), (title, problem) => {
            if (problem)
                invocation.return_dbus_error('org.ersa.Widgets1.Failed', problem);
            else
                invocation.return_value(new GLib.Variant('(s)', [title]));
        });
    }

    copy(text) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    }

    // The answer is pasted over the selection, which the window still holds.
    replace() {
        this.copy(this.answer.text);
        this.close();
        this.pasting = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this.pasting = 0;
            const seat = global.stage.context.get_backend().get_default_seat();
            const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            const time = GLib.get_monotonic_time();
            keyboard.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(time + 1000, Clutter.KEY_v, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(time + 2000, Clutter.KEY_v, Clutter.KeyState.RELEASED);
            keyboard.notify_keyval(time + 3000, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
            return GLib.SOURCE_REMOVE;
        });
    }

    cancel() {
        cancel(this.cancellable);
        this.cancellable = null;
    }

    close() {
        if (!this.card.visible)
            return;
        this.cancel();
        Main.popModal(this.grab);
        this.grab = null;
        this.card.hide();
    }

    destroy() {
        this.bus.unexport();
        this.close();
        if (this.pasting)
            GLib.Source.remove(this.pasting);
        Main.wm.removeKeybinding('intelligence-shortcut');
        Main.layoutManager._backgroundGroup.disconnectObject(this.card);
        const items = this.items;
        this.items = null;
        items.forEach(item => item.destroy());
        Main.layoutManager.removeChrome(this.card);
        this.card.destroy();
    }
}
