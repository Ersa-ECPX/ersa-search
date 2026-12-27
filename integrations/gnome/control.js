// GNOME's control center, restyled like the bar and opened only by the arrow.
// GNOME's own buttons, tiles and sliders are rearranged, so their menus work
// as before, and everything is put back when the extension goes.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {icon} from './icons.js';

export class ControlCenter {
    constructor(arrow) {
        this.arrow = arrow;
        const quickSettings = this.quickSettings = Main.panel.statusArea.quickSettings;
        const {menu} = quickSettings;
        // The status icons only indicate; clicking them does nothing.
        this.reactive = quickSettings.reactive;
        this.canFocus = quickSettings.can_focus;
        quickSettings.reactive = quickSettings.can_focus = false;
        this.sourceActor = menu.sourceActor;
        menu.sourceActor = arrow;
        menu.box.add_style_class_name('ersa-control');

        this.undo = new Map();
        const grid = menu._grid;
        for (const item of grid.get_children())
            this.dress(item);
        // Some tiles, Bluetooth among them, arrive some time after login.
        grid.connectObject('child-added', (_, item) => this.dress(item), this);

        menu.connectObject('open-state-changed', (_, open) => {
            // The panel would highlight the status icons while their menu is open.
            quickSettings.remove_style_pseudo_class('active');
            arrow.child.gicon = icon(open ? 'chevron-down' : 'chevron-up');
        }, this);
    }

    dress(item) {
        // The grid also holds a bare placeholder for the open menu.
        if (!(item instanceof St.Widget) || this.undo.has(item))
            return;
        let undo;
        if (item.has_style_class_name('quick-settings-system-item'))
            undo = this.actionRow(item);
        else if (item instanceof QuickSlider)
            undo = this.bar(item);
        else if (item instanceof QuickMenuToggle)
            undo = this.menuTile(item);
        else if (item instanceof QuickToggle && !item.has_style_class_name('background-apps-quick-toggle'))
            undo = this.tile(item);
        if (!undo)
            return;
        this.undo.set(item, undo);
        item.connectObject('destroy', () => this.undo.delete(item), this);
    }

    // The icon above the name.
    tile(toggle) {
        const box = toggle._box;
        const names = toggle._title.get_parent();
        const before = [box.orientation, names.y_align, names.y_expand];
        box.orientation = Clutter.Orientation.VERTICAL;
        names.y_align = Clutter.ActorAlign.END;
        names.y_expand = true;
        toggle._icon.x_align = Clutter.ActorAlign.START;
        toggle.add_style_class_name('ersa-tile-toggle');
        return () => {
            [box.orientation, names.y_align, names.y_expand] = before;
            toggle._icon.x_align = Clutter.ActorAlign.FILL;
            toggle.remove_style_class_name('ersa-tile-toggle');
        };
    }

    menuTile(item) {
        const untile = this.tile(item._box.get_first_child());
        const arrow = item._menuButton.child;
        const before = arrow.y_align;
        arrow.y_align = Clutter.ActorAlign.START;
        return () => {
            arrow.y_align = before;
            untile();
        };
    }

    // One even row of screenshot, settings, lock and power. The battery leaves
    // the row for a tile of its own, which GNOME shows only if there is one.
    actionRow(item) {
        const row = item.child;
        const before = row.get_children();
        const battery = item.powerToggle;
        const spacers = before.filter(actor => actor !== battery && !(actor instanceof St.Button));
        spacers.forEach(spacer => row.remove_child(spacer));
        row.remove_child(battery);
        const buttons = row.get_children();
        buttons.forEach(button => (button.x_expand = true));
        row.add_style_class_name('ersa-actions-row');

        const menu = this.quickSettings.menu;
        menu._grid.insert_child_above(battery, item);
        menu._grid.layout_manager.child_set_property(menu._grid, battery, 'column-span', 1);
        const unstyle = this.tile(battery);
        const status = () => {
            const {State: state, TimeToEmpty: empty, TimeToFull: full} = battery._proxy;
            const seconds = state === 1 ? full : state === 2 ? empty : 0;
            const time = `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
            battery.subtitle = state === 4 ? 'Charged'
                : !seconds ? 'Battery' : state === 1 ? `${time} to full` : `${time} left`;
        };
        battery.connectObject('notify::title', status, 'notify::mapped', status, this);
        status();

        return () => {
            battery.disconnectObject(this);
            unstyle();
            battery.subtitle = null;
            menu._grid.remove_child(battery);
            buttons.forEach(button => (button.x_expand = false));
            row.remove_style_class_name('ersa-actions-row');
            row.remove_all_children();
            before.forEach(actor => row.add_child(actor));
        };
    }

    // A thick bar filled to the level, with the number beside it. GNOME's slider
    // stays on top, invisible, and takes the drag.
    bar(item) {
        const content = item.child;
        const {slider} = item;
        const sliderBin = slider.get_parent();
        const level = new St.Label({style_class: 'ersa-level', y_align: Clutter.ActorAlign.CENTER});
        level.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        content.insert_child_above(level, sliderBin);
        const fill = new St.DrawingArea({x_expand: true, y_expand: true});
        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
        item.set_child(null);
        stack.add_child(fill);
        stack.add_child(content);
        item.set_child(stack);
        item.add_style_class_name('ersa-bar');

        fill.connect('repaint', area => {
            const [width, height] = area.get_surface_size();
            // Up to where the pointer is on the slider; all of it at the top.
            const [start] = slider.get_transformed_position();
            const [origin] = area.get_transformed_position();
            const value = Math.min(1, slider.value / slider.maximum_value);
            const end = value >= 1 ? width : Math.max(0, start - origin) + slider.width * value;
            const context = area.get_context();
            const radius = 12;
            context.arc(radius, radius, radius, Math.PI, Math.PI * 1.5);
            context.arc(width - radius, radius, radius, Math.PI * 1.5, 0);
            context.arc(width - radius, height - radius, radius, 0, Math.PI / 2);
            context.arc(radius, height - radius, radius, Math.PI / 2, Math.PI);
            context.closePath();
            context.clip();
            const [found, accent] = area.get_theme_node().lookup_color('-ersa-fill', false);
            if (found) {
                context.setSourceRGBA(accent.red / 255, accent.green / 255, accent.blue / 255, accent.alpha / 255);
                context.rectangle(0, 0, end, height);
                context.fill();
            }
            context.$dispose();
        });
        fill.add_style_class_name('ersa-fill');
        const show = () => {
            level.text = `${Math.round(slider.value * 100)}`;
            fill.queue_repaint();
        };
        slider.connectObject('notify::value', show, 'notify::allocation', () => fill.queue_repaint(), this);
        show();

        // Sliders go below the tiles.
        const grid = this.quickSettings.menu._grid;
        this.later(() => grid.set_child_above_sibling(item, null));

        return () => {
            slider.disconnectObject(this);
            item.set_child(null);
            stack.remove_child(content);
            item.set_child(content);
            stack.destroy();
            level.destroy();
            item.remove_style_class_name('ersa-bar');
            // GNOME keeps its sliders right under the row of buttons.
            const system = grid.get_children().find(child =>
                child instanceof St.Widget && child.has_style_class_name('quick-settings-system-item'));
            if (system)
                grid.set_child_above_sibling(item, system);
        };
    }

    // The grid cannot be reordered while it is being walked or added to.
    later(move) {
        this.moves ??= [];
        this.moves.push(move);
        this.idle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this.idle = 0;
            this.moves.splice(0).forEach(queued => queued());
            return GLib.SOURCE_REMOVE;
        });
    }

    toggle() {
        this.quickSettings.menu.toggle();
    }

    destroy() {
        const {menu} = this.quickSettings;
        menu.close();
        menu.disconnectObject(this);
        menu._grid.disconnectObject(this);
        if (this.idle)
            GLib.Source.remove(this.idle);
        // Last dressed first, so that each finds its neighbours as it left them.
        for (const [item, undo] of [...this.undo].reverse()) {
            item.disconnectObject(this);
            undo();
        }
        this.undo.clear();
        menu.box.remove_style_class_name('ersa-control');
        menu.sourceActor = this.sourceActor;
        this.quickSettings.reactive = this.reactive;
        this.quickSettings.can_focus = this.canFocus;
    }
}
