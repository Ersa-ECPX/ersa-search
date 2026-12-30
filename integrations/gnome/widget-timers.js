import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WidgetSource} from './widget-registry.js';

// A timer belongs to the instance, not its actor. Persist only transitions,
// using an absolute deadline so sleep and a Shell restart count as elapsed time.
export class WidgetTimers {
    constructor(settings) {
        this.settings = settings;
        this.changed = new WidgetSource();
        this.records = {};
        try {
            this.records = JSON.parse(settings.get_string('widget-timers')) ?? {};
        } catch {
            this.records = {};
        }
        this.tick();
    }

    state(id, minutes = 25) {
        const record = this.records[id];
        const remaining = record?.deadline
            ? Math.max(0, Math.ceil((record.deadline - Date.now()) / 1000))
            : record?.remaining ?? minutes * 60;
        return {remaining, running: !!record?.deadline, rest: !!record?.rest};
    }

    toggle(id, minutes) {
        const {remaining, running, rest} = this.state(id, minutes);
        this.records[id] = running ? {remaining, rest} : {deadline: Date.now() + remaining * 1000, rest, minutes};
        this.save();
    }

    reset(id) {
        delete this.records[id];
        this.save();
    }

    save() {
        this.settings.set_string('widget-timers', JSON.stringify(this.records));
        this.tick();
    }

    tick() {
        let running = false;
        let finished = false;
        for (const [id, record] of Object.entries(this.records)) {
            if (!record?.deadline)
                continue;
            if (record.deadline <= Date.now()) {
                const rest = !record.rest;
                this.records[id] = {rest, remaining: rest ? 300 : record.minutes * 60};
                Main.notify('Pomodoro', rest ? 'Focus complete. Take a five-minute break.' : 'Break complete.');
                finished = true;
            } else {
                running = true;
            }
        }
        if (finished)
            this.settings.set_string('widget-timers', JSON.stringify(this.records));
        if (running && !this.timer) {
            this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this.tick();
                return this.timer ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
            });
        } else if (!running && this.timer) {
            GLib.source_remove(this.timer);
            this.timer = null;
        }
        this.changed.publish(null);
    }

    destroy() {
        if (this.timer)
            GLib.source_remove(this.timer);
    }
}
