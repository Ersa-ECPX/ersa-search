// How far the track has got, drawn behind the media pill: a wash in the bar's
// colour whose leading edge is a small vertical squiggle. It only moves during
// playback.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const FRAME = 50;
const LENGTH = 10;
const SWING = 2;

export class Wave {
    // color() is the bar's tint as [r, g, b].
    constructor(color) {
        this.color = color;
        this.phase = this.position = this.length = this.asked = 0;
        this.actor = new St.DrawingArea({x_expand: true, y_expand: true});
        this.actor.connect('repaint', () => this.draw());
    }

    update(player) {
        if (player !== this.player)
            this.position = this.length = 0;
        this.player = player;
        this.playing = player?.status === 'Playing';
        this.poll();
        if (this.playing && !this.timer) {
            this.then = GLib.get_monotonic_time();
            this.timer = GLib.timeout_add(GLib.PRIORITY_LOW, FRAME, () => this.tick());
        } else if (!this.playing) {
            this.stop();
        }
        this.actor.queue_repaint();
    }

    tick() {
        const now = GLib.get_monotonic_time();
        this.position += now - this.then;
        this.then = now;
        // Players do not announce their position, so it is asked for now and then.
        if (now - this.asked > 1e6)
            this.poll();
        if (this.actor.mapped && St.Settings.get().enable_animations) {
            this.phase = (this.phase + 0.8) % LENGTH;
            this.actor.queue_repaint();
        }
        return GLib.SOURCE_CONTINUE;
    }

    poll() {
        const player = this.player;
        if (!player)
            return;
        this.asked = GLib.get_monotonic_time();
        Gio.DBus.session.call(player._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties',
            'GetAll', new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), null,
            Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    const [state] = bus.call_finish(result).recursiveUnpack();
                    if (player !== this.player)
                        return;
                    this.position = Number(state.Position ?? 0);
                    this.length = Number(state.Metadata?.['mpris:length'] ?? 0);
                    this.actor.queue_repaint();
                } catch (error) {
                    console.debug(`Ersa media: ${error.message}`);
                }
            });
    }

    draw() {
        const context = this.actor.get_context();
        const [width, height] = this.actor.get_surface_size();
        const done = this.length ? width * Math.min(1, this.position / this.length) : 0;
        if (done > 0) {
            // Clipped to the pill's own corners.
            const radius = Math.min(height / 2,
                this.actor.get_parent().get_theme_node().get_border_radius(St.Corner.TOPLEFT));
            context.arc(radius, radius, radius, Math.PI, Math.PI * 1.5);
            context.arc(width - radius, radius, radius, Math.PI * 1.5, 0);
            context.arc(width - radius, height - radius, radius, 0, Math.PI / 2);
            context.arc(radius, height - radius, radius, Math.PI / 2, Math.PI);
            context.closePath();
            context.clip();
            // The tint is dark so that text stays readable; lifted, it shows on the pill.
            const [r, g, b] = (this.color() ?? [120, 120, 130]).map(value => value / 255 * 0.45 + 0.55);
            // The leading edge of the wash is the squiggle, running down the pill.
            const amplitude = this.playing ? SWING : 0;
            const edge = y => done + amplitude * Math.sin((y - this.phase) / LENGTH * Math.PI * 2);
            context.moveTo(0, 0);
            for (let y = 0; y <= height; y++)
                context.lineTo(edge(y), y);
            context.lineTo(0, height);
            context.closePath();
            context.setSourceRGBA(r, g, b, 0.22);
            context.fill();
            context.moveTo(edge(0), 0);
            for (let y = 1; y <= height; y++)
                context.lineTo(edge(y), y);
            context.setSourceRGBA(r, g, b, 0.95);
            context.setLineWidth(1.5);
            context.stroke();
        }
        context.$dispose();
    }

    stop() {
        if (this.timer)
            GLib.Source.remove(this.timer);
        this.timer = 0;
    }

    destroy() {
        this.stop();
        this.player = null;
    }
}
