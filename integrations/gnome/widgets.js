// Widgets on the desktop, behind every window. Drag one to move it; it stays
// where it was left, on a 16px grid. A click opens the app behind it and a
// right click removes it. They are drawn after the Ersa sites: mineral
// charcoal, hairlines, a small capital heading and one amber signal.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export const SIZE = 168;
const GAP = 16;
const STEP = SIZE + GAP;

const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;

export function label(styleClass, properties = {}) {
    const actor = new St.Label({style_class: styleClass, ...properties});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

// Widgets written by hand live here, one JSON file each.
const WRITTEN = GLib.build_filenamev([GLib.get_user_config_dir(), 'ersa-search', 'widgets']);

// Shared shell for desktop cards and gallery previews. A widget supplies its
// content and can adapt it to the allocated size without handling the grid.
export class Widget {
    constructor(kind, content, {title = kind, theme = kind, resize = null, size = [1, 1], activate = null} = {}) {
        this.size = size;
        this.resize = resize;
        this.activate = activate;
        this.actor = new St.Bin({style_class: 'ersa-widget-card ' + theme, accessible_name: title,
            reactive: true, track_hover: true, can_focus: true, width: SIZE, height: SIZE, child: content});
        this.content = content;
        this.actor.widget = this;
    }

    subscribe(source, listener) {
        const unsubscribe = source.subscribe(listener);
        this.actor.connect('destroy', unsubscribe);
    }

    allocate(width, height) {
        if (this.allocated?.[0] === width && this.allocated?.[1] === height)
            return;
        this.allocated = [width, height];
        this.actor.set_size(width, height);
        this.resize?.(width, height);
    }

    attach(desktop, kind) {
        const card = this.actor;
        card.can_focus = false;
        const overlay = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        card.child = overlay;
        overlay.add_child(this.content);
        const grips = [Clutter.ActorAlign.START, Clutter.ActorAlign.END].map(x_align => {
            const grip = new St.Widget({style_class: 'ersa-resize-grip', reactive: true,
                x_align, y_align: Clutter.ActorAlign.END, y_expand: true, x_expand: true});
            grip.connect('enter-event', () => {
                grip.add_style_pseudo_class('hover');
                return Clutter.EVENT_PROPAGATE;
            });
            grip.connect('leave-event', () => {
                grip.remove_style_pseudo_class('hover');
                return Clutter.EVENT_PROPAGATE;
            });
            overlay.add_child(grip);
            return grip;
        });
        let from = null;
        let grab = null;
        let moved = false;
        let pressed = null;
        const release = () => {
            grab?.dismiss();
            grab = from = null;
            desktop.slot?.hide();
        };
        card.connect('captured-event', (_, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS) {
                if (event.get_button() === Clutter.BUTTON_SECONDARY)
                    desktop.offer(kind, card);
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_STOP;
                pressed = global.stage.get_event_actor(event);
                if (this.interactive?.some(actor => actor === pressed || actor.contains(pressed)))
                    return Clutter.EVENT_PROPAGATE;
                const [x, y] = event.get_coords();
                const [left, top] = card.get_transformed_position();
                let edge = grips.indexOf(pressed);
                if (y >= top + card.height - 18) {
                    if (x < left + 18)
                        edge = 0;
                    else if (x >= left + card.width - 18)
                        edge = 1;
                }
                from = {x, y, left: card.x, top: card.y, width: card.width, height: card.height, edge};
                moved = false;
                grab = global.stage.grab(card);
            } else if (type === Clutter.EventType.MOTION && from) {
                const [x, y] = event.get_coords();
                moved ||= Math.abs(x - from.x) + Math.abs(y - from.y) > 8;
                if (moved && from.edge !== -1) {
                    desktop.resizePreview(card, from, x - from.x, y - from.y);
                } else if (moved) {
                    card.set_position(from.left + x - from.x, from.top + y - from.y);
                    desktop.preview(card);
                }
            } else if (type === Clutter.EventType.BUTTON_RELEASE && from) {
                const resizing = from.edge !== -1;
                release();
                if (moved && resizing) {
                    const [width, height] = this.allocated;
                    desktop.resize(kind, (width + GAP) / STEP, (height + GAP) / STEP, card);
                } else if (moved)
                    desktop.keep(kind, card);
                else if (!resizing)
                    this.activate?.(pressed);
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            // The content never sees the press: a drag must not count as a click.
            return Clutter.EVENT_STOP;
        });
        card.connect('destroy', release);
    }
}

// JSON and gallery entries share the same block renderer and customization.
export class CustomWidget extends Widget {
    constructor(desktop, spec) {
        const {dimensions} = desktop.modules.widgetlang;
        if (spec.face) {
            const face = desktop.modules.faces.clockFace(spec.face, spec.timezone);
            super(spec.face, face, {title: spec.title, size: dimensions(spec.size)});
            const source = ['analog', 'midnight', 'daylight'].includes(spec.face) ? desktop.sources.seconds : desktop.sources.clock;
            this.subscribe(source, () => face.queue_repaint());
            return;
        }
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        box.add_child(label('ersa-widget-heading', {text: spec.title}));
        const body = new St.BoxLayout({orientation: vertical, style_class: 'ersa-widget-blocks',
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END});
        box.add_child(body);
        super('custom', box, {title: spec.title, theme: spec.accent ? 'accent' : spec.theme,
            size: dimensions(spec.size), resize: width => {
                spec.width = width - 34;
                desktop.draw(spec, body);
            }});
        spec.body = body;
        const redraw = () => desktop.draw(spec, body);
        const dependencies = desktop.modules.widgetlang.dependencies(spec.blocks);
        if (dependencies.has('battery')) {
            this.subscribe(desktop.sources.battery, data => {
                spec.data = data;
                redraw();
            });
        }
        if (dependencies.has('clock'))
            this.subscribe(desktop.sources.clock, redraw);
        if (!dependencies.size)
            redraw();
    }
}

// Application providers supply validated blocks. The last snapshot remains
// visible when the bus owner goes away, with a separate offline indicator.
export class ProviderWidget extends Widget {
    constructor(host, source) {
        const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-widget-blocks'});
        const title = label('ersa-micro');
        const status = label('ersa-caption', {text: 'Offline'});
        const body = new St.BoxLayout({orientation: vertical, y_expand: true, y_align: Clutter.ActorAlign.END});
        for (const child of [title, status, body])
            box.add_child(child);
        let spec;
        let width = 134;
        super('provider', box, {resize: size => {
            width = size - 34;
            if (spec)
                host.draw({...spec, width}, body);
        }});
        this.subscribe(source, value => {
            spec = {...value.spec, done: []};
            title.text = spec.title;
            status.visible = !value.online;
            host.draw({...spec, width}, body);
        });
    }
}

export class DesktopWidgets {
    constructor(settings, sources, registry, modules) {
        this.modules = modules;
        this.settings = settings;
        this.sources = sources;
        this.layer = new St.Widget({style_class: 'ersa-desktop'});
        // Shows the cell a dragged widget will take.
        this.slot = new St.Widget({style_class: 'ersa-widget-slot', width: SIZE, height: SIZE, visible: false});
        this.layer.add_child(this.slot);
        this.widgets = new Map();
        this.made = new Map();
        this.instances = new Map();
        this.registry = registry;
        this.unsubscribeRegistry = this.registry.subscribe(definitions => {
            this.definitions = new Map(definitions.map(definition => [definition.id, definition]));
            this.syncBuiltIns();
        });
        this.load();
        GLib.mkdir_with_parents(WRITTEN, 0o755);
        this.monitor = Gio.File.new_for_path(WRITTEN).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        // Atomic saves can produce several directory events for one edit.
        this.monitor.connect('changed', (_, file, other) => {
            if (!file.get_basename()?.endsWith('.json') && !other?.get_basename()?.endsWith('.json'))
                return;
            if (this.reload)
                GLib.source_remove(this.reload);
            this.reload = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                this.reload = null;
                this.load();
                return GLib.SOURCE_REMOVE;
            });
        });

        // New wallpapers are stacked on top, so the widgets are raised again.
        const group = Main.layoutManager._backgroundGroup;
        group.add_child(this.layer);
        group.connectObject('child-added', (_, child) => {
            if (child !== this.layer)
                group.set_child_above_sibling(this.layer, null);
        }, this.layer);
        Main.layoutManager.connectObject('monitors-changed', () => this.arrange(), this.layer);
        global.display.connectObject('workareas-changed', () => this.arrange(), this.layer);
        settings.connectObject('changed::widget-sizes', () => this.arrange(),
            'changed::widget-positions', () => this.arrange(),
            'changed::custom-widgets', () => this.load(),
            'changed::widget-instances', () => this.syncBuiltIns(),
            'changed', (_, key) => {
                if (key.startsWith('desktop-') || key === 'enabled-widgets')
                    this.syncBuiltIns();
            }, this.layer);
        this.arrange();
    }

    enabled(id) {
        const key = 'desktop-' + id;
        if (this.settings.settings_schema.has_key(key))
            return this.settings.get_boolean(key);
        return this.settings.settings_schema.has_key('enabled-widgets') &&
            this.settings.get_strv('enabled-widgets').includes(id);
    }

    setEnabled(id, enabled) {
        const key = 'desktop-' + id;
        if (this.settings.settings_schema.has_key(key)) {
            this.settings.set_boolean(key, enabled);
            return;
        }
        if (!this.settings.settings_schema.has_key('enabled-widgets'))
            return;
        const ids = new Set(this.settings.get_strv('enabled-widgets'));
        if (enabled)
            ids.add(id);
        else
            ids.delete(id);
        this.settings.set_strv('enabled-widgets', [...ids]);
    }

    readInstances() {
        // A live reload can still be running against the previous session's schema.
        if (!this.settings.settings_schema.has_key('widget-instances'))
            return {};
        try {
            const saved = JSON.parse(this.settings.get_string('widget-instances'));
            return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
        } catch {
            return {};
        }
    }

    saveInstance(id, options) {
        const custom = this.made.get(id);
        if (custom && options?.kind) {
            const title = options.timezone ? options.timezone.split('/').at(-1).replaceAll('_', ' ') : 'Local time';
            this.save(this.saved().map(spec => spec.id === custom.id
                ? {id: spec.id, title, face: options.kind, timezone: options.timezone, size: spec.size} : spec));
            return;
        }
        if (!this.settings.settings_schema.has_key('widget-instances'))
            return;
        const saved = this.readInstances();
        if (options)
            saved[id] = options;
        else
            delete saved[id];
        this.settings.set_string('widget-instances', JSON.stringify(saved));
    }

    addInstance(kind, size = null, options = {}) {
        const id = this.enabled(kind) && this.settings.settings_schema.has_key('widget-instances')
            ? 'instance-' + GLib.uuid_string_random() : kind;
        if (size)
            this.resize(id, ...size);
        if (id !== kind || Object.keys(options).length)
            this.saveInstance(id, {...options, kind});
        if (id === kind)
            this.setEnabled(kind, true);
        return id;
    }

    removeInstance(id) {
        if (id.startsWith('instance-')) {
            if (['pomodoro', 'focus'].includes(this.instances.get(id)?.definition.id))
                this.sources.timers.reset(id);
            this.saveInstance(id, null);
            for (const key of ['widget-positions', 'widget-sizes']) {
                const values = this.settings.get_value(key).deepUnpack();
                delete values[id];
                this.settings.set_value(key, new GLib.Variant('a{s(ii)}', values));
            }
        } else {
            this.setEnabled(id, false);
        }
    }

    syncBuiltIns() {
        const saved = this.readInstances();
        const next = new Map();
        for (const [kind, definition] of this.definitions) {
            if (this.enabled(kind) && (!['pomodoro', 'focus'].includes(kind) || this.sources.timers))
                next.set(kind, {definition, options: saved[kind] ?? {}});
        }
        for (const [id, options] of Object.entries(saved)) {
            if (!id.startsWith('instance-') || !this.definitions.has(options?.kind))
                continue;
            next.set(id, {definition: this.definitions.get(options.kind), options});
        }
        for (const [id, card] of this.widgets) {
            if (this.made.has(id))
                continue;
            const current = this.instances.get(id);
            const requested = next.get(id);
            if (requested && current?.definition === requested.definition &&
                JSON.stringify(current.options) === JSON.stringify(requested.options))
                continue;
            this.widgets.delete(id);
            card.destroy();
        }
        this.instances = next;
        for (const [id, {definition, options}] of next) {
            if (this.widgets.has(id))
                continue;
            const widget = definition.create(this, {...options, id});
            widget.actor.accessible_name = definition.title;
            this.mount(id, widget);
        }
        this.arrange();
    }

    previewWidget(kind, size) {
        const definition = this.definitions.get(kind);
        const widget = definition.create(this, {...this.readInstances()[kind], preview: true});
        widget.allocate(size[0] * STEP - GAP, size[1] * STEP - GAP);
        widget.actor.reactive = false;
        if (definition.id === 'music' || definition.id === 'pomodoro' || definition.id === 'focus')
            widget.actor.connect('captured-event', () => Clutter.EVENT_STOP);
        return widget.actor;
    }

    mount(kind, widget) {
        widget.attach(this, kind);
        const card = widget.actor;
        this.widgets.set(kind, card);
        this.layer.add_child(card);
        widget.content.connectObject('notify::visible', () => this.arrange(), card);
    }

    offer(kind, card) {
        const menu = new PopupMenu.PopupMenu(card, 0.5, St.Side.TOP);
        const sizes = new PopupMenu.PopupSubMenuMenuItem('Size');
        menu.addMenuItem(sizes);
        const grid = this.cells();
        for (const [title, columns, rows] of [['Small', 1, 1], ['Wide', 2, 1], ['Large', 2, 2]]) {
            if (columns > grid.columns || rows > grid.rows)
                continue;
            const item = sizes.menu.addAction(title, () => this.resize(kind, columns, rows));
            if (card.width === columns * STEP - GAP && card.height === rows * STEP - GAP)
                item.setOrnament(PopupMenu.Ornament.CHECK);
        }
        const custom = this.made.get(kind);
        const zone = custom?.blocks?.find(block => /^\{time:[^}]+\}$/.test(block.figure))?.figure;
        if (custom && !custom.id.startsWith('file-') && (custom.face || zone) && this.modules.dialog) {
            const timezone = custom.timezone || zone?.slice(6, -1);
            menu.addAction('Edit Widget', () => this.modules.dialog.editWidget(this, kind,
                {id: custom.face || 'clock', title: 'Clock', edit: 'timezone'}, {timezone}));
        }
        const instance = this.instances.get(kind);
        if (instance) {
            const {definition, options} = instance;
            if (definition.edit && this.modules.dialog)
                menu.addAction('Edit Widget', () => this.modules.dialog.editWidget(this, kind, definition, options));
            if (this.modules.dialog && ['events', 'calendar', 'today'].includes(definition.id))
                menu.addAction('Add Event', () => this.modules.dialog.addEvent(this, options.calendar));
            if (this.settings.settings_schema.has_key('widget-instances')) {
                menu.addAction('Duplicate Widget', () => {
                    const size = card.widget.allocated.map(value => (value + GAP) / STEP);
                    this.addInstance(definition.id, size, options);
                });
            }
        }
        menu.addAction('Remove Widget', () => {
            const id = this.made.get(kind)?.id;
            if (id?.startsWith('file-'))
                Gio.File.new_for_path(GLib.build_filenamev([WRITTEN, id.slice(5)])).trash(null);
            else if (id)
                this.save(this.saved().filter(spec => spec.id !== id));
            else
                this.removeInstance(kind);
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

    parse(spec) {
        const {parse, fromKind} = this.modules.widgetlang;
        return parse(fromKind(spec));
    }

    // A widget Ersa made from a description. It is checked before it is kept.
    create(spec) {
        const checked = this.parse(spec);
        const id = GLib.uuid_string_random();
        this.save([...this.saved(), {...checked, id}]);
        return id;
    }

    // Shows where a widget carried in from the gallery would land.
    hover(x, y, spec) {
        const grid = this.cells();
        const kind = spec.key;
        const [width, height] = this.size(kind, grid, this.modules.widgetlang.dimensions(spec.size));
        this.slot.set_size(width, height);
        const [left, top] = this.target({x, y, width, height}, grid);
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

    // Reconcile by ID so an unrelated edit keeps its subscriptions and state.
    load() {
        const incoming = new Map();
        for (const source of [...this.saved(), ...this.written()]) {
            let spec;
            try {
                spec = this.parse(source);
            } catch (error) {
                spec = {title: source.title || 'Widget', blocks: [{text: error.message}]};
            }
            spec.id = source.id;
            spec.done = source.done ?? [];
            const key = `made-${spec.id}`;
            spec.revision = JSON.stringify(spec);
            incoming.set(key, spec);
        }
        for (const [key, spec] of this.made) {
            if (incoming.get(key)?.revision === spec.revision)
                continue;
            this.widgets.get(key).destroy();
            this.widgets.delete(key);
            this.made.delete(key);
        }
        for (const [key, spec] of incoming) {
            if (this.made.has(key))
                continue;
            this.made.set(key, spec);
            const widget = new CustomWidget(this, spec);
            widget.activate = pressed => this.tickOff(spec.id, pressed);
            this.mount(key, widget);
        }
        this.arrange();
    }

    draw(spec, body) {
        body.destroy_all_children();
        const {expand, fraction} = this.modules.widgetlang;
        const data = spec.data ?? {};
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
                const track = new St.Widget({style_class: 'ersa-progress-track', width: spec.width ?? 134, height: 3});
                track.add_child(new St.Widget({style_class: 'ersa-progress-fill', height: 3,
                    width: Math.round((spec.width ?? 134) * fraction(value))}));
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

    size(kind, grid, fallback = [1, 1]) {
        const saved = this.settings.get_value('widget-sizes').deepUnpack();
        const [w, h] = saved[kind] ?? this.widgets.get(kind)?.widget.size ?? fallback;
        const dimension = (count, limit) => Math.max(1, Math.min(2, limit, count)) * STEP - GAP;
        return [dimension(w, grid.columns), dimension(h, grid.rows)];
    }

    // Reserve every cell covered by a card, counting columns from the right.
    footprint(card, grid, x, y) {
        const w = Math.round((card.width + GAP) / STEP);
        const h = Math.round((card.height + GAP) / STEP);
        const column = Math.round((grid.area.width - GAP - card.width - x) / STEP);
        const row = Math.round((y - GAP) / STEP);
        const cells = [];
        for (let c = column; c < column + w; c++)
            for (let r = row; r < row + h; r++)
                cells.push([c, r]);
        return cells;
    }

    free(card, grid, taken, wanted) {
        let best = null;
        let distance = Infinity;
        for (let c = 0; c * STEP + card.width + GAP <= grid.area.width; c++) {
            for (let r = 0; r * STEP + card.height + GAP <= grid.area.height; r++) {
                const x = grid.area.width - GAP - card.width - c * STEP;
                const y = GAP + r * STEP;
                const delta = wanted ? Math.hypot(x - wanted[0], y - wanted[1]) : 0;
                if (delta >= distance || this.footprint(card, grid, x, y).some(cell => taken.has(cell.join())))
                    continue;
                best = [x, y];
                distance = delta;
            }
        }
        return best;
    }

    target(card, grid) {
        const taken = new Set();
        for (const other of this.widgets.values()) {
            if (other !== card && other.visible)
                for (const cell of this.footprint(other, grid, other.x - grid.area.x, other.y - grid.area.y))
                    taken.add(cell.join());
        }
        return this.free(card, grid, taken, [card.x - grid.area.x, card.y - grid.area.y])
            ?? [card.x - grid.area.x, card.y - grid.area.y];
    }

    resize(kind, columns, rows, card = null) {
        const saved = this.settings.get_value('widget-sizes').deepUnpack();
        saved[kind] = [Math.round(columns), Math.round(rows)];
        // Commit both settings before the layout reads the new footprint.
        this.resizing = true;
        try {
            if (card)
                this.keep(kind, card);
            this.settings.set_value('widget-sizes', new GLib.Variant('a{s(ii)}', saved));
        } finally {
            this.resizing = false;
        }
        this.arrange();
    }

    resizePreview(card, from, dx, dy) {
        const grid = this.cells();
        const left = from.edge === 0;
        const columns = Math.round((from.width + GAP + (left ? -dx : dx)) / STEP);
        const rows = Math.round((from.height + GAP + dy) / STEP);
        const wide = grid.columns > 1 && (columns >= 2 || rows >= 2);
        const width = wide ? 2 * STEP - GAP : SIZE;
        const height = wide && grid.rows > 1 && rows >= 2 ? 2 * STEP - GAP : SIZE;
        card.widget.allocate(width, height);
        card.set_position(from.left + (left ? from.width - width : 0), from.top);
        const [x, y] = this.target(card, grid);
        card.set_position(grid.area.x + x, grid.area.y + y);
        this.layer.set_child_above_sibling(card, null);
    }

    preview(card) {
        const grid = this.cells();
        const [x, y] = this.target(card, grid);
        this.slot.set_size(card.width, card.height);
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
        if (this.resizing || !Main.layoutManager.primaryMonitor)
            return;
        const grid = this.cells();
        const places = this.settings.get_value('widget-positions').deepUnpack();
        const shown = [];
        for (const [kind, card] of this.widgets) {
            card.visible = card.widget.content.visible;
            if (!card.visible)
                continue;
            card.widget.allocate(...this.size(kind, grid));
            shown.push([places[kind], card]);
        }
        shown.sort(([a], [b]) => !a - !b);
        const taken = new Set();
        for (const [place, card] of shown) {
            let point = this.free(card, grid, taken, place);
            if (!point && card.width > SIZE) {
                card.widget.allocate(SIZE, SIZE);
                point = this.free(card, grid, taken, place);
            }
            if (!point) {
                card.hide();
                continue;
            }
            for (const cell of this.footprint(card, grid, ...point))
                taken.add(cell.join());
            card.set_position(grid.area.x + point[0], grid.area.y + point[1]);
        }
    }

    destroy() {
        this.dialog?.destroy();
        this.menu?.destroy();
        this.unsubscribeRegistry();
        if (this.reload)
            GLib.source_remove(this.reload);
        this.monitor.cancel();
        Main.layoutManager._backgroundGroup.disconnectObject(this.layer);
        Main.layoutManager.disconnectObject(this.layer);
        global.display.disconnectObject(this.layer);
        this.settings.disconnectObject(this.layer);
        // Card destroy handlers must not try to hide a slot already disposed
        // by the layer's child teardown.
        this.slot = null;
        this.layer.destroy();
        this.widgets = null;
    }
}
