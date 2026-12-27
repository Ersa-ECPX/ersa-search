import Clutter from 'gi://Clutter';
import {conceal, reveal, shown} from './motion.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {icon} from './icons.js';

// GNOME Shell's own slider, as in the control center; reports the clicked or dragged fraction.
class Bar {
    constructor(name, changed) {
        this.actor = new Slider(0);
        this.actor.accessible_name = name;
        this.actor.x_expand = true;
        this.actor.connect('notify::value', () => {
            if (!this.updating)
                changed(this.actor.value);
        });
    }

    show(fraction) {
        // The player must not move the handle while it is being dragged.
        if (this.actor._dragging)
            return;
        this.updating = true;
        this.actor.value = Math.max(0, Math.min(1, fraction));
        this.updating = false;
    }
}

function time(microseconds) {
    const seconds = Math.max(0, Math.floor(microseconds / 1e6));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function transport(parent, name, label, styleClass, action) {
    const button = new St.Button({style_class: `ersa-transport ${styleClass}`, accessible_name: label,
        can_focus: true, y_align: Clutter.ActorAlign.CENTER,
        child: new St.Icon({gicon: icon(name), icon_size: 14})});
    button.connect('clicked', action);
    parent.add_child(button);
    return button;
}

// The card that opens above the media pill, as wide as the pill itself.
export class MediaWidget {
    constructor(anchor) {
        this.anchor = anchor;
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(), visible: false,
            reactive: true});
        const card = this.card = new St.BoxLayout({style_class: 'ersa-widget', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true});
        this.actor.add_child(card);

        // The cover is the top of the card, with the title written over it.
        const tile = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this.art = new St.Widget({style_class: 'ersa-art', layout_manager: new Clutter.BinLayout()});
        this.placeholder = new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 64, x_expand: true,
            y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.art.add_child(this.placeholder);
        tile.add_child(this.art);
        const scrim = new St.BoxLayout({style_class: 'ersa-scrim', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END});
        this.title = new St.Label({style_class: 'ersa-title'});
        this.artist = new St.Label({style_class: 'ersa-artist'});
        scrim.add_child(this.title);
        scrim.add_child(this.artist);
        tile.add_child(scrim);
        const corner = new St.Bin({style_class: 'ersa-open', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        const open = new St.BoxLayout();
        transport(open, 'external-link', 'Open player', 'corner', () => {
            this.player?.raise();
            this.close();
        });
        corner.child = open;
        tile.add_child(corner);
        card.add_child(tile);
        const body = new St.BoxLayout({style_class: 'ersa-widget-body', orientation: Clutter.Orientation.VERTICAL});
        card.add_child(body);

        this.slider = new Bar('Position', fraction => this.seek(fraction));
        // The times belong to the seek bar, so they share one row of the card.
        const progress = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        progress.add_child(this.slider.actor);
        const times = new St.BoxLayout({style_class: 'ersa-times'});
        this.elapsed = new St.Label({x_expand: true});
        this.duration = new St.Label();
        times.add_child(this.elapsed);
        times.add_child(this.duration);
        progress.add_child(times);
        body.add_child(progress);

        const controls = new St.BoxLayout({style_class: 'ersa-controls'});
        this.shuffle = transport(controls, 'shuffle', 'Shuffle', 'quiet',
            () => this.set('Shuffle', new GLib.Variant('b', !this.state.Shuffle)));
        transport(controls, 'skip-back', 'Previous', 'side', () => this.player?.previous());
        this.play = transport(controls, 'play', 'Play or pause', 'main', () => this.player?.playPause());
        transport(controls, 'skip-forward', 'Next', 'side', () => this.player?.next());
        // Repeat cycles through off, the whole list and the current track.
        this.repeat = transport(controls, 'repeat', 'Repeat', 'quiet', () => {
            const next = {None: 'Playlist', Playlist: 'Track', Track: 'None'}[this.state.LoopStatus];
            this.set('LoopStatus', new GLib.Variant('s', next ?? 'None'));
        });
        // Equal shares of the width, whichever buttons the player supports.
        for (const button of controls.get_children()) {
            button.x_expand = true;
            button.x_align = Clutter.ActorAlign.CENTER;
        }
        body.add_child(controls);

        this.volumeRow = new St.BoxLayout({style_class: 'ersa-volume'});
        this.volumeRow.add_child(new St.Icon({gicon: icon('volume-high'), icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER}));
        this.volume = new Bar('Player volume',
            fraction => this.set('Volume', new GLib.Variant('d', fraction)));
        this.volumeRow.add_child(this.volume.actor);
        body.add_child(this.volumeRow);
        this.state = {};

        Main.layoutManager.addTopChrome(this.actor);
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
        // Clicks inside application windows never reach the stage.
        global.display.connectObject('notify::focus-window', () => this.close(), this.actor);
    }

    update(player) {
        this.player = player;
        if (!player) {
            this.close();
            return;
        }
        this.title.text = player.trackTitle;
        this.artist.text = player.trackArtists.join(', ');
        this.play.child.gicon = icon(player.status === 'Playing' ? 'pause' : 'play');
        const url = player.trackCoverUrl;
        // A quoted URL in a style: nothing in it may end the string.
        this.art.style = url ? `background-image: url("${url.replace(/["\\\n]/g, encodeURIComponent)}");` : null;
        this.placeholder.visible = !url;
        if (this.actor.visible)
            this.poll();
    }

    toggle() {
        if (shown(this.actor)) {
            this.close();
            return;
        }
        if (!this.player)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        const [x] = this.anchor.get_transformed_position();
        const [, panelY] = Main.layoutManager.panelBox.get_transformed_position();
        const width = Math.round(this.anchor.width);
        this.actor.width = width;
        // Square, less the card's border.
        this.art.set_size(width - 2, width - 2);
        this.actor.set_position(Math.round(Math.min(x, monitor.x + monitor.width - width - 8)), 0);
        // Sit on the bar whatever the height turns out to be once the rows are filled in.
        this.bottom = panelY - 8;
        this.settle();
        reveal(this.actor);
        this.poll();
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this.poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    settle() {
        if (this.bottom)
            this.actor.y = Math.round(this.bottom - this.actor.height);
    }

    close() {
        if (shown(this.actor))
            conceal(this.actor);
        if (this.timer)
            GLib.Source.remove(this.timer);
        this.timer = 0;
    }

    call(iface, method, args, done) {
        Gio.DBus.session.call(this.player._busName, '/org/mpris/MediaPlayer2', iface, method, args,
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    done?.(bus.call_finish(result).recursiveUnpack());
                } catch (error) {
                    console.debug(`Ersa media: ${error.message}`);
                }
            });
    }

    set(name, value) {
        if (!this.player)
            return;
        this.call('org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', ['org.mpris.MediaPlayer2.Player', name, value]), () => this.poll());
    }

    poll() {
        if (!this.player)
            return;
        this.call('org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), ([state]) => this.showState(state));
    }

    showState(state) {
        this.state = state;
        this.length = Number(state.Metadata?.['mpris:length'] ?? 0);
        this.trackId = state.Metadata?.['mpris:trackid'];
        const position = Number(state.Position ?? 0);
        this.slider.show(this.length ? position / this.length : 0);
        this.elapsed.text = time(position);
        this.duration.text = this.length ? time(this.length) : '';
        // Players only expose what they support.
        this.shuffle.visible = state.Shuffle !== undefined;
        this.repeat.visible = state.LoopStatus !== undefined;
        this.volumeRow.visible = state.Volume !== undefined;
        this.shuffle.checked = !!state.Shuffle;
        this.repeat.checked = !!state.LoopStatus && state.LoopStatus !== 'None';
        this.repeat.child.gicon = icon(state.LoopStatus === 'Track' ? 'repeat-one' : 'repeat');
        this.volume.show(state.Volume ?? 0);
    }

    seek(fraction) {
        if (!this.length || !this.trackId?.startsWith('/'))
            return;
        this.call('org.mpris.MediaPlayer2.Player', 'SetPosition',
            new GLib.Variant('(ox)', [this.trackId, Math.round(fraction * this.length)]));
    }

    destroy() {
        this.close();
        global.stage.disconnectObject(this.actor);
        global.display.disconnectObject(this.actor);
        this.actor.destroy();
        this.player = null;
    }
}
