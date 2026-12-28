// Widgets on the desktop, behind every window. Drag one to move it; it stays
// where it was left, on a 16px grid. A click opens the app behind it and a
// right click removes it. They are drawn after the Ersa sites: mineral
// charcoal, hairlines, a small capital heading and one amber signal.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import UPowerGlib from 'gi://UPowerGlib';
import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {NextEvent} from './notifications.js';
import {expand, fraction, fromKind, parse} from './widgetlang.js';
import {WeatherSection} from './weather.js';

const SIZE = 168;
const GAP = 16;
const STEP = SIZE + GAP;

const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;

function label(styleClass, properties = {}) {
    const actor = new St.Label({style_class: styleClass, ...properties});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

// Widgets written by hand live here, one JSON file each.
const WRITTEN = GLib.build_filenamev([GLib.get_user_config_dir(), 'ersa-search', 'widgets']);

function open(id) {
    Shell.AppSystem.get_default().lookup_app(id)?.activate();
}

// The month's name and its days, today picked out. The gallery shows the same.
export function fillMonth(title, grid, now) {
    title.text = now.format('%B').toUpperCase();
    grid.destroy_all_children();
    const layout = grid.layout_manager;
    const first = GLib.DateTime.new_local(now.get_year(), now.get_month(), 1, 0, 0, 0);
    const offset = first.get_day_of_week() % 7;
    const days = first.add_months(1).add_days(-1).get_day_of_month();
    // A month over six weeks sets its rows a little closer to fit the card.
    const size = offset + days > 35 ? 'tight' : '';
    const cell = (text, style, column, row) => layout.attach(new St.Label({text,
        style_class: `ersa-widget-cell ${size} ${style}`}), column, row, 1, 1);
    // Weeks start on Sunday, as in the calendar panel.
    ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach((name, column) => cell(name, 'dim', column, 0));
    for (let day = 1; day <= days; day++) {
        const index = offset + day - 1;
        cell(`${day}`, day === now.get_day_of_month() ? 'today' : '', index % 7, 1 + Math.floor(index / 7));
    }
}

export class DesktopWidgets {
    constructor(settings, phone) {
        this.settings = settings;
        this.phone = phone;
        this.layer = new St.Widget({style_class: 'ersa-desktop'});
        // Shows the cell a dragged widget will take.
        this.slot = new St.Widget({style_class: 'ersa-widget-slot', width: SIZE, height: SIZE, visible: false});
        this.layer.add_child(this.slot);
        this.widgets = new Map();
        this.source = new Calendar.DBusEventSource();
        this.source.connectObject('changed', () => this.showEvents(), this.layer);
        this.wallClock = new GnomeDesktop.WallClock();
        this.wallClock.connectObject('notify::clock', () => this.tick(), this.layer);
        this.power = UPowerGlib.Client.new();
        this.battery = this.power.get_display_device();
        this.battery.connectObject('notify::percentage', () => this.showBattery(),
            'notify::is-present', () => this.showBattery(), this.layer);
        phone.changed = () => this.showBattery();

        this.made = new Map();
        this.add('clock', this.clockCard(), () => open('org.gnome.clocks.desktop'));
        this.weather = new WeatherSection(settings, () => {}, 'desktop-weather');
        this.add('weather', this.titled('Weather', this.weather.actor), () => this.weather.actor.emit('clicked', 1));
        this.next = new NextEvent(() => open('org.gnome.Calendar.desktop'));
        this.add('events', this.titled('Up next', this.next.actor), () => open('org.gnome.Calendar.desktop'));
        this.add('calendar', this.calendarCard(), () => open('org.gnome.Calendar.desktop'));
        this.add('battery', this.batteryCard(), () => open('gnome-power-panel.desktop'));

        this.load();
        GLib.mkdir_with_parents(WRITTEN, 0o755);
        this.monitor = Gio.File.new_for_path(WRITTEN).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this.monitor.connect('changed', () => this.load());

        // New wallpapers are stacked on top, so the widgets are raised again.
        const group = Main.layoutManager._backgroundGroup;
        group.add_child(this.layer);
        group.connectObject('child-added', (_, child) => {
            if (child !== this.layer)
                group.set_child_above_sibling(this.layer, null);
        }, this.layer);
        Main.layoutManager.connectObject('monitors-changed', () => this.arrange(), this.layer);
        global.display.connectObject('workareas-changed', () => this.arrange(), this.layer);
        settings.connectObject('changed::custom-widgets', () => this.load(),
            'changed', (_, key) => {
            if (key.startsWith('desktop-')) {
                this.weather.sync();
                this.showBattery();
                this.arrange();
            }
        }, this.layer);
        this.weather.update();
        this.tick();
        this.showBattery();
        this.arrange();
    }

    titled(title, content) {
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        box.add_child(new St.Label({style_class: 'ersa-micro', text: title.toUpperCase()}));
        content.y_expand = true;
        box.add_child(content);
        // The weather hides itself when there is no service; its heading goes too.
        content.bind_property('visible', box, 'visible', GObject.BindingFlags.SYNC_CREATE);
        return box;
    }

    add(kind, content, activate) {
        const card = new St.Bin({style_class: `ersa-widget-card ${kind}`, reactive: true, track_hover: true,
            width: SIZE, height: SIZE, child: content});
        let from = null;
        let grab = null;
        let moved = false;
        let pressed = null;
        const release = () => {
            grab?.dismiss();
            grab = from = null;
            this.slot?.hide();
        };
        card.connect('captured-event', (_, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS) {
                if (event.get_button() === Clutter.BUTTON_SECONDARY)
                    this.offer(kind, card);
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_STOP;
                pressed = global.stage.get_event_actor(event);
                const [x, y] = event.get_coords();
                from = {x, y, left: card.x, top: card.y};
                moved = false;
                grab = global.stage.grab(card);
            } else if (type === Clutter.EventType.MOTION && from) {
                const [x, y] = event.get_coords();
                moved ||= Math.abs(x - from.x) + Math.abs(y - from.y) > 8;
                if (moved) {
                    card.set_position(from.left + x - from.x, from.top + y - from.y);
                    this.preview(card);
                }
            } else if (type === Clutter.EventType.BUTTON_RELEASE && from) {
                release();
                if (moved)
                    this.keep(kind, card);
                else
                    activate(pressed);
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            // The content never sees the press: a drag must not count as a click.
            return Clutter.EVENT_STOP;
        });
        card.connect('destroy', release);
        this.widgets.set(kind, card);
        this.layer.add_child(card);
    }

    offer(kind, card) {
        const menu = new PopupMenu.PopupMenu(card, 0.5, St.Side.TOP);
        menu.addAction('Remove Widget', () => {
            const id = this.made.get(kind)?.id;
            if (id?.startsWith('file-'))
                Gio.File.new_for_path(GLib.build_filenamev([WRITTEN, id.slice(5)])).trash(null);
            else if (id)
                this.save(this.saved().filter(spec => spec.id !== id));
            else
                this.settings.set_boolean(`desktop-${kind}`, false);
        });
        Main.uiGroup.add_child(menu.actor);
        this.menu?.destroy();
        this.menu = menu;
        this.manager = new PopupMenu.PopupMenuManager(card);
        this.manager.addMenu(menu);
        menu.open();
    }

    saved() {
        try {
            return JSON.parse(this.settings.get_string('custom-widgets'));
        } catch {
            return [];
        }
    }

    save(specs) {
        this.settings.set_string('custom-widgets', JSON.stringify(specs));
    }

    // A widget Ersa made from a description. It is checked before it is kept.
    create(spec) {
        parse(fromKind(spec));
        const id = GLib.uuid_string_random();
        this.save([...this.saved(), {...spec, id}]);
        return id;
    }

    // Shows where a widget carried in from the gallery would land.
    hover(x, y) {
        const grid = this.cells();
        const [left, top] = this.target({x, y}, grid);
        this.slot.set_position(grid.area.x + left, grid.area.y + top);
        this.slot.show();
    }

    // Puts a widget just added where it was dropped, once it has been drawn.
    place(key, x, y) {
        GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            const card = this.widgets?.get(key);
            if (!card)
                return;
            card.set_position(x, y);
            this.keep(key, card);
        });
    }

    // The widgets written as files, each with its file name as its id.
    written() {
        const specs = [];
        try {
            const directory = GLib.Dir.open(WRITTEN, 0);
            for (let name = directory.read_name(); name !== null; name = directory.read_name()) {
                if (!name.endsWith('.json'))
                    continue;
                const id = `file-${name}`;
                try {
                    const [, contents] = GLib.file_get_contents(GLib.build_filenamev([WRITTEN, name]));
                    specs.push({...JSON.parse(new TextDecoder().decode(contents)), id});
                } catch (error) {
                    // Said on the desktop, where the writer is looking.
                    specs.push({id, title: name, blocks: [{text: error.message}]});
                }
            }
            directory.close();
        } catch {
            // No widgets have been written.
        }
        return specs.sort((a, b) => a.id.localeCompare(b.id));
    }

    // Draws the made and written widgets again after either changes.
    load() {
        for (const key of this.made.keys()) {
            this.widgets.get(key).destroy();
            this.widgets.delete(key);
        }
        this.made.clear();
        for (const source of [...this.saved(), ...this.written()]) {
            let spec;
            try {
                spec = parse(fromKind(source));
            } catch (error) {
                spec = {title: source.title || 'Widget', blocks: [{text: error.message}]};
            }
            spec.id = source.id;
            spec.done = source.done ?? [];
            const key = `made-${spec.id}`;
            const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
            box.add_child(label('ersa-micro', {text: spec.title.toUpperCase()}));
            const body = new St.BoxLayout({orientation: vertical, style_class: 'ersa-widget-blocks',
                x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END});
            box.add_child(body);
            this.made.set(key, spec);
            this.add(key, box, pressed => this.tickOff(spec.id, pressed));
            if (spec.accent)
                this.widgets.get(key).add_style_class_name('clock');
            this.draw(spec, body);
            spec.body = body;
        }
        this.arrange();
    }

    draw(spec, body) {
        body.destroy_all_children();
        const data = {
            battery: this.battery.is_present ? `${Math.round(this.battery.percentage)}` : undefined,
            phone: this.phone.info?.Battery >= 0 ? `${this.phone.info.Battery}` : undefined,
        };
        for (const block of spec.blocks) {
            const [kind, value] = Object.entries(block)[0];
            if (kind === 'list') {
                value.forEach((item, index) => {
                    const done = spec.done.includes(index);
                    const row = new St.Label({style_class: `ersa-widget-item${done ? ' done' : ''}`,
                        text: `${done ? '✓' : '○'}  ${item}`, reactive: true});
                    row.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    row.item = index;
                    body.add_child(row);
                });
            } else if (kind === 'progress') {
                const track = new St.Widget({style_class: 'ersa-progress-track', width: 134, height: 4});
                track.add_child(new St.Widget({style_class: 'ersa-progress-fill', height: 4,
                    width: Math.round(134 * fraction(value))}));
                body.add_child(track);
            } else {
                const style = {figure: 'ersa-widget-time', text: 'ersa-widget-note', caption: 'ersa-caption'}[kind];
                const line = label(style, {text: expand(value, data)});
                if (kind === 'text')
                    line.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
                body.add_child(line);
            }
        }
    }

    tickOff(id, pressed) {
        let actor = pressed;
        while (actor && actor.item === undefined)
            actor = actor.get_parent();
        if (!actor)
            return;
        if (id.startsWith('file-')) {
            const spec = this.made.get(`made-${id}`);
            const done = new Set(spec.done);
            done[done.has(actor.item) ? 'delete' : 'add'](actor.item);
            spec.done = [...done];
            this.draw(spec, spec.body);
            return;
        }
        this.save(this.saved().map(spec => {
            if (spec.id !== id)
                return spec;
            const done = new Set(spec.done ?? []);
            done[done.has(actor.item) ? 'delete' : 'add'](actor.item);
            return {...spec, done: [...done]};
        }));
    }

    area() {
        return Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    }

    // The desktop is a grid of widget-sized cells, counted from the top right.
    cells() {
        const area = this.area();
        return {area, columns: Math.max(1, Math.floor((area.width - GAP) / STEP)),
            rows: Math.max(1, Math.floor((area.height - GAP) / STEP))};
    }

    // The cell nearest a point given from the work area's corner.
    cellAt(x, y, {area, columns, rows}) {
        const clamp = (value, count) => Math.max(0, Math.min(count - 1, Math.round(value)));
        return [clamp((area.width - STEP - x) / STEP, columns), clamp((y - GAP) / STEP, rows)];
    }

    // The wanted cell, or the closest one nobody holds.
    free([column, row], taken, {columns, rows}) {
        let best = [column, row];
        let distance = Infinity;
        for (let c = 0; c < columns; c++) {
            for (let r = 0; r < rows; r++) {
                const from = (c - column) ** 2 + (r - row) ** 2;
                if (from < distance && !taken.has(`${c},${r}`))
                    [best, distance] = [[c, r], from];
            }
        }
        return best;
    }

    point([column, row], {area}) {
        return [area.width - (column + 1) * STEP, GAP + row * STEP];
    }

    // Where a dragged widget would land: nearest its corner, never on another.
    target(card, grid) {
        const taken = new Set();
        for (const other of this.widgets.values()) {
            if (other !== card && other.visible)
                taken.add(this.cellAt(other.x - grid.area.x, other.y - grid.area.y, grid).join());
        }
        const wanted = this.cellAt(card.x - grid.area.x, card.y - grid.area.y, grid);
        return this.point(this.free(wanted, taken, grid), grid);
    }

    preview(card) {
        const grid = this.cells();
        const [x, y] = this.target(card, grid);
        this.slot.set_position(grid.area.x + x, grid.area.y + y);
        this.slot.show();
        this.layer.set_child_above_sibling(card, null);
    }

    keep(kind, card) {
        const grid = this.cells();
        const places = this.settings.get_value('widget-positions').deepUnpack();
        // Every widget is pinned where it is, so that moving one does not shuffle the rest.
        for (const [other, actor] of this.widgets) {
            if (actor !== card && actor.visible)
                places[other] = [actor.x - grid.area.x, actor.y - grid.area.y];
        }
        places[kind] = this.target(card, grid);
        this.settings.set_value('widget-positions', new GLib.Variant('a{s(ii)}', places));
        this.arrange();
    }

    // Moved widgets keep their cells; the rest fill columns from the top right.
    arrange() {
        if (!Main.layoutManager.primaryMonitor)
            return;
        const grid = this.cells();
        const places = this.settings.get_value('widget-positions').deepUnpack();
        const shown = [];
        for (const [kind, card] of this.widgets) {
            card.visible = this.made.has(kind) || this.settings.get_boolean(`desktop-${kind}`) && card.child.visible;
            if (card.visible)
                shown.push([places[kind], card]);
        }
        shown.sort(([a], [b]) => !a - !b);
        const taken = new Set();
        for (const [place, card] of shown) {
            let cell = place && this.cellAt(...place, grid);
            for (let i = 0; !cell && i < grid.columns * grid.rows; i++) {
                const next = [Math.floor(i / grid.rows), i % grid.rows];
                if (!taken.has(next.join()))
                    cell = next;
            }
            cell = this.free(cell ?? [0, 0], taken, grid);
            taken.add(cell.join());
            const [x, y] = this.point(cell, grid);
            card.set_position(grid.area.x + x, grid.area.y + y);
        }
    }

    clockCard() {
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        this.day = label('ersa-micro');
        box.add_child(this.day);
        this.time = label('ersa-widget-time', {y_expand: true, y_align: Clutter.ActorAlign.END});
        box.add_child(this.time);
        this.date = label('ersa-caption');
        box.add_child(this.date);
        return box;
    }

    calendarCard() {
        const box = new St.BoxLayout({orientation: vertical, x_align: center, y_align: center});
        this.month = label('ersa-micro');
        this.grid = new St.Widget({layout_manager: new Clutter.GridLayout()});
        box.add_child(this.month);
        box.add_child(this.grid);
        return box;
    }

    batteryCard() {
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        box.add_child(new St.Label({style_class: 'ersa-micro', text: 'BATTERY'}));
        this.charges = new St.BoxLayout({orientation: vertical, style_class: 'ersa-widget-charges',
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END});
        box.add_child(this.charges);
        return box;
    }

    tick() {
        const now = GLib.DateTime.new_now_local();
        this.time.text = now.format('%-H:%M');
        this.day.text = now.format('%A').toUpperCase();
        this.date.text = now.format('%-d %B');
        for (const spec of this.made.values())
            this.draw(spec, spec.body);
        this.showMonth(now);
        const begin = new Date();
        begin.setHours(0, 0, 0, 0);
        const end = new Date(begin);
        end.setDate(end.getDate() + 1);
        this.source.requestRange(begin, end);
        this.showEvents();
    }

    showEvents() {
        const begin = new Date();
        begin.setHours(0, 0, 0, 0);
        const end = new Date(begin);
        end.setDate(end.getDate() + 1);
        this.next.show(this.source.getEvents(begin, end), begin, end, new Date());
    }

    showMonth(now) {
        const today = now.format('%F');
        if (today === this.shownDay)
            return;
        this.shownDay = today;
        fillMonth(this.month, this.grid, now);
    }

    showBattery() {
        const rows = [];
        if (this.battery.is_present && this.battery.kind === UPowerGlib.DeviceKind.BATTERY)
            rows.push(['This computer', Math.round(this.battery.percentage)]);
        if (this.phone.info?.Battery >= 0)
            rows.push([this.phone.info.Alias || this.phone.info.Name || 'Phone', this.phone.info.Battery]);
        this.charges.destroy_all_children();
        for (const [name, charge] of rows) {
            const row = new St.BoxLayout({orientation: vertical, style_class: 'ersa-widget-charge'});
            row.add_child(label('ersa-widget-figure', {text: `${charge}%`}));
            row.add_child(label('ersa-caption', {text: name}));
            const track = new St.Widget({style_class: 'ersa-progress-track', width: 136, height: 4});
            track.add_child(new St.Widget({style_class: 'ersa-progress-fill', height: 4,
                width: Math.round(136 * Math.min(100, charge) / 100)}));
            row.add_child(track);
            this.charges.add_child(row);
        }
        // Written widgets may quote a charge.
        for (const spec of this.made.values())
            this.draw(spec, spec.body);
        // A desktop with no phone nearby has nothing to show here.
        const visible = rows.length > 0;
        const content = this.charges.get_parent();
        if (content.visible !== visible) {
            content.visible = visible;
            if (this.widgets.has('battery'))
                this.arrange();
        }
    }

    destroy() {
        this.menu?.destroy();
        this.monitor.cancel();
        this.phone.changed = null;
        this.weather.destroy();
        this.source.disconnectObject(this.layer);
        this.source.destroy();
        this.wallClock.disconnectObject(this.layer);
        this.wallClock.run_dispose();
        this.battery.disconnectObject(this.layer);
        Main.layoutManager._backgroundGroup.disconnectObject(this.layer);
        Main.layoutManager.disconnectObject(this.layer);
        global.display.disconnectObject(this.layer);
        this.settings.disconnectObject(this.layer);
        this.layer.destroy();
        this.widgets = null;
    }
}
