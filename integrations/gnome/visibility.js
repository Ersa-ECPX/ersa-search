import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Keeps the bar fixed, or slides it away (auto-hide and "intellihide").
export class Visibility {
    constructor(settings, busy) {
        this.settings = settings;
        this.busy = busy;
        this.box = Main.layoutManager.panelBox;
        this.tracked = Main.layoutManager._trackedActors.find(data => data.actor === this.box);
        this.struts = this.tracked?.affectsStruts;
        this.hidden = false;
        this.update();
    }

    update() {
        const fixed = this.settings.get_string('visibility-mode') === 'always';
        this.setStruts(fixed && this.struts);
        if (this.timer)
            GLib.Source.remove(this.timer);
        this.timer = 0;
        if (fixed) {
            this.setHidden(false);
        } else {
            this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                this.check();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    setStruts(value) {
        if (!this.tracked || this.tracked.affectsStruts === value)
            return;
        this.tracked.affectsStruts = value;
        Main.layoutManager._queueUpdateRegions();
    }

    check() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const [x, y] = global.get_pointer();
        const bottom = monitor.y + monitor.height;
        const top = bottom - this.box.height;
        const inside = x >= monitor.x && x < monitor.x + monitor.width;
        const pointer = inside && y >= (this.hidden ? bottom - 2 : top) && !monitor.inFullscreen;
        let hide = !pointer && !Main.overview.visible && !this.busy();
        if (hide && this.settings.get_string('visibility-mode') === 'intellihide') {
            const window = global.display.focus_window;
            const frame = window?.get_frame_rect();
            hide = !!window && window.get_window_type() !== Meta.WindowType.DESKTOP &&
                window.get_monitor() === monitor.index && frame.y + frame.height > top;
        }
        this.setHidden(hide);
    }

    setHidden(hidden) {
        if (this.hidden === hidden)
            return;
        this.hidden = hidden;
        this.box.ease({translation_y: hidden ? this.box.height : 0, duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    destroy() {
        if (this.timer)
            GLib.Source.remove(this.timer);
        this.setStruts(this.struts);
        this.box.remove_all_transitions();
        this.box.translation_y = 0;
    }
}
