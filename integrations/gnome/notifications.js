// The panel behind the clock: date and quick actions, month grid, agenda and
// notifications, pinned to the bottom right above the bar.
import {conceal, reveal, shown} from './motion.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import {styleCards} from './cards.js';
import {enabled, watchEnabled} from './ersa.js';
import {Summary} from './summary.js';
import {icon} from './icons.js';
import {WeatherSection} from './weather.js';

const WIDTH = 360;
const GAP = 8;
const BAR_WIDTH = 318;
const DAY = 24 * 60 * 60 * 1000;

const center = Clutter.ActorAlign.CENTER;
const vertical = Clutter.Orientation.VERTICAL;

function label(text, styleClass, properties = {}) {
    const actor = new St.Label({text, style_class: styleClass, y_align: center, ...properties});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

function button(name, iconName, action) {
    const actor = new St.Button({style_class: 'ersa-action', accessible_name: name, can_focus: true,
        y_align: center, child: new St.Icon({gicon: icon(iconName), icon_size: 16})});
    actor.connect('clicked', action);
    return actor;
}

// A labelled progress bar: how much of the year or day has passed.
function progress(parent) {
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-progress'});
    const track = new St.Widget({style_class: 'ersa-progress-track', width: BAR_WIDTH, height: 6});
    const fill = new St.Widget({style_class: 'ersa-progress-fill', height: 6});
    track.add_child(fill);
    const captions = new St.BoxLayout();
    const done = label('', 'ersa-caption', {x_expand: true});
    const left = label('', 'ersa-caption');
    captions.add_child(done);
    captions.add_child(left);
    box.add_child(track);
    box.add_child(captions);
    parent.add_child(box);
    const show = (fraction, passed, remaining) => {
        fill.width = Math.round(BAR_WIDTH * fraction);
        done.text = passed;
        left.text = remaining;
    };
    show.actor = box;
    return show;
}

// The next thing on today's calendar, as a tile beside the weather.
export class NextEvent {
    constructor(activated) {
        this.actor = new St.Button({style_class: 'ersa-section ersa-tile', can_focus: true,
            accessible_name: 'Open Calendar', x_expand: true});
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        this.actor.set_child(box);
        this.time = label('', 'ersa-figure', {y_align: Clutter.ActorAlign.START});
        const texts = new St.BoxLayout({orientation: vertical, y_expand: true, y_align: Clutter.ActorAlign.END});
        this.title = label('', 'ersa-tile-title');
        this.due = label('', 'ersa-caption');
        texts.add_child(this.title);
        texts.add_child(this.due);
        box.add_child(this.time);
        box.add_child(texts);
        this.actor.connect('clicked', activated);
    }

    show(events, begin, end, now) {
        const allDay = event => event.date <= begin && event.end >= end;
        const ahead = events.filter(event => event.end > now);
        // A timed event says more than one that lasts all day.
        const event = ahead.find(candidate => !allDay(candidate)) ?? ahead[0];
        this.actor[event ? 'add_style_class_name' : 'remove_style_class_name']('accent');
        if (!event) {
            this.time.text = '–';
            this.title.text = events.length ? 'Done for today' : 'No events';
            this.due.text = 'Nothing coming up';
            return;
        }
        const minutes = Math.ceil((event.date - now) / 60000);
        this.time.text = allDay(event) ? 'All day'
            : GLib.DateTime.new_from_unix_local(event.date.getTime() / 1000).format('%-I:%M');
        this.title.text = event.summary;
        const wait = minutes <= 0 ? 'now'
            : minutes < 60 ? `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
                : `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
        this.due.text = allDay(event) ? 'Today'
            : `${GLib.DateTime.new_from_unix_local(event.date.getTime() / 1000).format('%p')}, ${wait}`;
    }
}

export class NotificationCenter {
    constructor(anchor, flags) {
        this.anchor = anchor;
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(), visible: false,
            reactive: true, width: WIDTH});
        const card = this.card = new St.BoxLayout({style_class: 'ersa-center', orientation: vertical, x_expand: true});
        this.actor.add_child(card);
        this.settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});

        const header = new St.BoxLayout({style_class: 'ersa-header'});
        this.date = label('', 'ersa-date');
        header.add_child(this.date);
        const titles = new St.BoxLayout({orientation: vertical, x_expand: true, y_align: center});
        this.weekday = label('', 'ersa-weekday');
        this.monthName = label('', 'ersa-weekday dim');
        titles.add_child(this.weekday);
        titles.add_child(this.monthName);
        header.add_child(titles);
        // Two by two, which leaves the longest month and weekday room to show.
        const actions = new St.BoxLayout({orientation: vertical, y_align: center});
        const above = new St.BoxLayout({style_class: 'ersa-actions'});
        const below = new St.BoxLayout({style_class: 'ersa-actions'});
        actions.add_child(above);
        actions.add_child(below);
        header.add_child(actions);
        above.add_child(button('New event', 'plus', () => {
            this.close();
            Shell.AppSystem.get_default().lookup_app('org.gnome.Calendar.desktop')?.activate();
        }));
        const dnd = button('Do Not Disturb', 'bell', () => this.settings.set_boolean('show-banners',
            !this.settings.get_boolean('show-banners')));
        const showDnd = () => {
            const quiet = !this.settings.get_boolean('show-banners');
            dnd.child.gicon = icon(quiet ? 'bell-off' : 'bell');
            dnd.checked = quiet;
        };
        this.settings.connectObject('changed::show-banners', showDnd, this.actor);
        showDnd();
        above.add_child(dnd);
        below.add_child(button('Notification settings', 'settings', () => {
            this.close();
            Gio.Subprocess.new(['gnome-control-center', 'notifications'], Gio.SubprocessFlags.NONE);
        }));
        const fold = this.fold = button('Show or hide the month', 'chevron-up', () => {
            this.asked = !this.month.visible;
            this.fit(this.asked);
            this.settle();
        });
        below.add_child(fold);
        card.add_child(header);
        const tiles = this.tiles = new St.BoxLayout({style_class: 'ersa-tiles'});
        tiles.layout_manager.homogeneous = true;
        this.weather = new WeatherSection(flags, () => this.close());
        tiles.add_child(this.weather.actor);
        this.next = new NextEvent(() => {
            this.close();
            Shell.AppSystem.get_default().lookup_app('org.gnome.Calendar.desktop')?.activate();
        });
        tiles.add_child(this.next.actor);
        card.add_child(tiles);

        this.source = new Calendar.DBusEventSource();
        this.agenda = new St.BoxLayout({orientation: vertical, style_class: 'ersa-agenda', x_expand: true});
        const scroll = this.today = new St.ScrollView({style_class: 'ersa-agenda-scroll', child: this.agenda,
            overlay_scrollbars: true});
        card.add_child(scroll);
        this.month = new St.BoxLayout({orientation: vertical, style_class: 'ersa-section ersa-month'});
        this.year = progress(this.month);
        this.day = progress(this.month);
        flags.bind('show-year-progress', this.year.actor, 'visible', Gio.SettingsBindFlags.GET);
        flags.bind('show-day-progress', this.day.actor, 'visible', Gio.SettingsBindFlags.GET);
        this.calendar = new Calendar.Calendar();
        this.calendar.setEventSource(this.source);
        this.calendar.x_align = center;
        this.month.add_child(this.calendar);
        card.add_child(this.month);

        this.source.connectObject('changed', () => this.showAgenda(), this.actor);

        const heading = new St.BoxLayout({style_class: 'ersa-heading'});
        heading.add_child(label('Notifications', 'ersa-title-row', {x_expand: true}));
        card.add_child(heading);
        this.summary = new Summary();
        card.add_child(this.summary.actor);
        const list = this.list = new Calendar.CalendarMessageList();
        list.setCaptureContainer(this.actor);
        card.add_child(list);
        // Clear sits in the heading; the list itself is hidden while it is empty.
        const clear = list._clearButton;
        const controls = clear.get_parent();
        controls.remove_child(clear);
        controls.hide();
        clear.x_expand = false;
        const summarize = new St.Button({style_class: 'message-list-clear-button button', label: 'Summarize',
            can_focus: true});
        summarize.connect('clicked', () => this.summary.run());
        const offer = () => {
            summarize.visible = enabled() && flags.get_boolean('show-summary');
            if (!enabled())
                this.summary.reset();
        };
        flags.connectObject('changed::show-summary', offer, this.actor);
        this.watch = watchEnabled(offer);
        heading.add_child(summarize);
        heading.add_child(clear);
        // A digest of cleared notifications would be stale.
        clear.connect('clicked', () => this.summary.reset());
        const view = list._messageView;
        // The bar has its own player, so the list only holds notifications.
        view._mediaSource.disconnectObject(view);
        for (const player of [...view._playerToMessage.keys()])
            view._removePlayer(player);
        this.unstyle = [styleCards(view), styleCards(Main.messageTray._bannerBin)];
        const none = label('No notifications', 'ersa-none');
        card.add_child(none);
        const showList = () => {
            list.visible = !view.empty;
            none.visible = view.empty;
            summarize.reactive = !view.empty;
            summarize.opacity = view.empty ? 110 : 255;
            if (view.empty)
                this.summary.reset();
        };
        view.connectObject('notify::empty', showList, this.actor);
        showList();

        Main.layoutManager.addTopChrome(this.actor);
        // Stay on the bar while the content grows or shrinks.
        this.actor.connect('notify::height', () => this.settle());
        global.stage.connectObject('captured-event', (_, event) => {
            if (!this.actor.visible)
                return Clutter.EVENT_PROPAGATE;
            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                const target = global.stage.get_event_actor(event);
                if (!this.actor.contains(target) && !this.anchor.contains(target))
                    this.close();
            }
            return Clutter.EVENT_PROPAGATE;
        }, this.actor);
        global.display.connectObject('notify::focus-window', () => this.close(), this.actor);
    }

    showProgress() {
        const now = new Date();
        const year = now.getFullYear();
        const start = new Date(year, 0, 1);
        const end = new Date(year + 1, 0, 1);
        const passed = (now - start) / (end - start);
        const days = Math.ceil((end - now) / DAY) - 1;
        this.year(passed, `${(passed * 100).toFixed(1)}% of ${year}`, `${days} days left`);
        const minutes = now.getHours() * 60 + now.getMinutes();
        const left = 24 * 60 - minutes;
        this.day(minutes / (24 * 60), `${(minutes / 14.4).toFixed(1)}% of today`,
            `${Math.floor(left / 60)}h ${left % 60}m left`);
    }

    showAgenda() {
        this.agenda.destroy_all_children();
        const now = new Date();
        const begin = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        const events = this.source.getEvents(begin, end);
        this.next.show(events, begin, end, now);
        this.agenda.add_child(label('Today', 'ersa-title-row'));
        if (!events.length)
            this.agenda.add_child(label('Nothing planned', 'ersa-none'));
        for (const event of events) {
            const allDay = event.date <= begin && event.end >= end;
            const row = new St.BoxLayout({style_class: 'ersa-event'});
            row.add_child(label(allDay ? 'All day' : GLib.DateTime.new_from_unix_local(
                event.date.getTime() / 1000).format('%-I:%M %p'), 'ersa-time'));
            row.add_child(new St.Widget({style_class: 'ersa-event-bar', width: 3, height: 18, y_align: center}));
            row.add_child(label(event.summary, 'ersa-summary', {x_expand: true}));
            // Finished events fade.
            row.opacity = event.end <= now ? 110 : 255;
            this.agenda.add_child(row);
        }
    }

    toggle() {
        if (shown(this.actor)) {
            this.close();
            return;
        }
        const monitor = Main.layoutManager.primaryMonitor;
        const now = new Date();
        const today = GLib.DateTime.new_now_local();
        this.date.text = today.format('%-d');
        this.weekday.text = today.format('%A');
        this.monthName.text = today.format('%B');
        // Selecting today also loads the events the agenda shows.
        this.calendar.setDate(now);
        this.showProgress();
        this.weather.update();
        this.showAgenda();
        this.bottom = Main.layoutManager.panelBox.y - GAP;
        this.top = monitor.y + GAP;
        this.actor.set_position(monitor.x + monitor.width - WIDTH - GAP, 0);
        // The month opens with the panel only if nothing has to make way for it.
        this.asked = false;
        this.fit(true, false);
        reveal(this.actor);
        // No pop-ups behind the open panel.
        Main.messageTray.bannerBlocked = true;
        this.settle();
    }

    // Shows or hides the month within the room there is. Asked for with the
    // arrow, the weather tiles, then today, make way and the notifications
    // shrink to a scrolling list; otherwise a month that does not fit is left out.
    fit(month, asked = true) {
        const room = this.bottom - this.top;
        const height = () => this.actor.get_preferred_height(WIDTH)[1];
        this.month.visible = month;
        this.tiles.visible = this.today.visible = true;
        this.list.style = this.today.style = null;
        if (month && height() > room) {
            if (asked) {
                this.tiles.visible = false;
                this.today.visible = height() <= room;
            } else {
                this.month.visible = false;
            }
        }
        // Whatever is still too tall scrolls instead: events first.
        for (const part of [this.today, this.list]) {
            const excess = height() - room;
            if (excess > 0 && part.visible) {
                const tall = part.get_preferred_height(WIDTH)[1];
                part.style = `max-height: ${Math.max(96, tall - excess)}px;`;
            }
        }
        this.fold.child.gicon = icon(this.month.visible ? 'chevron-up' : 'chevron-down');
    }

    // Events, the weather and notifications arrive after the panel has opened,
    // so what made way for the month is worked out again when it outgrows.
    settle() {
        if (!this.bottom)
            return;
        if (!this.refit && this.actor.height > this.bottom - this.top) {
            // Not while the panel is being laid out.
            this.refit = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this.fit(this.month.visible, this.asked);
                this.refit = 0;
                this.actor.y = Math.round(Math.max(this.top, this.bottom - this.actor.height));
                return GLib.SOURCE_REMOVE;
            });
        }
        this.actor.y = Math.round(Math.max(this.top, this.bottom - this.actor.height));
    }

    close() {
        if (!shown(this.actor))
            return;
        if (this.refit)
            GLib.source_remove(this.refit);
        this.refit = 0;
        conceal(this.actor);
        this.summary.reset();
        Main.messageTray.bannerBlocked = false;
    }

    destroy() {
        this.watch.cancel();
        this.close();
        this.unstyle.forEach(stop => stop());
        this.weather.destroy();
        global.stage.disconnectObject(this.actor);
        global.display.disconnectObject(this.actor);
        this.settings.disconnectObject(this.actor);
        this.source.disconnectObject(this.actor);
        this.source.destroy?.();
        this.actor.destroy();
    }
}
