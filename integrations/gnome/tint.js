// Colours the bar from what is on screen just above it (wallpaper or window),
// mixed into GNOME's panel grey so that white text stays readable.
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BASE = [54, 54, 58];
const STRENGTH = 0.5;
const MAX_LUMINANCE = 80;
const POINTS = [0.08, 0.3, 0.5, 0.7, 0.92];
const SHARED = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'ersa-tint']);

export class Tint {
    // surfaces() lists the panels that share the bar's colour; open() says
    // whether any of them is on screen.
    constructor(settings, surfaces, open) {
        this.surfaces = surfaces;
        this.open = open;
        this.settings = settings;
        this.screenshot = new Shell.Screenshot();
        this.color = BASE;
        this.alive = true;
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1, () => {
            this.sample();
            return GLib.SOURCE_CONTINUE;
        });
        global.display.connectObject('notify::focus-window', () => this.sample(), this);
        // At logout the panel goes away without the extension being disabled.
        Main.panel.connectObject('destroy', () => (this.alive = false), this);
        this.apply();
    }

    apply() {
        if (!this.alive)
            return;
        const [r, g, b] = this.settings.get_boolean('tint') ? this.color : BASE;
        const style = `background-color: rgba(${r},${g},${b},${this.settings.get_double('background-opacity')});`;
        // GNOME Shell clears the panel's style on session changes, so this is reapplied.
        if (Main.panel.style !== style)
            Main.panel.set_style(style);
        // Panels stay opaque, and keep their own colour when the tint is off.
        const surface = this.settings.get_boolean('tint') ? `background-color: rgb(${r},${g},${b});` : null;
        this.share(this.settings.get_boolean('tint') ? `${r},${g},${b}` : '');
        for (const actor of this.surfaces()) {
            if (actor.style !== surface)
                actor.set_style(surface);
        }
    }

    // The search window is a separate app: it reads the colour from this file.
    share(color) {
        if (color === this.shared)
            return;
        this.shared = color;
        try {
            GLib.file_set_contents(SHARED, color);
        } catch (error) {
            console.debug(`Ersa tint: ${error.message}`);
        }
    }

    pick(x, y) {
        return new Promise((resolve, reject) => {
            this.screenshot.pick_color(x, y, (source, result) => {
                try {
                    const color = source.pick_color_finish(result).at(-1);
                    resolve([color.red, color.green, color.blue]);
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    async sample() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (this.busy || !monitor || monitor.inFullscreen || !this.settings.get_boolean('tint') ||
            // An open panel would be sampled, and the colour would feed on itself.
            this.open()) {
            this.apply();
            return;
        }
        this.busy = true;
        try {
            const y = Main.layoutManager.panelBox.y - 4;
            const total = [0, 0, 0];
            for (const point of POINTS) {
                const color = await this.pick(Math.round(monitor.x + monitor.width * point), y);
                color.forEach((value, i) => (total[i] += value / POINTS.length));
            }
            const mixed = total.map((value, i) => BASE[i] * (1 - STRENGTH) + value * STRENGTH);
            const luminance = 0.2126 * mixed[0] + 0.7152 * mixed[1] + 0.0722 * mixed[2];
            const scale = Math.min(1, MAX_LUMINANCE / luminance);
            this.color = mixed.map(value => Math.round(value * scale));
        } catch (error) {
            console.debug(`Ersa tint: ${error.message}`);
        }
        this.busy = false;
        this.apply();
    }

    destroy() {
        this.alive = false;
        GLib.Source.remove(this.timer);
        global.display.disconnectObject(this);
        Main.panel.disconnectObject(this);
        Main.panel.set_style(null);
        this.surfaces().forEach(actor => actor.set_style(null));
        this.share('');
    }
}
