// Rearranges GNOME's own lock screen. Signing in is left entirely to GNOME:
// its password prompt, notifications and media controls are only moved and
// restyled. Anything unexpected puts the stock screen back.
import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';
import {dressPrompt, makeClock, place, surface} from './common.js';

const COLUMN = 424;
const MARGIN = 32;
const GAP = 8;
const TOP = 48;

// The clock bottom left; the password bottom right with the cards above it.
const Layout = GObject.registerClass(
class ErsaLockLayout extends Clutter.LayoutManager {
    _init(dialog, clock, resting, shade) {
        super._init();
        this.dialog = dialog;
        this.clock = clock;
        this.resting = resting;
        this.shade = shade;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const [width, height] = box.get_size();
        const {_stack: stack, _promptBox: prompt, _notificationsBox: cards,
            _authIndicatorButton: indicator, _bottomButtonGroup: buttons} = this.dialog;
        const column = Math.min(COLUMN, width - 2 * MARGIN);
        const x = width - MARGIN - column;
        place(this.shade, 0, height / 2, width, height / 2);

        const [, promptHeight] = prompt.get_preferred_height(column);
        place(stack, x, height - MARGIN - promptHeight, column, promptHeight);
        const [, restingHeight] = this.resting.get_preferred_height(column);
        place(this.resting, x, height - MARGIN - restingHeight, column, restingHeight);

        const card = restingHeight + (promptHeight - restingHeight) * stack.progress;
        const bottom = height - MARGIN - card - GAP;
        const [, wanted] = cards.get_preferred_height(column);
        const cardsHeight = Math.max(0, Math.min(wanted, bottom - TOP));
        place(cards, x, bottom - cardsHeight, column, cardsHeight);

        const [, , clockWidth, clockHeight] = this.clock.get_preferred_size();
        place(this.clock, 2 * MARGIN, height - MARGIN - clockHeight, clockWidth, clockHeight);

        const [, , indicatorWidth, indicatorHeight] = indicator.get_preferred_size();
        place(indicator, MARGIN, TOP, indicatorWidth, indicatorHeight);
        const [, , buttonsWidth, buttonsHeight] = buttons.get_preferred_size();
        place(buttons, width - buttonsWidth, TOP, buttonsWidth, buttonsHeight);
    }
});

export default class ErsaLock extends Extension {
    enable() {
        try {
            this.restyle();
        } catch (error) {
            console.error(`Ersa lock screen: ${error.message}\n${error.stack}`);
            this.disable();
        }
    }

    restyle() {
        const dialog = Main.screenShield?._dialog;
        if (!dialog)
            return;
        const parts = ['_stack', '_promptBox', '_clock', '_notificationsBox', '_authIndicatorButton',
            '_bottomButtonGroup', '_backgroundGroup'];
        const missing = parts.filter(part => !dialog[part]);
        if (missing.length)
            throw new Error(`this GNOME lacks ${missing.join(', ')}`);
        this.dialog = dialog;
        this.undo = [];
        dialog.connectObject('destroy', () => (this.dialog = null), this);

        // The wallpaper stays sharp and at full brightness, also on new monitors.
        const sharpen = background => {
            const blur = background.get_effect('blur');
            if (blur)
                blur.enabled = false;
        };
        dialog._backgroundGroup.get_children().forEach(sharpen);
        dialog._backgroundGroup.connectObject('child-added', (_, child) => sharpen(child), this);
        this.undo.push(() => {
            dialog._backgroundGroup.disconnectObject(this);
            dialog._backgroundGroup.get_children().forEach(background => {
                const blur = background.get_effect('blur');
                if (blur)
                    blur.enabled = true;
            });
        });

        // GNOME's centred clock fades away for the password; this one stays.
        const theirs = dialog._clock.get_children().filter(child => child.visible);
        theirs.forEach(child => child.hide());
        this.undo.push(() => theirs.forEach(child => child.show()));

        const {actor: clock, stop} = makeClock(this);
        this.undo.push(stop);

        const main = dialog._stack.get_parent();
        const resting = this.restingCard();
        const tint = surface();
        // The resting card is destroyed on the way out; GNOME's own is put back.
        resting.style = tint;
        // Darkens the foot of the picture, so that the clock reads on any wallpaper.
        const shade = new St.Widget({style_class: 'ersa-lock-shade'});
        main.insert_child_at_index(shade, 0);
        main.add_child(clock);
        main.add_child(resting);
        const layout = main.layout_manager;
        main.layout_manager = new Layout(dialog, clock, resting, shade);
        this.undo.push(() => {
            main.layout_manager = layout;
            clock.destroy();
            resting.destroy();
            shade.destroy();
        });

        // The two cards cross-fade in place, without GNOME's zoom.
        const settle = () => {
            const {progress} = dialog._stack;
            dialog._promptBox.set({scale_x: 1, scale_y: 1, translation_y: 0});
            resting.set({opacity: 255 * (1 - progress), visible: progress < 1});
        };
        dialog._adjustment.connectObject('notify::value', settle, this);
        this.undo.push(() => dialog._adjustment.disconnectObject(this));
        settle();

        this.watch(dialog._promptBox, prompt => dressPrompt(prompt,
            {owner: this, undo: this.undo, tint, icon: name => this.icon(name)}));
        const cards = dialog._notificationsBox._notificationBox;
        this.watch(cards, card => {
            card.style = tint;
            this.dressCard(card);
        });

        this.onePlayer(dialog._notificationsBox);

        for (const [actor, name] of [[dialog, 'ersa-lock'], [dialog._promptBox, 'ersa-lock-card'],
            [dialog._promptBox, 'ersa-lock-live-card']]) {
            actor.add_style_class_name(name);
            this.undo.push(() => actor.remove_style_class_name(name));
        }
    }

    // Calls dress for every child of this actor, including ones added later.
    watch(actor, dress) {
        const safely = child => {
            try {
                dress(child);
            } catch (error) {
                console.error(`Ersa lock screen: ${error.message}\n${error.stack}`);
            }
        };
        actor.get_children().forEach(safely);
        actor.connectObject('child-added', (_, child) => safely(child), this);
        this.undo.push(() => actor.disconnectObject(this));
    }

    // GNOME gives every player a card of its own. Only one is shown: the one that
    // started last among those playing, else the one the desktop bar was showing.
    onePlayer(box) {
        const players = box._players;
        if (!players)
            return;
        let shown = null;
        try {
            const [, name] = GLib.file_get_contents(GLib.build_filenamev([GLib.get_user_runtime_dir(), 'ersa-player']));
            const wanted = new TextDecoder().decode(name);
            shown = [...players.keys()].find(player => player._busName === wanted) ?? null;
        } catch {
            // The bar has not named one.
        }
        const started = new Map();
        const watched = new Set();
        let order = 0;
        const pick = () => {
            const all = [...players.keys()];
            for (const player of all) {
                if (!watched.has(player)) {
                    watched.add(player);
                    player.connectObject('changed', pick, this);
                }
                if (player.status !== 'Playing')
                    started.delete(player);
                else if (!started.has(player))
                    started.set(player, ++order);
            }
            const [latest] = all.filter(player => started.has(player))
                .sort((a, b) => started.get(b) - started.get(a));
            shown = latest ?? (all.includes(shown) ? shown : all[0]);
            for (const [player, message] of players)
                message.visible = player === shown;
        };
        // A card is added after GNOME has recorded its player.
        box._notificationBox.connectObject('child-added', pick, this);
        pick();
        this.undo.push(() => {
            box._notificationBox.disconnectObject(this);
            watched.forEach(player => player.disconnectObject(this));
            players.forEach(message => (message.visible = true));
        });
    }

    // What the password card looks like before a key is pressed. Only a
    // picture: a click or a key brings up GNOME's real prompt in its place.
    restingCard() {
        const user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        const card = new St.BoxLayout({style_class: 'ersa-lock-card ersa-lock-resting',
            orientation: Clutter.Orientation.VERTICAL});
        const who = new St.BoxLayout({style_class: 'user-widget horizontal'});
        const avatar = new UserWidget.Avatar(user, {iconSize: 36});
        const name = new St.Label({style_class: 'user-widget-label', y_align: Clutter.ActorAlign.CENTER});
        who.add_child(avatar);
        who.add_child(name);
        card.add_child(who);
        const row = new St.BoxLayout({style_class: 'ersa-lock-row'});
        row.add_child(new St.Label({style_class: 'ersa-lock-field', text: 'Enter password', x_expand: true}));
        row.add_child(new St.Bin({style_class: 'ersa-lock-go',
            child: new St.Icon({gicon: this.icon('arrow'), icon_size: 18, x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER})}));
        card.add_child(row);
        const update = () => {
            name.text = user.get_real_name() || GLib.get_user_name();
            avatar.update();
        };
        user.connectObject('notify::is-loaded', update, 'changed', update, this);
        this.undo.push(() => user.disconnectObject(this));
        update();
        return card;
    }

    // The player's card matches the bar's: the cover runs to the card's edges
    // and the controls use the same icons.
    dressCard(card) {
        if (!card._mediaControls)
            return;
        card._header?.hide();
        card.add_style_class_name('ersa-lock-media');

        // An icon cannot be rounded, so the cover is painted as a background.
        const picture = card._icon;
        const art = new St.Bin({style_class: 'ersa-lock-art'});
        // GNOME shows its own picture again whenever it changes, so it is taken out.
        const row = picture.get_parent();
        row.insert_child_at_index(art, 0);
        row.remove_child(picture);
        row.get_children().forEach(child => (child.y_align = Clutter.ActorAlign.CENTER));
        art.y_align = card._mediaControls.y_align = Clutter.ActorAlign.CENTER;
        const cover = () => {
            const uri = picture.gicon instanceof Gio.FileIcon ? picture.gicon.file.get_uri() : null;
            art.style = uri ? `background-image: url("${uri.replace(/["\\\n]/g, encodeURIComponent)}");` : null;
            art.child = uri ? null : new St.Icon({gicon: this.icon('music-note'), icon_size: 28});
        };
        picture.connectObject('notify::gicon', cover, this);
        cover();

        const names = {'media-skip-backward-symbolic': 'skip-back', 'media-skip-forward-symbolic': 'skip-forward',
            'media-playback-start-symbolic': 'play', 'media-playback-pause-symbolic': 'pause'};
        const buttons = card._mediaControls.get_children();
        buttons[1]?.add_style_class_name('ersa-play');
        const glyphs = buttons.map(button => button.child).filter(glyph => glyph instanceof St.Icon);
        for (const glyph of glyphs) {
            // GNOME names the icon again whenever playback changes.
            const swap = () => {
                const name = names[glyph.icon_name];
                if (name)
                    glyph.gicon = this.icon(name);
            };
            glyph.connectObject('notify::icon-name', swap, this);
            swap();
        }
        buttons.forEach(button => (button.y_align = Clutter.ActorAlign.CENTER));
        this.undo.push(() => {
            picture.disconnectObject(this);
            art.destroy();
            row.insert_child_at_index(picture, 0);
            glyphs.forEach(glyph => glyph.disconnectObject(this));
        });
    }

    icon(name) {
        return new Gio.FileIcon({file: this.dir.get_child('icons').get_child(`ersa-${name}-symbolic.svg`)});
    }

    disable() {
        if (this.dialog) {
            this.dialog.disconnectObject(this);
            this.undo.splice(0).reverse().forEach(undo => undo());
        }
        this.dialog = this.undo = null;
    }
}
