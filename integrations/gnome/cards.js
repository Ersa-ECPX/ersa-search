// Notification cards: app icon, title and text, any picture on the
// right. Cards with actions get a full-height column holding Close and the actions.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const vertical = Clutter.Orientation.VERTICAL;
// Height of one cell in the action column.
const CELL = 28;

function sideColumn(message, actions) {
    const column = new St.BoxLayout({orientation: vertical, style_class: 'ersa-side',
        y_align: Clutter.ActorAlign.CENTER});
    const close = new St.Button({style_class: 'notification-button', label: 'Close', can_focus: true});
    close.connect('clicked', () => message.emit('close'));
    column.add_child(close);
    message._actionBin.child = null;
    actions.orientation = vertical;
    actions.x_expand = false;
    column.add_child(actions);
    // "Mark as read" is read whole: the column is as wide as its longest label.
    for (const button of [close, ...actions.get_children()]) {
        const text = button.get_child();
        if (text?.clutter_text)
            text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    }

    const body = message.child;
    message.child = null;
    const split = new St.BoxLayout({style_class: 'ersa-split', x_expand: true});
    body.x_expand = true;
    body.y_expand = true;
    body.y_align = Clutter.ActorAlign.CENTER;
    split.add_child(body);
    split.add_child(new St.Widget({style_class: 'ersa-divider', width: 1, y_expand: true}));
    split.add_child(column);
    message.child = split;
    // The list sizes cards by their text alone; reserve room for every button.
    split.style = `min-height: ${CELL * (1 + actions.get_n_children())}px;`;
}

function dress(message) {
    const {_header: header, _icon: picture, _buttonBox: actions} = message;
    const row = picture.get_parent();
    header.hide();

    const app = new St.Icon({style_class: 'ersa-app-icon', icon_size: 40,
        gicon: message.notification?.source.icon ?? new Gio.ThemedIcon({name: 'application-x-executable'})});

    // One picture on the left. A notification with its own (a sender's photo)
    // shows that, with the app as a badge on its corner, so the text keeps its
    // room. Icons cannot be clipped, so an image file has a round stand-in.
    const avatar = new St.Widget({style_class: 'ersa-avatar', width: 40, height: 40, visible: false});
    const face = new St.Widget({layout_manager: new Clutter.BinLayout(), width: 40, height: 40,
        y_align: Clutter.ActorAlign.CENTER});
    face.add_child(avatar);
    face.add_child(app);
    row.insert_child_at_index(face, 0);
    const round = () => {
        const file = picture.gicon instanceof Gio.FileIcon ? picture.gicon.file.get_uri() : null;
        avatar.visible = !!file;
        avatar.style = file ? `background-image: url("${file}");` : null;
        app.icon_size = file ? 16 : 40;
        app.x_expand = app.y_expand = true;
        app.x_align = app.y_align = file ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER;
        picture.visible = false;
    };
    picture.connect('notify::gicon', round);
    // Shell shows the picture again when it sets one.
    picture.connect('notify::visible', () => {
        if (picture.visible)
            picture.visible = false;
    });
    round();

    if (actions) {
        sideColumn(message, actions);
    } else {
        header.remove_child(header.closeButton);
        header.closeButton.y_align = Clutter.ActorAlign.START;
        row.add_child(header.closeButton);
    }
    message.add_style_class_name('ersa-card');

    // In a collapsed stack the cards behind would show through the front one.
    const tuck = () => {
        const behind = message.has_style_pseudo_class('second-in-stack') ||
            message.has_style_pseudo_class('lower-in-stack');
        // A card being dismissed has already dropped its contents.
        if (message.child)
            message.child.opacity = behind ? 0 : 255;
    };
    message.connect('style-changed', tuck);
    tuck();
}

// How much of each card behind shows under the front one, and how many do.
const EDGE = 6;
const GAP = 2;
const EDGES = 2;

// Shell's collapsed stack places the cards behind by their own heights, so a
// taller one pokes out over the front card. Here the front card is whole and
// each card behind shows only a thin edge below it. Expanded, it is a list.
const StackLayout = GObject.registerClass({
    Properties: {
        expansion: GObject.ParamSpec.double('expansion', null, null, GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class ErsaStackLayout extends Clutter.LayoutManager {
    constructor(cover, header, expansion) {
        super();
        this._cover = cover;
        this._header = header;
        this._expansion = expansion;
    }

    get expansion() {
        return this._expansion;
    }

    set expansion(value) {
        const clamped = Math.min(Math.max(value, 0), 1);
        if (clamped === this._expansion)
            return;
        this._expansion = clamped;
        this.notify('expansion');
        this.layout_changed();
    }

    _cards(container) {
        return container.get_children().filter(child =>
            child !== this._cover && child !== this._header && child.visible);
    }

    getExpandedHeight(container, forWidth) {
        const parts = this._cards(container);
        if (this._header.visible)
            parts.push(this._header);
        // 15px under an open group, as Shell leaves.
        const total = parts.reduce((sum, child) => sum + child.get_preferred_height(forWidth)[1], 15);
        return [total, total];
    }

    vfunc_get_preferred_width(container, forHeight) {
        return this._cards(container).reduce(([min, nat], child) => {
            const [childMin, childNat] = child.get_preferred_width(forHeight);
            return [Math.max(min, childMin), Math.max(nat, childNat)];
        }, [0, 0]);
    }

    vfunc_get_preferred_height(container, forWidth) {
        const cards = this._cards(container);
        if (!cards.length)
            return [0, 0];
        const collapsed = cards[0].get_preferred_height(forWidth)[1] +
            Math.min(cards.length - 1, EDGES) * (EDGE + GAP);
        const [expanded] = this.getExpandedHeight(container, forWidth);
        const height = collapsed + this._expansion * (expanded - collapsed);
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const width = box.x2 - box.x1;
        const open = this._expansion;
        const mix = (from, to) => from + open * (to - from);
        const place = (child, x, y, w, h) => {
            const area = new Clutter.ActorBox();
            area.set_origin(x, y);
            area.set_size(w, h);
            child.allocate(area);
        };

        if (this._cover.visible)
            this._cover.allocate(box);

        let listY = box.y1;
        if (this._header.visible) {
            const height = this._header.get_preferred_height(width)[1];
            place(this._header, box.x1, box.y1, width, height);
            listY += open * height;
        }

        // Where the front card itself ends: its slot also holds a margin.
        let front = 0;
        this._cards(container).forEach((card, index) => {
            const height = card.get_preferred_height(width)[1];
            if (index === 0) {
                card.remove_clip();
                card.opacity = 255;
                place(card, box.x1, listY, width, height);
                front = card.get_first_child()?.get_allocation_box().y2 ?? height;
            } else {
                const depth = Math.min(index, EDGES);
                const inset = 12 * depth * (1 - open);
                const inner = width - 2 * inset;
                place(card, box.x1 + inset, listY, inner, height);
                const bottom = card.get_first_child()?.get_allocation_box().y2 ?? height;
                if (open < 1) {
                    const edgeY = box.y1 + front + depth * (EDGE + GAP) - bottom;
                    place(card, box.x1 + inset, mix(edgeY, listY), inner, height);
                }
                if (open > 0)
                    card.remove_clip();
                else
                    card.set_clip(0, bottom - EDGE, inner, EDGE);
                card.opacity = index > EDGES ? Math.round(255 * open) : 255;
            }
            listY += height;
        });
    }
});

function restack(group) {
    const {layout_manager: layout} = group;
    if (layout?.constructor.name === 'MessageGroupExpanderLayout')
        group.layout_manager = new StackLayout(layout._cover, layout._header, layout.expansion);
}

// Restyles every card that is, or later appears, below this actor. Returns a
// function that stops watching.
export function styleCards(root) {
    const watched = [];
    const watch = actor => {
        if (actor._header && actor._icon) {
            if (!actor.has_style_class_name('ersa-card'))
                dress(actor);
            return;
        }
        restack(actor);
        const id = actor.connect('child-added', (_, child) => watch(child));
        const gone = actor.connect('destroy', () => {
            const index = watched.findIndex(entry => entry.actor === actor);
            if (index >= 0)
                watched.splice(index, 1);
        });
        watched.push({actor, ids: [id, gone]});
        actor.get_children().forEach(watch);
    };
    watch(root);
    return () => watched.splice(0).forEach(({actor, ids}) => ids.forEach(id => actor.disconnect(id)));
}
