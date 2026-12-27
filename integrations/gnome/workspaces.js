// Workspace dots in the far corner of the bar. There are always at least two
// workspaces and at most four: a fresh one appears when the last is used.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const MIN = 2;
const MAX = 4;
// One step for each turn of a wheel or swipe of a touchpad.
const SCROLL_PAUSE = 180;

const STEPS = new Map([
    [Clutter.ScrollDirection.UP, -1],
    [Clutter.ScrollDirection.LEFT, -1],
    [Clutter.ScrollDirection.DOWN, 1],
    [Clutter.ScrollDirection.RIGHT, 1],
]);

export class Workspaces {
    constructor(settings) {
        this.settings = settings;
        this.manager = global.workspace_manager;
        this.actor = new St.BoxLayout({style_class: 'ersa-workspaces', orientation: Clutter.Orientation.VERTICAL,
            reactive: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Workspaces'});
        this.scrolled = 0;
        this.actor.connect('scroll-event', (_, event) => this.scroll(event));
        // A click on the pill around the dots; the dots take their own clicks.
        this.actor.connect('button-release-event', (_, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY)
                this.toggleDesktop();
            return Clutter.EVENT_STOP;
        });
        this.minimized = [];

        // GNOME's own dynamic workspaces would remove the spare one. The flag
        // survives a logout, so the setting is put back when the extension goes.
        this.mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        if (this.mutter.get_boolean('dynamic-workspaces')) {
            settings.set_boolean('restore-dynamic-workspaces', true);
            this.mutter.set_boolean('dynamic-workspaces', false);
        }

        const later = () => this.later();
        this.manager.connectObject('active-workspace-changed', later, 'notify::n-workspaces', later, this.actor);
        global.display.connectObject('restacked', later, this.actor);
        this.later();
    }

    // Workspaces cannot be changed from inside the signal that reports a change.
    later() {
        this.pending ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this.pending = 0;
            this.settle();
            this.draw();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The last workspace with a window on it, or -1.
    occupied() {
        for (let i = this.manager.n_workspaces - 1; i >= 0; i--) {
            const windows = this.manager.get_workspace_by_index(i).list_windows();
            if (windows.some(window => !window.skip_taskbar && !window.on_all_workspaces))
                return i;
        }
        return -1;
    }

    settle() {
        const occupied = this.occupied();
        // Never remove the one being looked at, or those in use beyond the limit.
        const kept = Math.max(occupied, this.manager.get_active_workspace_index()) + 1;
        const wanted = Math.max(kept, Math.min(MAX, Math.max(MIN, occupied + 2)));
        const time = global.get_current_time();
        while (this.manager.n_workspaces < wanted)
            this.manager.append_new_workspace(false, time);
        while (this.manager.n_workspaces > wanted)
            this.manager.remove_workspace(this.manager.get_workspace_by_index(this.manager.n_workspaces - 1), time);
    }

    draw() {
        const active = this.manager.get_active_workspace_index();
        this.actor.destroy_all_children();
        for (let i = 0; i < this.manager.n_workspaces; i++) {
            const dot = new St.Widget({style_class: i === active ? 'ersa-workspace active' : 'ersa-workspace',
                width: 6, height: 6});
            const button = new St.Button({style_class: 'ersa-workspace-button', child: dot, can_focus: true,
                accessible_name: `Workspace ${i + 1}`});
            button.connect('clicked', () => {
                if (i === this.manager.get_active_workspace_index())
                    this.toggleDesktop();
                else
                    this.go(i);
            });
            this.actor.add_child(button);
        }
    }

    go(index) {
        this.manager.get_workspace_by_index(index)?.activate(global.get_current_time());
    }

    // Minimizes what is on this workspace, or brings back what was minimized here.
    toggleDesktop() {
        const workspace = this.manager.get_active_workspace();
        const windows = global.display.sort_windows_by_stacking(workspace.list_windows())
            .filter(window => !window.skip_taskbar);
        const shown = windows.filter(window => !window.minimized && window.can_minimize());
        if (shown.length) {
            this.minimized = this.minimized.filter(window => !windows.includes(window)).concat(shown);
            shown.forEach(window => window.minimize());
            return;
        }
        // Bottom first, so the window that was on top ends up there again.
        const restored = this.minimized.filter(window => windows.includes(window));
        restored.forEach(window => window.unminimize());
        restored.at(-1)?.activate(global.get_current_time());
        this.minimized = this.minimized.filter(window => !restored.includes(window));
    }

    scroll(event) {
        const step = STEPS.get(event.get_scroll_direction());
        const now = event.get_time();
        if (step && now - this.scrolled > SCROLL_PAUSE) {
            this.scrolled = now;
            this.go(this.manager.get_active_workspace_index() + step);
        }
        return Clutter.EVENT_STOP;
    }

    destroy() {
        if (this.pending)
            GLib.Source.remove(this.pending);
        this.manager.disconnectObject(this.actor);
        global.display.disconnectObject(this.actor);
        if (this.settings.get_boolean('restore-dynamic-workspaces')) {
            this.mutter.set_boolean('dynamic-workspaces', true);
            this.settings.set_boolean('restore-dynamic-workspaces', false);
        }
        this.actor.destroy();
    }
}
