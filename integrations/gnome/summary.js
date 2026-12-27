// A short digest of the waiting notifications from Ersa Intelligence. It runs
// only when asked for, on the local model, so the text stays on this machine.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {cancel, caption, transform} from './ersa.js';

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
        this.heading = new St.Label({style_class: 'ersa-caption', text: 'Ersa summary'});
        this.actor.add_child(this.heading);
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
        caption(this.heading, 'Ersa summary');
        this.text.text = 'Summarizing…';
        const cancellable = this.cancellable = new Gio.Cancellable();
        transform('summarize', input, cancellable, (output, problem) => {
            this.cancellable = null;
            this.text.text = output ?? problem;
        });
    }

    reset() {
        cancel(this.cancellable);
        this.cancellable = null;
        this.actor.hide();
    }
}
