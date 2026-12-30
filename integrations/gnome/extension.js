import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';
import {MediaWidget, transport} from './media.js';
import {WidgetReload} from './widget-reload.js';
import {widgetSources} from './widget-sources.js';
import {WidgetTimers} from './widget-timers.js';
import {WidgetProviders} from './widget-providers.js';
import {Intelligence} from './intelligence.js';
import {Dock} from './dock.js';
import {Visibility} from './visibility.js';
import {icon} from './icons.js';
import {NotificationCenter} from './notifications.js';
import {ControlCenter} from './control.js';
import {Workspaces} from './workspaces.js';
import {Phone} from './phone.js';
import {ErsaMenu} from './ersamenu.js';
import {Tint} from './tint.js';
import {Wave} from './wave.js';

const center = Clutter.ActorAlign.CENTER;
const GAP = 8;
// The clear border the search window keeps for its shadows.
const SHADOW = 24;

export default class ErsaDock extends Extension {
    button(parent, name, label, action) {
        const button = new St.Button({style_class: 'ersa-button', accessible_name: label,
            can_focus: true, child: new St.Icon({gicon: icon(name), icon_size: 20}), y_align: center});
        button.connect('clicked', action);
        parent.add_child(button);
        return button;
    }

    enable() {
        this.windows = new Set();
        const panel = Main.panel;
        this.panelBox = Main.layoutManager.panelBox;
        this.settings = this.getSettings();
        this.hidden = [...panel._leftBox.get_children(), ...panel._centerBox.get_children()]
            .filter(actor => actor.visible);
        this.hidden.forEach(actor => actor.hide());
        this.bar = new St.BoxLayout({style_class: 'ersa-left', y_align: center});
        this.dock = new Dock(this.settings, () => this.openPreferences());
        panel._centerBox.add_child(this.dock.actor);
        this.right = new St.BoxLayout({style_class: 'ersa-right', y_align: center});
        // Media and search sit before the system indicators, chevron and clock after.
        const quickSettings = panel.statusArea.quickSettings;
        panel._rightBox.insert_child_below(this.bar, quickSettings.container);
        panel._rightBox.add_child(this.right);
        this.indicators = quickSettings._indicators;
        this.indicatorsAlign = this.indicators.y_align;
        this.indicators.y_align = center;
        this.indicators.add_style_class_name('ersa-status');
        quickSettings.add_style_class_name('ersa-quick-settings');
        // GNOME adds its indicators after login, so Bluetooth may not exist yet.
        const narrow = () => {
            this.narrow = quickSettings._bluetooth?._indicator;
            this.narrow?.add_style_class_name('ersa-narrow');
        };
        this.indicators.connectObject('child-added', narrow, this);
        narrow();
        this.media = new St.Widget({style_class: 'ersa-media', layout_manager: new Clutter.BinLayout(), y_align: center});
        this.wave = new Wave(() => this.tint?.color);
        this.media.add_child(this.wave.actor);
        const row = new St.BoxLayout({style_class: 'ersa-media-row', x_expand: true});
        this.media.add_child(row);
        // The left end of the bar: the chat, the Ersa menu, the phone, then the player.
        this.phone = new Phone();
        this.start = new St.BoxLayout({style_class: 'ersa-start', y_align: center});
        this.ersa = new ErsaMenu(this.path, () => this.openPreferences());
        this.widgetReload = new WidgetReload(Gio.File.new_for_path(this.path), modules => this.reloadWidgets(modules));
        this.chat = new this.widgetReload.modules.chat.Chat(this.path, (...args) => this.intelligence.design(...args));
        this.start.add_child(this.chat.button);
        this.start.add_child(this.ersa.actor);
        this.settings.bind('show-ersa-menu', this.ersa.actor, 'visible', Gio.SettingsBindFlags.DEFAULT);
        this.start.add_child(this.phone.actor);
        this.start.add_child(this.media);
        panel._leftBox.add_child(this.start);
        const info = new St.BoxLayout({style_class: 'ersa-info'});
        info.add_child(new St.Icon({gicon: icon('music-note'), icon_size: 20, y_align: center}));
        this.track = new St.Label({y_align: center});
        info.add_child(this.track);
        const open = new St.Button({child: info, x_expand: true, x_align: Clutter.ActorAlign.START, can_focus: true, accessible_name: 'Media', y_align: center});
        open.connect('clicked', () => this.widget.toggle());
        row.add_child(open);
        this.widget = new MediaWidget(this.media);
        transport(row, 'skip-back', 'Previous', 'side', () => this.player.previous());
        this.play = transport(row, 'play', 'Play or pause', 'main',
            () => this.player.playPause());
        transport(row, 'skip-forward', 'Next', 'side', () => this.player.next());
        this.search = this.button(this.bar, 'search', 'Ersa Search', () => {
            // A second press closes the launcher again.
            if (this.closeLauncher())
                return;
            const app = this.system.lookup_app('dev.ersa.search.desktop');
            if (app)
                app.activate();
            else
                Gio.Subprocess.new([GLib.build_filenamev([GLib.get_home_dir(), '.local/bin/ersa-search'])], Gio.SubprocessFlags.NONE);
        });
        const arrow = this.button(this.right, 'chevron-up', 'Control center', () => this.control.toggle());
        this.control = new ControlCenter(arrow);
        this.disableOverview();
        // GNOME's calendar menu would open at the top left; open the notification center instead.
        this.injections.overrideMethod(Object.getPrototypeOf(panel), 'toggleCalendar',
            () => () => this.center.toggle());
        this.clock = new St.BoxLayout({style_class: 'ersa-clock', orientation: Clutter.Orientation.VERTICAL});
        const time = new St.Label({x_align: center});
        const day = new St.Label({style_class: 'ersa-day', x_align: center});
        this.clock.add_child(time);
        this.clock.add_child(day);
        const date = new St.Button({child: this.clock, can_focus: true, y_align: center});
        this.center = new NotificationCenter(date, this.settings);
        date.accessible_name = 'Notifications';
        date.connect('clicked', () => this.center.toggle());
        this.right.add_child(date);
        this.workspaces = new Workspaces(this.settings);
        this.right.add_child(this.workspaces.actor);
        const tick = () => {
            const now = GLib.DateTime.new_now_local();
            time.text = now.format('%I:%M %p');
            day.text = now.format('%a %b %-d');
            return GLib.SOURCE_CONTINUE;
        };
        tick();
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, tick);
        this.system = Shell.AppSystem.get_default();
        this.mpris = new Mpris.MprisSource();
        this.mpris.connectObject('player-added', () => this.updateMedia(), 'player-removed', () => this.updateMedia(), this.bar);
        this.started = new WeakMap();
        this.order = 0;
        this.updateMedia();
        this.panelBox.connectObject('notify::y', () => this.positionPanel(), this.bar);
        Main.layoutManager.connectObject('monitors-changed', () => this.layout(), this.bar);
        this.search.connect('notify::allocation', () => this.place());
        const menu = Main.panel.statusArea.quickSettings.menu;
        const popups = () => Main.osdWindowManager._osdWindows ?? [];
        this.tint = new Tint(this.settings,
            () => [this.widget.card, this.center.card, menu.box, this.ersa.menu.box, ...popups().map(popup => popup._hbox),
                // The lists the tiles open take the panel's colour too.
                ...menu._grid.get_children().map(item => item.menu?.box).filter(box => box),
                ...(this.intelligence ? [this.intelligence.card] : []), ...(this.gallery ? [this.gallery.card] : []), this.chat.card, ...Main.messageTray._bannerBin.get_children()],
            () => this.widget.actor.visible || this.center.actor.visible || menu.isOpen || this.ersa.menu.isOpen ||
                popups().some(popup => popup.visible) || this.intelligence?.card.visible || this.gallery?.card.visible || this.chat.card.visible ||
                [...this.windows].some(window => this.isLauncher(window)) || Main.messageTray._bannerBin.get_n_children() > 0);
        const {widgets, gallery} = this.widgetReload.modules;
        this.registry = new this.widgetReload.modules.registry.WidgetRegistry();
        this.providers = new WidgetProviders(this.settings, this.registry);
        this.sources = widgetSources(this.phone);
        this.sources.timers = new WidgetTimers(this.settings);
        this.sources.players.publish(this.mpris.players);
        this.sources.music.publish(this.player ?? null);
        this.desktop = new widgets.DesktopWidgets(this.settings, this.sources, this.registry, this.widgetReload.modules);
        this.intelligence = new Intelligence(this.settings, spec => this.desktop.create(spec));
        this.gallery = new gallery.WidgetGallery(this.settings, this.desktop, this.intelligence);
        this.tint.apply();
        // A banner is new each time, so it is coloured as it arrives.
        Main.messageTray._bannerBin.connectObject('child-added', () => this.tint.apply(), this.bar);
        this.layout();
        this.visibility = new Visibility(this.settings,
            () => this.dock.menuOpen || this.widget.actor.visible || this.center.actor.visible || this.chat.card.visible ||
                !!Main.panel.menuManager.activeMenu);
        this.settings.connectObject('changed', (_, key) => {
            this.layout();
            if (key === 'visibility-mode')
                this.visibility.update();
        }, this.bar);
        global.display.connectObject('window-created', (_, window) => this.watch(window), this.bar);
        global.display.connectObject('window-demands-attention', (_, window) => this.summon(window),
            'window-marked-urgent', (_, window) => this.summon(window), this.bar);
        for (const actor of global.get_window_actors())
            this.watch(actor.meta_window);

        // Notification banners pop up at the bottom right.
        const {messageTray} = Main;
        this.bannerAlignment = messageTray.bannerAlignment;
        this.bannerVerticalAlignment = messageTray._bannerBin.y_align;
        const pinBanners = () => {
            messageTray.bannerAlignment = Clutter.ActorAlign.END;
            messageTray._bannerBin.y_align = Clutter.ActorAlign.END;
        };
        pinBanners();
        Main.sessionMode.connectObject('updated', pinBanners, this.bar);

        // The launcher closes on an outside click, when another window takes focus and in the overview.
        global.stage.connectObject('captured-event', (_, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                const target = global.stage.get_event_actor(event);
                // The search button handles its own press.
                if (!this.search.contains(target) && !this.inLauncherPopup(target))
                    this.closeLauncher(target);
            }
            return Clutter.EVENT_PROPAGATE;
        }, this.bar);
        global.display.connectObject('notify::focus-window', () => {
            const window = global.display.focus_window;
            if (window && !this.isLauncher(window))
                this.closeLauncher();
        }, this.bar);
    }

    // No overview: not from the Super key, the hot corner, shortcuts, gestures or at login.
    disableOverview() {
        const {overview, sessionMode} = Main;
        overview.hide();
        this.hadOverview = sessionMode.hasOverview;
        sessionMode.hasOverview = false;
        this.injections = new InjectionManager();
        for (const method of ['show', 'showApps', 'toggle'])
            this.injections.overrideMethod(Object.getPrototypeOf(overview), method, () => () => {});
        this.swipe = overview._swipeTracker;
        this.swipeEnabled = this.swipe?.enabled;
        if (this.swipe)
            this.swipe.enabled = false;
    }

    // Search was asked for, so it comes to the front. GNOME would otherwise only
    // say that it "is ready" when the request carried no activation token.
    summon(window) {
        if (this.isLauncher(window))
            Main.activateWindow(window);
    }

    isLauncher(window) {
        return window.get_gtk_application_id() === 'dev.ersa.search' || window.get_wm_class() === 'dev.ersa.search';
    }

    // Whether the actor is in one of the launcher's own menus, which are separate windows.
    inLauncherPopup(actor) {
        let window = global.get_window_actors().find(candidate => candidate.contains(actor))?.meta_window;
        while (window?.get_transient_for()) {
            window = window.get_transient_for();
            if (this.isLauncher(window))
                return true;
        }
        return false;
    }

    // Closing only hides the launcher: the app keeps running.
    closeLauncher(clicked = null) {
        let closed = false;
        for (const window of this.windows) {
            const actor = window.get_compositor_private();
            if (this.isLauncher(window) && actor && !(clicked && actor.contains(clicked))) {
                window.delete(global.get_current_time());
                closed = true;
            }
        }
        return closed;
    }

    positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor)
            this.panelBox.y = monitor.y + monitor.height - this.height;
    }

    get height() {
        return Math.max(48, this.settings.get_int('icon-size') + 12);
    }

    applyStyle() {
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        Main.panel.set_height(this.height * scaleFactor);
        // Blur my Shell overrides the colour with its own transparent, blurred panel.
        this.tint.apply();
    }

    layout() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this.applyStyle();
        this.positionPanel();
        this.dock.refresh();
        this.place();
    }

    // Every player is watched, so that whichever starts playing takes the pill.
    updateMedia() {
        for (const player of this.mpris.players) {
            player.disconnectObject(this.bar);
            player.connectObject('changed', () => this.pickMedia(), this.bar);
        }
        this.pickMedia();
    }

    // The player that started last among those playing; when all are quiet,
    // the one already shown stays.
    pickMedia() {
        const {players} = this.mpris;
        for (const player of players) {
            if (player.status !== 'Playing')
                this.started.delete(player);
            else if (!this.started.has(player))
                this.started.set(player, ++this.order);
        }
        const [latest] = players.filter(player => this.started.has(player))
            .sort((a, b) => this.started.get(b) - this.started.get(a));
        this.player = latest ?? (players.includes(this.player) ? this.player : players[0]);
        this.media.visible = !!this.player;
        this.remember(this.player?._busName ?? '');
        this.widget.update(this.player);
        this.sources?.players.publish(players);
        this.sources?.music.publish(this.player ?? null);
        this.wave.update(this.player);
        if (!this.player)
            return;
        this.track.text = [this.player.trackTitle, this.player.trackArtists.join(', ')].filter(Boolean).join(' - ');
        this.play.child.gicon = icon(this.player.status === 'Playing' ? 'pause' : 'play');
    }

    // The lock screen shows the same player as the bar.
    remember(name) {
        if (name === this.remembered)
            return;
        this.remembered = name;
        try {
            GLib.file_set_contents(GLib.build_filenamev([GLib.get_user_runtime_dir(), 'ersa-player']), name);
        } catch (error) {
            console.debug(`Ersa media: ${error.message}`);
        }
    }

    watch(window) {
        if (this.windows.has(window))
            return;
        this.windows.add(window);
        window.connectObject('shown', () => this.place(), 'size-changed', () => this.place(),
            'position-changed', () => this.place(), 'notify::wm-class', () => this.place(),
            'notify::title', () => this.place(),
            'unmanaged', () => this.windows.delete(window), this.bar);
        this.place();
    }

    place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const [anchor] = this.search.get_transformed_position();
        for (const window of this.windows) {
            if (!this.isLauncher(window))
                continue;
            const frame = window.get_frame_rect();
            // Spotlight floats in the middle. The launcher's right edge lines up
            // with the search button's.
            const spotlight = window.title === 'Ersa Spotlight';
            const x = spotlight ? monitor.x + Math.round((monitor.width - frame.width) / 2)
                : Math.max(monitor.x, Math.min(monitor.x + monitor.width - frame.width,
                    Math.round(anchor + this.search.width - frame.width + SHADOW)));
            // The pill's centre sits 38.6% down the screen, as in macOS. The launcher
            // rests on the bar: the room it leaves below its pill is the gap.
            const y = spotlight ? monitor.y + Math.round(monitor.height * 0.386) - 24 - SHADOW
                : this.panelBox.y - frame.height;
            if (frame.x !== x || frame.y !== y)
                window.move_frame(false, x, y);
        }
    }

    reloadWidgets(modules) {
        const previous = this.desktop.modules;
        if (modules.chat !== previous.chat) {
            const old = this.chat;
            const index = this.start.get_children().indexOf(old.button);
            const open = Boolean(old.grab);
            this.chat = new modules.chat.Chat(this.path, (...args) => this.intelligence.design(...args));
            this.chat.history = old.history;
            this.chat.entry.text = old.entry.text;
            for (const [role, text] of old.history)
                this.chat.say(role, text);
            old.destroy();
            this.start.insert_child_at_index(this.chat.button, index);
            if (open)
                this.chat.toggle();
        }
        if (modules.widgets !== previous.widgets || modules.widgetlang !== previous.widgetlang ||
            modules.cards !== previous.cards || modules.faces !== previous.faces || modules.weather !== previous.weather) {
            const desktop = new modules.widgets.DesktopWidgets(this.settings, this.sources, this.registry, modules);
            this.desktop.destroy();
            this.desktop = desktop;
        }
        this.desktop.modules = modules;
        if (modules.registry !== previous.registry)
            this.registry.replaceBuiltIns(modules.registry.BUILT_INS);
        if (modules.gallery !== previous.gallery) {
            const open = this.gallery.card.visible;
            this.gallery.destroy();
            this.gallery = new modules.gallery.WidgetGallery(this.settings, this.desktop, this.intelligence);
            if (open)
                this.gallery.open();
        } else {
            this.gallery.setDesktop(this.desktop);
        }
        this.tint.apply();
    }

    disable() {
        this.widgetReload.destroy();
        this.widgetReload = null;
        GLib.Source.remove(this.timer);
        this.player?.disconnectObject(this.bar);
        this.mpris.disconnectObject(this.bar);

        global.display.disconnectObject(this.bar);
        Main.layoutManager.disconnectObject(this.bar);
        this.settings.disconnectObject(this.bar);
        this.visibility.destroy();
        this.dock.destroy();
        this.panelBox.disconnectObject(this.bar);
        for (const window of this.windows)
            window.disconnectObject(this.bar);
        this.control.destroy();
        this.workspaces.destroy();
        this.tint.destroy();
        this.chat.destroy();
        this.chat = null;
        this.gallery.destroy();
        this.intelligence.destroy();
        this.desktop.destroy();
        this.gallery = null;
        this.intelligence = null;
        this.desktop = null;
        this.providers.destroy();
        this.providers = null;
        this.sources.timers.destroy();
        this.sources = null;
        this.registry = null;
        this.widget.destroy();
        this.center.destroy();
        global.stage.disconnectObject(this.bar);
        this.injections.clear();
        Main.sessionMode.hasOverview = this.hadOverview;
        if (this.swipe)
            this.swipe.enabled = this.swipeEnabled;
        this.injections = this.swipe = null;
        Main.sessionMode.disconnectObject(this.bar);
        Main.messageTray.bannerAlignment = this.bannerAlignment;
        Main.messageTray._bannerBin.y_align = this.bannerVerticalAlignment;
        this.indicators.disconnectObject(this);
        this.indicators.remove_style_class_name('ersa-status');
        this.narrow?.remove_style_class_name('ersa-narrow');
        this.indicators.y_align = this.indicatorsAlign;
        Main.panel.statusArea.quickSettings.remove_style_class_name('ersa-quick-settings');
        this.right.destroy();
        this.ersa.destroy();
        this.wave.destroy();
        this.phone.destroy();
        this.start.destroy();
        this.bar.destroy();
        // The lock screen has its own top bar; showing these there would add to it.
        if (!Main.sessionMode.isLocked)
            this.hidden.forEach(actor => actor.show());
        this.hidden = null;
        Main.panel.set_height(-1);
        this.panelBox.y = Main.layoutManager.primaryMonitor?.y ?? 0;
        this.panelBox = null;
        this.windows.clear();
        this.bar = this.player = this.mpris = this.search = this.dock = this.media = this.track = this.clock = this.play = null;
        this.started = this.wave = this.ersa = this.phone = this.start = this.workspaces = this.tint = this.widget = this.control = this.center = this.right = this.indicators = this.system = this.settings = this.visibility = null;
    }
}
