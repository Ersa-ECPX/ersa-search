// The widgets panel: a gallery to click or drag widgets from, and a page for
// making one's own by hand, by asking Ersa, or from JSON.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {watchEnabled} from './ersa.js';

const WIDTH = 376;
const EDGE = 8;
const TILE = 168;

const vertical = Clutter.Orientation.VERTICAL;

const READY_MADE = [
    {title: 'Year', blocks: [{figure: '{year}%'}, {caption: 'of {yyyy} gone'}, {progress: 'year'}]},
    {title: 'Day progress', blocks: [{figure: '{day}%'}, {caption: 'of {weekday} gone'}, {progress: 'day'}]},
    {title: 'New Year', blocks: [{figure: '{days:2027-01-01}'}, {caption: '{until:2027-01-01}'}]},
    {title: 'Tokyo', face: 'clock', timezone: 'Asia/Tokyo'},
    {title: 'To do', blocks: [{list: ['Water the plants', 'Reply to mail', 'Stretch']}]},
];

const EXAMPLE = `{
  "title": "Year",
  "blocks": [
    {"figure": "{year}%"},
    {"progress": "year"}
  ]
}`;

function label(styleClass, text) {
    const actor = new St.Label({style_class: styleClass, text});
    actor.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
    return actor;
}

function button(text, styleClass, action) {
    const actor = new St.Button({label: text, style_class: styleClass, can_focus: true});
    actor.connect('clicked', action);
    return actor;
}

// A row of words to choose a page by, the chosen one bright.
function pivot(styleClass, names, choose) {
    const row = new St.BoxLayout({style_class: `ersa-pivot ${styleClass}`});
    const buttons = names.map((name, index) => button(name, 'ersa-pivot-item', () => select(index)));
    const select = index => {
        buttons.forEach((item, other) => item[other === index ? 'add_style_pseudo_class'
            : 'remove_style_pseudo_class']('checked'));
        choose(index);
    };
    buttons.forEach(item => row.add_child(item));
    return {row, select};
}

function field(hint) {
    return new St.Entry({style_class: 'ersa-gallery-entry', hint_text: hint, can_focus: true, x_expand: true});
}

export class WidgetGallery {
    constructor(settings, desktop, intelligence) {
        this.settings = settings;
        this.setDesktop(desktop);
        this.intelligence = intelligence;

        this.card = new St.BoxLayout({style_class: 'ersa-intel ersa-gallery', orientation: vertical,
            reactive: true, visible: false, width: WIDTH});
        const top = new St.BoxLayout({style_class: 'ersa-chat-header'});
        top.add_child(new St.Label({style_class: 'ersa-chat-title', text: 'Widgets', x_expand: true}));
        const close = new St.Button({style_class: 'ersa-chat-round', can_focus: true, accessible_name: 'Close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16}),
            y_align: Clutter.ActorAlign.CENTER});
        close.connect('clicked', () => this.close());
        top.add_child(close);
        this.card.add_child(top);

        this.pages = [this.galleryPage(), this.customPage()];
        const tabs = pivot('main', ['Gallery', 'Custom'],
            chosen => this.pages.forEach((page, index) => {
                page.visible = index === chosen;
            }));
        this.card.add_child(tabs.row);
        const content = new St.BoxLayout({orientation: vertical});
        this.pages.forEach(page => content.add_child(page));
        this.scroll = new St.ScrollView({child: content, y_expand: true});
        this.card.add_child(this.scroll);
        tabs.select(0);

        this.card.connect('captured-event', (_, event) => this.filter(event));
        Main.layoutManager.addTopChrome(this.card);
        settings.connectObject('changed', (_, key) => {
            if (this.card.visible && key === 'widget-instances' && this.selected)
                this.updatePreview();
        }, this.card);

        // "New Widget" in the desktop's right-click menu.
        this.items = new Set();
        const group = Main.layoutManager._backgroundGroup;
        group.get_children().forEach(actor => this.offer(actor));
        group.connectObject('child-added', (_, actor) => GLib.idle_add_once(GLib.PRIORITY_DEFAULT,
            () => this.items && this.offer(actor)), this.card);
    }

    offer(actor) {
        const menu = actor._backgroundMenu;
        if (!menu)
            return;
        const item = menu.addAction('New Widget…', () => this.open());
        this.items.add(item);
        item.connect('destroy', () => this.items?.delete(item));
    }

    open() {
        if (this.grab)
            return;
        const area = this.desktop.area();
        this.card.set_position(area.x + EDGE, area.y + EDGE);
        this.card.height = area.height - 2 * EDGE;
        this.fill();
        this.card.show();
        this.card.set({opacity: 0, translation_x: -24});
        this.card.ease({opacity: 255, translation_x: 0, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this.grab = Main.pushModal(this.card, {actionMode: Shell.ActionMode.POPUP});
    }

    close() {
        if (!this.grab)
            return;
        this.cancellable?.cancel();
        this.drop();
        Main.popModal(this.grab);
        this.grab = null;
        this.card.hide();
        this.preview.destroy_all_children();
        this.tiles.destroy_all_children();
    }

    filter(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) &&
            !this.card.contains(global.stage.get_event_actor(event))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    galleryPage() {
        const page = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-page'});
        this.previewPanel = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-form', visible: false});
        this.preview = new St.Bin({x_align: Clutter.ActorAlign.CENTER});
        this.previewPanel.add_child(this.preview);
        const sizes = pivot('sub', ['Small', 'Wide', 'Large'], index => {
            this.previewSize = [[1, 1], [2, 1], [2, 2]][index];
            this.updatePreview();
        });
        this.sizes = sizes;
        this.previewPanel.add_child(sizes.row);
        this.previewPanel.add_child(button('Add to desktop', 'ersa-gallery-add', () => {
            if (this.selected) {
                this.desktop.addInstance(this.selected, this.previewSize);
                this.close();
            }
        }));
        page.add_child(this.previewPanel);
        this.hint = label('ersa-caption', 'Choose a widget to preview it, or drag it onto the desktop.');
        page.add_child(this.hint);
        this.tiles = new St.Widget({style_class: 'ersa-gallery-tiles',
            layout_manager: new Clutter.GridLayout({column_spacing: 8, row_spacing: 8})});
        page.add_child(this.tiles);
        return page;
    }

    setDesktop(desktop) {
        if (this.desktop?.registry === desktop.registry) {
            this.desktop = desktop;
            if (this.card.visible)
                this.fill();
            return;
        }
        this.unsubscribeRegistry?.();
        this.desktop = desktop;
        this.unsubscribeRegistry = desktop.registry.subscribe(definitions => {
            this.definitions = definitions;
            if (this.card?.visible)
                this.fill();
        });
    }

    updatePreview() {
        this.preview.destroy_all_children();
        if (!this.selected)
            return;
        this.preview.child = this.desktop.previewWidget(this.selected, this.previewSize);
    }

    selectWidget(id) {
        this.selected = id;
        this.previewPanel.show();
        this.hint.hide();
        this.sizes.select(['events', 'world', 'today'].includes(id) ? 1 : 0);
        this.scroll.vscroll?.adjustment?.set_value(0);
    }

    // The gallery keeps templates available for additional instances.
    fill() {
        this.drop();
        this.tiles.destroy_all_children();
        this.previewPanel.hide();
        this.preview.destroy_all_children();
        this.selected = null;
        this.hint.show();
        const entries = [
            ...this.definitions.filter(({id}) => !['pomodoro', 'focus'].includes(id) || this.desktop.sources.timers)
                .map(({id, title, preview}) => ({
                    spec: {...preview, title, key: id},
                    add: () => this.desktop.addInstance(id),
                })),
            ...READY_MADE.map(spec => ({spec, add: () => `made-${this.desktop.create(spec)}`})),
        ];
        entries.forEach((entry, index) => this.tiles.layout_manager.attach(this.tile(entry),
            index % 2, Math.floor(index / 2), 1, 1));
    }

    face(source) {
        if (source.month || (source.key && source.face))
            return this.desktop.previewWidget(source.key, [1, 1]);
        const spec = {...this.desktop.parse(source), done: []};
        const {CustomWidget} = this.desktop.modules.widgets;
        return new CustomWidget(this.desktop, spec).actor;
    }

    tile({spec, add}) {
        const card = this.face(spec);
        const select = () => spec.key ? this.selectWidget(spec.key) : add();
        card.connect('captured-event', (_, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY) {
                const [x, y] = event.get_coords();
                this.drag = {x, y, grab: global.stage.grab(card), ghost: null};
            } else if (type === Clutter.EventType.MOTION && this.drag) {
                this.carry(spec, ...event.get_coords());
            } else if (type === Clutter.EventType.BUTTON_RELEASE && this.drag) {
                const [x, y] = event.get_coords();
                const carried = !!this.drag.ghost;
                this.drop();
                // Let go over the panel, a carried widget is put back.
                if (!carried)
                    select();
                else if (!this.over(x, y))
                    this.desktop.place(add(), x - TILE / 2, y - TILE / 2);
            } else if (type === Clutter.EventType.KEY_PRESS &&
                [Clutter.KEY_Return, Clutter.KEY_space].includes(event.get_key_symbol())) {
                select();
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_STOP;
        });
        return card;
    }

    over(x, y) {
        const [left, top] = this.card.get_transformed_position();
        return x >= left && x < left + this.card.width && y >= top && y < top + this.card.height;
    }

    carry(spec, x, y) {
        const {drag} = this;
        if (!drag.ghost) {
            if (Math.abs(x - drag.x) + Math.abs(y - drag.y) <= 8)
                return;
            drag.ghost = this.face(spec);
            drag.ghost.reactive = false;
            Main.uiGroup.add_child(drag.ghost);
        }
        drag.ghost.set_position(x - TILE / 2, y - TILE / 2);
        if (this.over(x, y))
            this.desktop.slot.hide();
        else
            this.desktop.hover(x - TILE / 2, y - TILE / 2, spec);
    }

    drop() {
        this.drag?.grab.dismiss();
        this.drag?.ghost?.destroy();
        this.drag = null;
        this.desktop.slot?.hide();
    }

    customPage() {
        const page = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-page'});
        const preview = new St.Bin({x_align: Clutter.ActorAlign.CENTER});
        const status = label('ersa-caption', '');
        let chosen = 0;
        let made = null;

        const title = field('Title');
        const figure = field('Large text, e.g. {days:2027-02-14}');
        const caption = field('Small text');
        const items = field('List items, separated by commas');
        const amber = button('Amber card', 'ersa-gallery-toggle', () => update());
        amber.toggle_mode = true;
        const year = button('Year progress bar', 'ersa-gallery-toggle', () => update());
        year.toggle_mode = true;
        const form = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-form'});
        for (const entry of [title, figure, caption, items])
            form.add_child(entry);
        const toggles = new St.BoxLayout({style_class: 'ersa-gallery-toggles'});
        toggles.add_child(amber);
        toggles.add_child(year);
        form.add_child(toggles);

        const wish = field('e.g. days until my birthday on 14 February');
        const describe = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-form'});
        describe.add_child(wish);

        const json = field('Paste widget JSON');
        json.add_style_class_name('tall');
        json.clutter_text.set({single_line_mode: false, activatable: false, line_wrap: true});
        // Without "activate", ClutterText leaves Return to whoever wants it.
        json.clutter_text.connect('key-press-event', (text, event) => {
            if (![Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(event.get_key_symbol()))
                return Clutter.EVENT_PROPAGATE;
            text.delete_selection();
            text.insert_unichar('\n');
            return Clutter.EVENT_STOP;
        });
        const code = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-form'});
        code.add_child(json);
        code.add_child(button('Paste from clipboard', 'ersa-gallery-toggle', () => {
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_, text) => {
                if (text && this.items)
                    json.text = text;
            });
        }));
        code.add_child(label('ersa-caption',
            'Use blocks or a clock face. Set size to small, wide or large and theme to ocean, paper or night.'));

        const add = button('Add to desktop', 'ersa-gallery-add', () => {
            if (chosen === 1) {
                ask();
                return;
            }
            if (!made)
                return;
            this.desktop.create(made);
            status.text = `Added “${made.title}” to the desktop.`;
        });
        const ask = () => {
            const request = wish.text.trim();
            if (!request)
                return;
            this.cancellable?.cancel();
            const cancellable = this.cancellable = new Gio.Cancellable();
            status.text = 'Thinking…';
            this.intelligence.design(request.slice(0, 500), cancellable, (name, problem) => {
                if (!cancellable.is_cancelled())
                    status.text = problem ?? `Added “${name}” to the desktop.`;
            });
        };
        wish.clutter_text.connect('activate', ask);

        const written = () => {
            if (chosen === 2)
                return JSON.parse(json.text);
            const blocks = [];
            if (figure.text)
                blocks.push({figure: figure.text});
            if (caption.text)
                blocks.push({caption: caption.text});
            const list = items.text.split(',').map(item => item.trim()).filter(item => item);
            if (list.length)
                blocks.push({list});
            if (year.checked)
                blocks.push({progress: 'year'});
            return {title: title.text, accent: amber.checked, blocks};
        };
        // What is being written is shown as it will look, or what is wrong with it.
        const update = () => {
            preview.destroy_all_children();
            status.text = '';
            made = null;
            add.reactive = chosen === 1;
            if (chosen === 1 || chosen === 2 && !json.text.trim() || chosen === 0 && !title.text.trim())
                return;
            try {
                const source = written();
                made = this.desktop.parse(source);
                preview.child = this.face(source);
            } catch (error) {
                status.text = error.message;
            }
            add.reactive = !!made;
        };
        for (const entry of [title, figure, caption, items, json])
            entry.clutter_text.connect('text-changed', update);

        const sections = [form, describe, code];
        const ways = pivot('sub', ['Build', 'Describe', 'JSON'], index => {
            chosen = index;
            sections.forEach((section, other) => {
                section.visible = other === index;
            });
            if (index === 2 && !json.text)
                json.text = EXAMPLE;
            this.cancellable?.cancel();
            add.reactive = true;
            update();
        });
        page.add_child(ways.row);
        sections.forEach(section => page.add_child(section));
        page.add_child(add);
        page.add_child(status);
        page.add_child(preview);
        ways.select(0);
        // Describing a widget needs Ersa Intelligence.
        this.watch = watchEnabled(on => {
            ways.row.get_child_at_index(1).visible = on;
            if (!on && chosen === 1)
                ways.select(0);
        });
        return page;
    }

    destroy() {
        this.unsubscribeRegistry();
        this.watch.cancel();
        this.close();
        const items = this.items;
        this.items = null;
        items.forEach(item => item.destroy());
        Main.layoutManager.removeChrome(this.card);
        this.card.destroy();
    }
}
