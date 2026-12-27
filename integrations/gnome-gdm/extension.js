// Rearranges GNOME's login screen to match the Ersa lock screen. Signing in is
// left entirely to GNOME: its user list and password prompt are only moved and
// restyled. Anything unexpected puts the stock screen back.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {LoginDialog} from 'resource:///org/gnome/shell/gdm/loginDialog.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {dressPrompt, makeClock, place, surface} from './common.js';

const COLUMN = 424;
const MARGIN = 32;
const TOP = 48;

export default class ErsaLogin extends Extension {
    enable() {
        this.injections = new InjectionManager();
        this.undo = [];
        const dialog = Main.screenShield?._dialog;
        if (dialog instanceof LoginDialog) {
            this.dress(dialog);
            return;
        }
        // The dialog is made after extensions start: dress it as it opens.
        const dress = dialog_ => this.dress(dialog_);
        this.injections.overrideMethod(LoginDialog.prototype, 'open', open => function (...args) {
            dress(this);
            return open.call(this, ...args);
        });
    }

    dress(dialog) {
        if (this.dialog === dialog)
            return;
        try {
            this.restyle(dialog);
        } catch (error) {
            console.error(`Ersa login screen: ${error.message}\n${error.stack}`);
            this.revert();
        }
    }

    restyle(dialog) {
        const parts = ['_userSelectionBox', '_userList', '_authPrompt', '_bannerView',
            '_bottomButtonGroup', '_logoBin'];
        const missing = parts.filter(part => !dialog[part]);
        if (missing.length)
            throw new Error(`this GNOME lacks ${missing.join(', ')}`);
        this.dialog = dialog;
        dialog.connectObject('destroy', () => (this.dialog = null), this);

        const wallpaper = this.wallpaper();
        const shade = new St.Widget({style_class: 'ersa-lock-shade'});
        const {actor: clock, stop} = makeClock(this);
        const behind = [wallpaper, shade].filter(actor => actor);
        behind.forEach((actor, index) => dialog.insert_child_at_index(actor, index));
        dialog.add_child(clock);
        this.undo.push(() => {
            stop();
            behind.forEach(actor => actor.destroy());
            clock.destroy();
        });

        // No distribution logo: the clock and the card are all this screen holds.
        dialog._logoBin.hide();
        this.undo.push(() => dialog._logoBin.show());

        const prompt = dialog._authPrompt;
        const tint = surface();
        dialog._userSelectionBox.style = tint;
        this.undo.push(() => (dialog._userSelectionBox.style = null));
        for (const [actor, name] of [[dialog, 'ersa-lock'], [dialog, 'ersa-login'],
            [prompt, 'ersa-lock-card'], [prompt, 'ersa-lock-live-card'],
            [dialog._userSelectionBox, 'ersa-lock-card'], [dialog._userSelectionBox, 'ersa-users']]) {
            actor.add_style_class_name(name);
            this.undo.push(() => actor.remove_style_class_name(name));
        }
        dressPrompt(prompt, {owner: this, undo: this.undo, tint, icon: name => this.icon(name), back: true});
        const cancel = prompt.cancelButton;
        if (cancel) {
            const arrow = new St.Icon({gicon: this.icon('arrow'), icon_size: 18,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            arrow.set_pivot_point(0.5, 0.5);
            arrow.rotation_angle_z = 180;
            const name = cancel.icon_name;
            cancel.child = arrow;
            this.undo.push(() => (cancel.icon_name = name));
        }

        // GNOME balances the Back button with a spacer of the same width, to
        // centre the field. Here the field and arrow run to the card's edge.
        const spacer = prompt._mainBox?.get_last_child();
        if (spacer && spacer.constructor === Clutter.Actor) {
            spacer.hide();
            this.undo.push(() => spacer.show());
        }

        this.injections.overrideMethod(LoginDialog.prototype, 'vfunc_allocate', stock => function (box) {
            if (this !== dialog) {
                stock.call(this, box);
                return;
            }
            this.set_allocation(box);
            const [width, height] = this.get_theme_node().get_content_box(box).get_size();
            const column = Math.min(COLUMN, width - 2 * MARGIN);
            const x = width - MARGIN - column;
            if (wallpaper)
                place(wallpaper, 0, 0, width, height);
            place(shade, 0, height / 2, width, height / 2);

            for (const card of [prompt, this._userSelectionBox]) {
                if (!card.visible)
                    continue;
                const [, wanted] = card.get_preferred_height(column);
                const tall = Math.min(wanted, height - MARGIN - TOP);
                place(card, x, height - MARGIN - tall, column, tall);
            }

            const [, , clockWidth, clockHeight] = clock.get_preferred_size();
            place(clock, 2 * MARGIN, height - MARGIN - clockHeight, clockWidth, clockHeight);

            const buttons = this._bottomButtonGroup;
            if (buttons.visible) {
                const [, , wide, tall] = buttons.get_preferred_size();
                place(buttons, width - wide, TOP, wide, tall);
            }
            if (this._bannerView.visible) {
                const [, tall] = this._bannerView.get_preferred_height(column);
                place(this._bannerView, (width - column) / 2, TOP, column, Math.min(tall, height / 3));
            }
        });
        dialog.queue_relayout();
    }

    // The greeter has no wallpaper of its own; paint the one set for it.
    wallpaper() {
        const uri = new Gio.Settings({schema_id: 'org.gnome.desktop.background'}).get_string('picture-uri');
        if (!uri || !Gio.File.new_for_uri(uri).query_exists(null))
            return null;
        return new St.Widget({style: `background-size: cover; background-image: url("${
            uri.replace(/["\\\n]/g, encodeURIComponent)}");`});
    }

    icon(name) {
        return new Gio.FileIcon({file: this.dir.get_child('icons').get_child(`ersa-${name}-symbolic.svg`)});
    }

    revert() {
        this.injections.clear();
        const {dialog} = this;
        this.dialog = null;
        if (dialog) {
            dialog.disconnectObject(this);
            dialog._authPrompt.disconnectObject(this);
            this.undo.splice(0).reverse().forEach(undo => undo());
            dialog.queue_relayout();
        }
        this.undo = [];
    }

    disable() {
        this.revert();
        this.injections = this.undo = null;
    }
}
