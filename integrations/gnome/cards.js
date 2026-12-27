// Notification cards: app icon, title and text, any picture on the
// right. Cards with actions get a full-height column holding Close and the actions.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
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

    const app = new St.Icon({style_class: 'ersa-app-icon', icon_size: 40, y_align: Clutter.ActorAlign.CENTER,
        gicon: message.notification?.source.icon ?? new Gio.ThemedIcon({name: 'application-x-executable'})});
    row.insert_child_at_index(app, 0);

    // The notification's own picture goes after the text. Icons cannot be
    // clipped, so an image file is shown by a round stand-in.
    row.set_child_above_sibling(picture, null);
    const avatar = new St.Widget({style_class: 'ersa-avatar', width: 40, height: 40, visible: false,
        y_align: Clutter.ActorAlign.CENTER});
    row.add_child(avatar);
    const round = () => {
        const file = picture.gicon instanceof Gio.FileIcon ? picture.gicon.file.get_uri() : null;
        avatar.visible = !!file;
        avatar.style = file ? `background-image: url("${file}");` : null;
        picture.opacity = file ? 0 : 255;
        picture.width = file ? 0 : -1;
    };
    picture.connect('notify::gicon', round);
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
        message.child.opacity = behind ? 0 : 255;
    };
    message.connect('style-changed', tuck);
    tuck();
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
