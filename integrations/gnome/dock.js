// Application dock inside the bar. The options and window handling follow
// Dash to Dock (https://github.com/micheleg/dash-to-dock, GPL-2.0-or-later).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Favorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';

const center = Clutter.ActorAlign.CENTER;
const GAP = 8;
// The search pop-up is part of the bar, not an application to switch to.
const POPUPS = ['Ersa Search', 'Ersa Spotlight'];

function onlyPopup(app) {
    const windows = app.get_windows();
    return windows.length > 0 && windows.every(window => POPUPS.includes(window.title));
}

export class Dock {
    constructor(settings, openPreferences) {
        this.settings = settings;
        this.openPreferences = openPreferences;
        this.menus = [];
        this.actor = new St.BoxLayout({style_class: 'ersa-apps', x_align: center, y_align: center});
        this.system = Shell.AppSystem.get_default();
        this.favorites = Favorites.getAppFavorites();
        const refresh = () => this.refresh();
        this.system.connectObject('app-state-changed', refresh, 'installed-changed', refresh, this.actor);
        this.favorites.connectObject('changed', refresh, this.actor);
        global.display.connectObject('restacked', refresh, this.actor);
        global.workspace_manager.connectObject('active-workspace-changed', refresh, this.actor);
        this.buttons = new Map();
        // Running apps that are not pinned, in the order they were first seen.
        this.arrived = [];
        this.actor.connect('notify::allocation', () => this.aimLater());
    }

    windows(app) {
        let windows = app.get_windows().filter(window => !window.skip_taskbar);
        if (this.settings.get_boolean('isolate-workspaces')) {
            const workspace = global.workspace_manager.get_active_workspace();
            windows = windows.filter(window => window.located_on_workspace(workspace));
        }
        if (this.settings.get_boolean('isolate-monitors'))
            windows = windows.filter(window => window.get_monitor() === Main.layoutManager.primaryIndex);
        return windows;
    }

    apps() {
        const apps = new Set(this.settings.get_boolean('show-favorites') ? this.favorites.getFavorites() : []);
        if (this.settings.get_boolean('show-running')) {
            const isolated = this.settings.get_boolean('isolate-workspaces') ||
                this.settings.get_boolean('isolate-monitors');
            // GNOME lists them most recently used first, which would move the icons about.
            const running = this.system.get_running();
            this.arrived = this.arrived.filter(app => running.includes(app));
            this.arrived.push(...running.filter(app => !this.arrived.includes(app)).reverse());
            for (const app of this.arrived) {
                if (!onlyPopup(app) && (!isolated || this.windows(app).length))
                    apps.add(app);
            }
        }
        return [...apps];
    }

    indicator(app) {
        const style = this.settings.get_string('running-indicator');
        const box = new St.BoxLayout({style_class: 'ersa-indicator', x_align: center, height: 4});
        const count = app.state === Shell.AppState.STOPPED ? 0 : this.windows(app).length;
        if (!count || style === 'none')
            return box;
        for (let i = 0; i < (style === 'windows' ? Math.min(count, 4) : 1); i++)
            box.add_child(new St.Widget({style_class: 'ersa-dot', width: style === 'dash' ? 12 : 4, height: 4}));
        return box;
    }

    refresh() {
        // Rebuilding would close an open context menu.
        if (this.menus.some(menu => menu.isOpen))
            return;
        this.clear();
        const size = this.settings.get_int('icon-size');
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const limit = Math.max(1, Math.floor((monitor.width - 840) / (size + 14)));
        for (const app of this.apps().slice(0, limit)) {
            const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
            box.add_child(app.create_icon_texture(size));
            box.add_child(this.indicator(app));
            const button = this.button(app.get_name(), box, (_, mouseButton) => this.activate(app, mouseButton));
            this.buttons.set(app, button);
            button.connect('notify::allocation', () => this.aimLater());
            button.connect('scroll-event', (_, event) => this.scroll(app, event));
            button.connect('button-press-event', (_, event) => {
                if (event.get_button() !== Clutter.BUTTON_SECONDARY)
                    return Clutter.EVENT_PROPAGATE;
                this.openMenu(app, button);
                return Clutter.EVENT_STOP;
            });
        }
        if (this.settings.get_boolean('show-trash')) {
            this.button('Trash', new St.Icon({icon_name: 'user-trash', icon_size: size}),
                () => Gio.AppInfo.launch_default_for_uri('trash:///', global.create_app_launch_context(0, -1)));
        }
    }

    aimLater() {
        this.aiming ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this.aiming = 0;
            this.aim();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Tells each window where its icon is, so that it minimizes into the dock.
    // Without this GNOME sends it to the top of the screen.
    aim() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const tracker = Shell.WindowTracker.get_default();
        const height = Main.layoutManager.panelBox.height;
        for (const {meta_window: window} of global.get_window_actors()) {
            // A window with no icon of its own goes to the middle of the dock.
            const target = this.buttons.get(tracker.get_window_app(window)) ?? this.actor;
            const [x] = target.get_transformed_position();
            if (!Number.isFinite(x))
                continue;
            // The bar's resting place, even while it is tucked away.
            window.set_icon_geometry(new Mtk.Rectangle({x: Math.round(x), y: monitor.y + monitor.height - height,
                width: Math.round(target.width), height}));
        }
    }

    button(name, child, action) {
        const button = new St.Button({style_class: 'ersa-app', accessible_name: name, child, can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE, track_hover: true});
        button.connect('clicked', (actor, mouseButton) => {
            this.hideTooltip();
            action(actor, mouseButton);
        });
        button.connect('notify::hover', () => this.tooltip(button, name));
        this.actor.add_child(button);
        return button;
    }

    activate(app, mouseButton) {
        const windows = this.windows(app);
        const state = global.get_pointer()[2];
        if (app.state !== Shell.AppState.STOPPED &&
            (mouseButton === 2 || state & Clutter.ModifierType.CONTROL_MASK)) {
            app.open_new_window(-1);
        } else if (!windows.length) {
            if (app.state === Shell.AppState.STOPPED)
                app.activate();
            else
                app.open_new_window(-1);
        } else {
            const action = this.settings.get_string('click-action');
            const focused = windows.includes(global.display.focus_window);
            if (action === 'cycle' && focused)
                this.cycle(windows, 1);
            else if (action === 'minimize' && focused)
                windows.forEach(window => window.minimize());
            else
                Main.activateWindow(windows[0]);
        }
    }

    cycle(windows, direction) {
        // A stable order, so repeated steps visit every window.
        const ordered = [...windows].sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        const current = ordered.indexOf(global.display.focus_window);
        const next = current < 0 ? windows[0] : ordered[(current + direction + ordered.length) % ordered.length];
        Main.activateWindow(next);
    }

    scroll(app, event) {
        const direction = {[Clutter.ScrollDirection.UP]: -1,
            [Clutter.ScrollDirection.DOWN]: 1}[event.get_scroll_direction()];
        const action = this.settings.get_string('scroll-action');
        if (!direction || action === 'none')
            return Clutter.EVENT_PROPAGATE;
        if (action === 'workspace') {
            const manager = global.workspace_manager;
            const index = Math.max(0, Math.min(manager.n_workspaces - 1,
                manager.get_active_workspace_index() + direction));
            manager.get_workspace_by_index(index).activate(global.get_current_time());
        } else {
            const windows = this.windows(app);
            if (windows.length)
                this.cycle(windows, direction);
        }
        return Clutter.EVENT_STOP;
    }

    openMenu(app, button) {
        this.hideTooltip();
        const menu = new AppMenu(button, St.Side.BOTTOM);
        menu.setApp(app);
        // A window with no desktop entry has nothing to pin.
        if (!app.is_window_backed()) {
            const pinned = this.favorites.isFavorite(app.get_id());
            menu.addAction(pinned ? 'Unpin from Dock' : 'Pin to Dock', () => {
                if (pinned)
                    this.favorites.removeFavorite(app.get_id());
                else
                    this.favorites.addFavorite(app.get_id());
            });
        }
        menu.addAction('Dock Settings', this.openPreferences);
        Main.uiGroup.add_child(menu.actor);
        const manager = new PopupMenu.PopupMenuManager(button);
        manager.addMenu(menu);
        menu.connect('open-state-changed', (_, open) => {
            if (!open)
                this.refresh();
        });
        this.menus.push(menu);
        menu.open();
    }

    tooltip(button, name) {
        this.hideTooltip();
        if (!button.hover || !this.settings.get_boolean('show-tooltips'))
            return;
        this.label = new St.Label({style_class: 'dash-label', text: name});
        Main.uiGroup.add_child(this.label);
        const [x, y] = button.get_transformed_position();
        this.label.set_position(Math.round(x + (button.width - this.label.width) / 2),
            Math.round(y - this.label.height - GAP));
    }

    hideTooltip() {
        this.label?.destroy();
        this.label = null;
    }

    get menuOpen() {
        return this.menus.some(menu => menu.isOpen);
    }

    clear() {
        this.hideTooltip();
        this.menus.splice(0).forEach(menu => menu.destroy());
        this.buttons.clear();
        this.actor.destroy_all_children();
    }

    destroy() {
        this.system.disconnectObject(this.actor);
        this.favorites.disconnectObject(this.actor);
        global.display.disconnectObject(this.actor);
        global.workspace_manager.disconnectObject(this.actor);
        this.clear();
        if (this.aiming)
            GLib.Source.remove(this.aiming);
        this.aiming = 0;
        global.get_window_actors().forEach(actor => actor.meta_window.set_icon_geometry(null));
        this.actor.destroy();
    }
}
