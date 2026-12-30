// A small chat with Ersa Intelligence: a round button at the left end of the
// bar and a card above it. The conversation lasts until it is cleared or the
// session ends, and is not written down.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {cancel, caption, converse, watchEnabled} from './ersa.js';

const WIDTH = 360;
const EDGE = 8;
// The widest a message gets, padding included.
const BUBBLE = 288;
const vertical = Clutter.Orientation.VERTICAL;

function wrapped(styleClass, text) {
    const label = new St.Label({style_class: styleClass, text});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

// Ersa's voice commands: the same TinyASR and Piper as in Ersa Search. Closing
// their input stops them.
function voice(option, input, done, meter) {
    const local = GLib.build_filenamev([GLib.get_home_dir(), '.local/bin/ersa-search']);
    const program = GLib.file_test(local, GLib.FileTest.IS_EXECUTABLE)
        ? local : GLib.find_program_in_path('ersa-search') ?? local;
    const process = Gio.Subprocess.new([program, option], Gio.SubprocessFlags.STDIN_PIPE |
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const pipe = process.get_stdin_pipe();
    if (input) {
        pipe.write_all(new TextEncoder().encode(`${input.replace(/\s+/g, ' ')}\n`), null);
        pipe.flush(null);
    }
    // Not communicate(): that would close the input at once, which means stop.
    const read = stream => new Gio.DataInputStream({base_stream: stream});
    const out = read(process.get_stdout_pipe());
    const err = read(process.get_stderr_pipe());
    let words = '';
    // Drain the live meter while recording. The final line is the transcript.
    const readLine = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (_, result) => {
        const [line] = out.read_line_finish_utf8(result);
        if (line !== null) {
            if (meter && (line.startsWith('level ') || line === 'transcribing'))
                meter(line);
            else
                words = line;
            readLine();
            return;
        }
        process.wait_async(null, (_, result) => {
            process.wait_finish(result);
            const [complaint] = err.read_upto('', 0, null);
            done(process.get_successful() ? words.trim() : null,
                (complaint ?? '').trim().split('\n').pop());
        });
    });
    readLine();
    return () => {
        if (!pipe.is_closed())
            pipe.close(null);
    };
}

export class Chat {
    // design(wish, cancellable, done) makes a desktop widget.
    constructor(path, design) {
        this.design = design;
        this.history = [];
        this.stops = {};
        this.path = path;
        const mark = Gio.icon_new_for_string(`${path}/icons/ersa-assistant.svg`);
        this.button = new St.Button({style_class: 'ersa-chat-button', can_focus: true,
            accessible_name: 'Chat with Ersa', y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({gicon: mark, icon_size: 20})});
        this.button.connect('clicked', () => this.toggle());

        this.card = new St.BoxLayout({style_class: 'ersa-intel ersa-chat', orientation: vertical,
            reactive: true, visible: false, width: WIDTH});
        const top = new St.BoxLayout({style_class: 'ersa-chat-header'});
        const titles = new St.BoxLayout({orientation: vertical, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        titles.add_child(new St.Label({style_class: 'ersa-chat-title', text: 'Ersa'}));
        this.heading = new St.Label({style_class: 'ersa-chat-subtitle'});
        titles.add_child(this.heading);
        top.add_child(titles);
        this.fresh = new St.Button({style_class: 'ersa-chat-round', can_focus: true, accessible_name: 'New chat',
            child: new St.Icon({icon_name: 'edit-clear-all-symbolic', icon_size: 16}),
            y_align: Clutter.ActorAlign.CENTER});
        this.fresh.connect('clicked', () => this.clear());
        top.add_child(this.fresh);
        this.card.add_child(top);

        this.log = new St.BoxLayout({orientation: vertical, style_class: 'ersa-chat-log'});
        // The card is only as tall as what has been said.
        this.scroll = new St.ScrollView({style_class: 'ersa-chat-scroll', child: this.log, visible: false});
        this.card.add_child(this.scroll);
        this.fresh.hide();

        const bar = new St.BoxLayout({style_class: 'ersa-chat-bar'});
        this.entry = new St.Entry({style_class: 'ersa-chat-entry', can_focus: true, x_expand: true,
            hint_text: 'Message Ersa', y_align: Clutter.ActorAlign.CENTER});
        this.entry.clutter_text.connect('activate', () => this.send());
        bar.add_child(this.entry);
        this.meter = new St.BoxLayout({style_class: 'ersa-chat-meter', visible: false, x_expand: true});
        this.status = new St.Label({text: 'Listening…', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.meter.add_child(this.status);
        this.bars = Array.from({length: 15}, () => {
            const bar = new St.Widget({style_class: 'ersa-chat-level', y_align: Clutter.ActorAlign.CENTER});
            this.meter.add_child(bar);
            return bar;
        });
        const cancelVoice = new St.Button({style_class: 'ersa-chat-round', label: '×',
            accessible_name: 'Cancel recording', can_focus: true});
        cancelVoice.connect('clicked', () => this.silence());
        this.meter.add_child(cancelVoice);
        bar.add_child(this.meter);
        this.microphone = new St.Icon({gicon: Gio.icon_new_for_string(`${path}/icons/ersa-microphone.svg`), icon_size: 20});
        this.microphone.set_pivot_point(0.5, 0.5);
        this.mic = new St.Button({style_class: 'ersa-chat-mic', child: this.microphone, can_focus: true,
            accessible_name: 'Talk to Ersa', y_align: Clutter.ActorAlign.CENTER});
        this.mic.connect('clicked', () => this.talk());
        bar.add_child(this.mic);
        this.card.add_child(bar);
        this.card.connect('captured-event', (_, event) => this.filter(event));
        // The card keeps its foot on the bar as the conversation grows.
        this.card.connect('notify::height', () => this.place());
        Main.layoutManager.addTopChrome(this.card);

        // Gone while Ersa Intelligence is off.
        this.watch = watchEnabled(on => {
            this.button.visible = on;
            if (!on)
                this.close();
        });
    }

    toggle() {
        if (this.grab) {
            this.close();
            return;
        }
        this.card.remove_all_transitions();
        caption(this.heading);
        this.card.show();
        this.place();
        // It grows out of its button.
        this.card.set_pivot_point(0.05, 1);
        this.card.set({opacity: 0, scale_x: 0.9, scale_y: 0.9, translation_y: 16});
        this.card.ease({opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0, duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this.grab = Main.pushModal(this.card, {actionMode: Shell.ActionMode.POPUP});
        this.entry.grab_key_focus();
    }

    place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor && this.card.visible)
            this.card.set_position(monitor.x + EDGE, Main.layoutManager.panelBox.y - this.card.height - EDGE);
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

    // A message; pressing an answer copies it.
    say(role, text) {
        const label = wrapped(`ersa-chat-message ${role}`, text);
        const bubble = new St.Button({child: label, can_focus: role === 'assistant',
            x_align: role === 'user' ? Clutter.ActorAlign.END : Clutter.ActorAlign.START});
        bubble.connect('clicked', () =>
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, label.text));
        this.log.add_child(bubble);
        // St measures the height of a capped label at the log's full width and
        // so cuts off its last lines; a long bubble is given its size outright.
        const fit = () => {
            label.set_size(-1, -1);
            if (label.get_preferred_width(-1)[1] >= BUBBLE)
                label.set_size(BUBBLE, label.get_preferred_height(BUBBLE)[1]);
        };
        label.connect('notify::text', fit);
        fit();
        bubble.set({opacity: 0, translation_y: 8});
        bubble.ease({opacity: 255, translation_y: 0, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this.scroll.show();
        this.fresh.show();
        this.follow();
        return label;
    }

    follow() {
        this.following ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.following = 0;
            const adjustment = this.scroll.vadjustment;
            adjustment.value = adjustment.upper;
            return GLib.SOURCE_REMOVE;
        });
    }

    // One press records, another stops; a pause stops it too. A spoken question
    // is answered aloud.
    talk() {
        if (this.stops.speaking) {
            this.hush();
            return;
        }
        if (this.stops.listening) {
            this.stops.listening();
            return;
        }
        if (this.cancellable)
            return;
        this.entry.hide();
        this.meter.show();
        this.status.text = 'Listening…';
        this.mic.accessible_name = 'Finish recording';
        this.mic.grab_key_focus();
        this.mic.add_style_class_name('recording');
        const turn = this.turn = {};
        this.stops.listening = voice('--listen-chat', null, (words, problem) => {
            // Cleared or closed meanwhile.
            if (turn !== this.turn)
                return;
            this.resetVoice();
            if (!words) {
                this.entry.hint_text = problem || 'No speech detected';
                return;
            }
            this.send(true, words);
        }, line => {
            if (turn !== this.turn)
                return;
            const processing = line === 'transcribing';
            if (processing)
                this.status.text = 'Transcribing…';
            const level = processing ? 0 : Math.min(1, Number(line.slice(6)) * 18);
            const phase = GLib.get_monotonic_time() / 100000;
            this.bars.forEach((bar, i) => {
                bar.height = 4 + Math.round(20 * level * Math.abs(Math.sin(phase + i)));
            });
        });
    }

    hush() {
        this.stops.speaking?.();
        this.stops.speaking = null;
        this.mic.remove_style_class_name('speaking');
    }

    send(spoken = false, transcript = null) {
        const text = transcript ?? this.entry.text.trim();
        // One answer at a time.
        if (!text || this.cancellable)
            return;
        if (!spoken)
            this.entry.text = '';
        this.history.push(['user', text]);
        this.say('user', text);
        const answer = this.say('assistant', 'Thinking…');
        const cancellable = this.cancellable = new Gio.Cancellable();
        // Widgets are designed the same way wherever they are asked for.
        const wish = text.match(/^(?:(?:hey|ok|ersa|please|can you|could you|would you|i want you to)[,!]? )*(?:make|create|add)\b(.*?)\bwidget\b(.*?)(?: please)?[.!?]*$/i);
        const widget = wish && `${wish[1].replace(/^\s*(me\s+)?(an?\s+)?(new\s+)?/i, '')} ${
            wish[2].replace(/^\s*(for|of|with|showing|that shows|to)\b/i, '')}`.trim();
        const ask = widget
            ? done => this.design(widget, cancellable, (title, problem) =>
                done(title && `Added “${title}” to your desktop.`, [], problem))
            : done => converse(this.history.slice(-12), cancellable, done);
        ask((reply, sources, problem) => {
            if (cancellable.is_cancelled())
                return;
            this.cancellable = null;
            if (problem) {
                this.history.pop();
                answer.text = problem;
            } else {
                this.history.push(['assistant', reply]);
                answer.text = sources.length
                    ? `${reply}\n\n${sources.map(([title]) => title).join(' · ')}` : reply;
                if (spoken && this.grab) {
                    const turn = this.turn;
                    this.mic.add_style_class_name('speaking');
                    this.stops.speaking = voice('--say', reply, () => {
                        if (turn === this.turn)
                            this.hush();
                    });
                }
            }
            this.follow();
        });
    }

    silence() {
        this.turn = null;
        this.stops.listening?.();
        this.resetVoice();
        this.hush();
    }

    resetVoice() {
        this.stops.listening = null;
        this.meter.hide();
        this.entry.show();
        this.entry.hint_text = 'Message Ersa';
        this.mic.accessible_name = 'Talk to Ersa';
        this.mic.remove_style_class_name('recording');
        if (this.grab)
            this.entry.grab_key_focus();
    }

    clear() {
        this.silence();
        cancel(this.cancellable);
        this.cancellable = null;
        this.history = [];
        this.log.destroy_all_children();
        this.scroll.hide();
        this.fresh.hide();
        this.entry.grab_key_focus();
    }

    close() {
        if (!this.grab)
            return;
        this.silence();
        Main.popModal(this.grab);
        this.grab = null;
        this.card.ease({opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_y: 12, duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => this.card.hide()});
    }

    destroy() {
        this.watch.cancel();
        this.close();
        cancel(this.cancellable);
        if (this.following)
            GLib.Source.remove(this.following);
        Main.layoutManager.removeChrome(this.card);
        this.card.destroy();
        this.button.destroy();
    }
}
