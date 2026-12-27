// A short digest of the waiting notifications from Ersa Intelligence. It runs
// only when asked for, on the local model, so the text stays on this machine.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// The summarizer refuses more than 8 KiB.
const LIMIT = 8000;
const ENTRY = 400;

function digest() {
    const encoder = new TextEncoder();
    let text = '';
    for (const source of Main.messageTray.getSources()) {
        for (const notification of source.notifications) {
            let body = notification.body ?? '';
            if (notification.use_body_markup)
                body = body.replace(/<[^>]*>/g, '');
            const entry = `${source.title ?? 'App'}: ${notification.title ?? ''}. ${body}`
                .replace(/\s+/g, ' ').slice(0, ENTRY);
            if (encoder.encode(`${text}${entry}\n`).length > LIMIT)
                return text;
            text += `${entry}\n`;
        }
    }
    return text;
}

export class Summary {
    constructor() {
        this.actor = new St.BoxLayout({style_class: 'ersa-section ersa-digest',
            orientation: Clutter.Orientation.VERTICAL, visible: false});
        this.actor.add_child(new St.Label({style_class: 'ersa-caption', text: 'Ersa summary · on this device'}));
        this.text = new St.Label({style_class: 'ersa-summary'});
        this.text.clutter_text.line_wrap = true;
        this.text.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this.text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.actor.add_child(this.text);
    }

    run() {
        const input = digest();
        if (!input || this.cancellable)
            return;
        this.actor.show();
        this.text.text = 'Summarizing…';
        const local = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'ersa-search']);
        const program = GLib.find_program_in_path('ersa-search') ?? local;
        const cancellable = this.cancellable = new Gio.Cancellable();
        let process;
        try {
            process = Gio.Subprocess.new([program, '--summarize-stdin'], Gio.SubprocessFlags.STDIN_PIPE |
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch {
            this.cancellable = null;
            this.text.text = 'Ersa is not installed.';
            return;
        }
        this.process = process;
        process.communicate_utf8_async(input, cancellable, (_, result) => {
            try {
                const [, output, error] = process.communicate_utf8_finish(result);
                if (cancellable.is_cancelled())
                    return;
                this.text.text = process.get_successful() ? output.trim()
                    : error.trim().split('\n').pop() || 'Ersa could not summarize these.';
            } catch (e) {
                if (cancellable.is_cancelled())
                    return;
                this.text.text = 'Ersa could not summarize these.';
                logError(e);
            }
            this.cancellable = this.process = null;
        });
    }

    reset() {
        this.cancellable?.cancel();
        this.process?.force_exit();
        this.cancellable = this.process = null;
        this.actor.hide();
    }
}
