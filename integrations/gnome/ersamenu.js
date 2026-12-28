// The Ersa mark at the start of the bar, with a system menu behind it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {enabled} from './ersa.js';

// Entries for apps that are not installed are left out.
const APPS = [
    ['About This Computer', 'computer-symbolic', 'gnome-about-panel.desktop'],
    ['Settings', 'preferences-system-symbolic', 'org.gnome.Settings.desktop'],
    ['Software', 'org.gnome.Software-symbolic', 'org.gnome.Software.desktop'],
    ['Ersa Intelligence', 'starred-symbolic', 'dev.ersa.Intelligence.desktop'],
];
const SESSION = [
    ['Lock', 'system-lock-screen-symbolic', 'can-lock-screen', 'activateLockScreen'],
    ['Suspend', 'media-playback-pause-symbolic', 'can-suspend', 'activateSuspend'],
    ['Restart…', 'system-reboot-symbolic', 'can-restart', 'activateRestart'],
    ['Power Off…', 'system-shutdown-symbolic', 'can-power-off', 'activatePowerOff'],
    ['Log Out…', 'system-log-out-symbolic', 'can-logout', 'activateLogout'],
];

export class ErsaMenu {
    constructor(path, preferences) {
        const icon = new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${path}/icons/ersa-mark.svg`)}),
            icon_size: 22});
        this.actor = new St.Button({style_class: 'ersa-start-button', child: icon, can_focus: true,
            accessible_name: 'Ersa menu', y_align: Clutter.ActorAlign.CENTER});

        this.menu = new PopupMenu.PopupMenu(this.actor, 0, St.Side.BOTTOM);
        this.menu.actor.add_style_class_name('ersa-menu');
        // Line the menu's left edge up with the button, not with its middle.
        this.menu.setSourceAlignment(0);
        Main.uiGroup.add_child(this.menu.actor);
        this.menu.actor.hide();
        this.manager = new PopupMenu.PopupMenuManager(this.actor);
        this.manager.addMenu(this.menu);
        this.actor.connect('clicked', () => this.menu.toggle());

        const apps = Shell.AppSystem.get_default();
        const actions = SystemActions.getDefault();
        this.menu.connect('open-state-changed', (_, open) => {
            if (!open)
                return;
            // Rebuilt each time: apps come and go, and lockdown can change.
            this.menu.removeAll();
            for (const [title, symbol, id] of APPS) {
                const app = apps.lookup_app(id);
                if (app && (enabled() || id !== 'dev.ersa.Intelligence.desktop'))
                    this.menu.addAction(title, () => app.activate(), symbol);
            }
            this.menu.addAction('Bar Settings', preferences, 'preferences-other-symbolic');
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            actions.forceUpdate();
            for (const [title, symbol, allowed, activate] of SESSION) {
                if (actions[allowed.replace(/-(.)/g, (_match, c) => c.toUpperCase())])
                    this.menu.addAction(title, () => actions[activate](), symbol);
            }
        });
        // An empty menu refuses to open.
        this.menu.addAction('Settings', () => {});
    }

    destroy() {
        this.menu.destroy();
        this.actor.destroy();
    }
}
