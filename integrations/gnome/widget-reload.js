import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as chat from './chat.js';
import * as widgets from './widgets.js';
import * as cards from './widget-cards.js';
import * as dialog from './widget-dialog.js';
import * as registry from './widget-registry.js';
import * as gallery from './gallery.js';
import * as faces from './faces.js';
import * as widgetlang from './widgetlang.js';
import * as weather from './weather.js';

// Shell disables the extension while locked, then enables it again in the
// same process. Keep the most recent modules instead of reverting to the
// original static imports on every unlock.
let latest = {chat, widgets, cards, registry, gallery, faces, widgetlang, weather, dialog};
let previousFiles = null;

// GJS caches ES modules by URI. Only the extension's own widget modules are
// eligible for replacement. User-authored JSON remains data, never code.
export class WidgetReload {
    constructor(directory, apply) {
        this.directory = directory;
        this.apply = apply;
        this.modules = latest;
        this.files = new Map([
            ['widgets.js', 'widgets'], ['widget-cards.js', 'cards'], ['widget-registry.js', 'registry'],
            ['widget-dialog.js', 'dialog'], ['chat.js', 'chat'],
            ['gallery.js', 'gallery'], ['faces.js', 'faces'], ['widgetlang.js', 'widgetlang'], ['weather.js', 'weather'],
        ]);
        this.pending = new Set();
        this.monitor = directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        const files = this.fingerprints();
        if (previousFiles) {
            for (const [name, stamp] of files) {
                if (previousFiles.get(name) !== stamp)
                    this.pending.add(name);
            }
        }
        previousFiles = files;
        if (this.pending.size)
            this.schedule();
        this.monitor.connect('changed', (_, file, other) => {
            for (const item of [file, other]) {
                const name = item?.get_basename();
                if (name === 'stylesheet.css' || this.files.has(name))
                    this.pending.add(name);
            }
            if (this.pending.size)
                this.schedule();
        });
    }

    fingerprints() {
        const result = new Map();
        for (const name of this.files.keys()) {
            const info = this.directory.get_child(name).query_info('etag::value', Gio.FileQueryInfoFlags.NONE, null);
            result.set(name, info.get_etag());
        }
        return result;
    }

    schedule() {
        if (this.timer)
            GLib.source_remove(this.timer);
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this.timer = null;
            this.reload().catch(error => console.error('Ersa widget reload:', error));
            return GLib.SOURCE_REMOVE;
        });
    }

    async reload() {
        const revision = GLib.get_monotonic_time();
        this.revision = revision;
        const modules = {...this.modules};
        const changed = [...this.pending];
        const scripts = changed.filter(name => name.endsWith('.js'));
        for (const name of scripts) {
            const uri = this.directory.get_child(name).get_uri();
            modules[this.files.get(name)] = await import(uri + '?revision=' + revision);
        }
        if (!this.monitor || this.revision !== revision || this.timer)
            return;
        if (changed.includes('stylesheet.css')) {
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            const file = this.directory.get_child('stylesheet.css');
            theme.unload_stylesheet(file);
            theme.load_stylesheet(file);
        }
        if (scripts.length)
            this.apply(modules);
        latest = this.modules = modules;
        previousFiles = this.fingerprints();
        this.pending.clear();
    }

    destroy() {
        if (this.timer)
            GLib.source_remove(this.timer);
        for (const name of this.pending)
            previousFiles.delete(name);
        this.monitor.cancel();
        this.monitor = null;
    }
}
