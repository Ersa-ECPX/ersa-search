import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {showCover, transport} from './media.js';
import {deviceSource} from './widget-devices.js?rev=2';
import {taskSource, completeTask} from './widget-todos.js';

const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;

function open(id) {
    Shell.AppSystem.get_default().lookup_app(id)?.activate();
}

export function clock(host, id, options = {}) {
    const face = host.modules.faces.clockFace(id, options.timezone);
    const {Widget} = host.modules.widgets;
    const widget = new Widget(id, face, {activate: () => open('org.gnome.clocks.desktop')});
    widget.subscribe(['analog', 'midnight', 'daylight'].includes(id) ? host.sources.seconds : host.sources.clock, () => face.queue_repaint());
    return widget;
}

export function weather(host, options = {}) {
    const {WeatherSection} = host.modules.weather;
    const {Widget, SIZE} = host.modules.widgets;
    const section = new WeatherSection(host.settings, () => {}, 'desktop-weather', options.location);
    const widget = new Widget('weather', section.actor, {
        activate: () => section.actor.emit('clicked', 1),
        resize: (width, height) => {
            section.icon.icon_size = height > SIZE ? 84 : 40;
            section.temperature.set_style('font-size: ' + (height > SIZE ? 78 : 42) + 'px;');
        },
    });
    widget.actor.connect('destroy', () => section.destroy());
    section.update();
    return widget;
}

function calendarCard(host, kind, options) {
    const {Widget} = host.modules.widgets;
    const face = host.modules.faces.calendarFace(kind);
    const widget = new Widget(kind, face, {activate: () => open('org.gnome.Calendar.desktop')});
    widget.subscribe(host.sources.events, ({events}) => {
        const selected = options.calendar
            ? events.filter(event => event.id?.split('\n')[0] === options.calendar)
            : events;
        face.updateEvents(selected);
        const upcoming = selected.filter(event => event.end > Date.now())
            .sort((a, b) => a.date - b.date).slice(0, 3);
        const description = upcoming.map(event => event.summary).join(', ');
        widget.actor.accessible_name = (kind === 'events' ? 'Up next' : 'Calendar') +
            (description ? ': ' + description : '');
    });
    return widget;
}

export function agenda(host, options = {}) {
    return calendarCard(host, 'events', options);
}

export function music(host, options = {}) {
    const {Widget, label, SIZE} = host.modules.widgets;
    const state = {};
    const box = new St.Widget({layout_manager: new Clutter.BinLayout()});
    state.cover = new St.Bin({style_class: 'ersa-cover', y_align: center, x_expand: true, y_expand: true});
    state.note = new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 32, x_align: center});
    state.cover.child = state.note;
    box.add_child(state.cover);
    const shade = new St.Widget({style_class: 'ersa-music-shade', x_expand: true, y_expand: true});
    box.add_child(shade);
    const footer = new St.BoxLayout({orientation: vertical, style_class: 'ersa-music-footer',
        x_expand: true, y_expand: true});
    const panel = new St.BoxLayout({style_class: 'ersa-music-panel',
        orientation: vertical, x_expand: true, y_expand: true});
    box.add_child(footer);
    footer.add_child(panel);
    const slider = new Slider(0);
    slider.accessible_name = 'Playback position';
    slider.visible = false;
    slider.x_expand = true;
    slider.add_style_class_name('ersa-music-slider');
    footer.add_child(slider);
    const info = new St.BoxLayout({orientation: vertical, x_expand: true, y_align: center});
    state.song = label('ersa-song');
    state.artist = label('ersa-caption');
    info.add_child(state.song);
    info.add_child(state.artist);
    panel.add_child(info);
    const bar = new St.BoxLayout({style_class: 'ersa-player', y_align: center});
    state.controls = [
        transport(bar, 'skip-back', 'Previous', 'side', () => state.player?.previous()),
        transport(bar, 'play', 'Play or pause', 'main', () => state.player?.playPause()),
        transport(bar, 'skip-forward', 'Next', 'side', () => state.player?.next()),
    ];
    state.controls[0].child.icon_name = 'media-skip-backward-symbolic';
    state.controls[2].child.icon_name = 'media-skip-forward-symbolic';
    panel.add_child(bar);
    const widget = new Widget('music', box, {
        activate: pressed => {
            const control = state.controls.find(button => button === pressed || button.contains(pressed));
            if (control)
                control.emit('clicked', 1);
            else
                state.player?.raise();
        },
        resize: (width, height) => {
            const large = height > SIZE;
            const wide = width > height;
            const layout = wide ? 'wide' : large ? 'large' : 'compact';
            box.set_style_class_name('ersa-music-' + layout);
            const edge = wide ? SIZE - 32 : width - 2;
            state.cover.set_size(edge, edge);
            state.cover.x_align = wide ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL;
            shade.visible = !wide;
            shade.height = large ? 196 : -1;
            shade.y_align = large ? Clutter.ActorAlign.END : Clutter.ActorAlign.FILL;
            panel.orientation = large ? Clutter.Orientation.HORIZONTAL : vertical;
            footer.y_align = wide ? center : Clutter.ActorAlign.END;
            footer.x_align = wide ? Clutter.ActorAlign.END : Clutter.ActorAlign.FILL;
            footer.width = wide ? width - SIZE - 2 : -1;
            bar.x_align = wide ? Clutter.ActorAlign.START : center;
            state.note.y_align = wide ? center : Clutter.ActorAlign.START;
            state.note.margin_top = wide ? 0 : 16;
        },
    });
    widget.interactive = [slider];
    const playerInterface = 'org.mpris.MediaPlayer2.Player';
    const cancel = new Gio.Cancellable();
    let pending = false;
    let updating = false;
    let dragging = false;
    let track = null;
    let timer = null;
    const call = (player, iface, method, params, callback) => {
        Gio.DBus.session.call(player._busName, '/org/mpris/MediaPlayer2', iface, method, params,
            null, Gio.DBusCallFlags.NONE, 3000, cancel, (bus, result) => {
                let reply;
                try {
                    reply = bus.call_finish(result).recursiveUnpack();
                } catch (error) {
                    if (!cancel.is_cancelled())
                        console.debug('Ersa widget player: ' + error.message);
                }
                if (!cancel.is_cancelled())
                    callback?.(reply);
            });
    };
    const poll = () => {
        const player = state.player;
        if (!player || pending || options.preview)
            return;
        pending = true;
        call(player, 'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', [playerInterface]), reply => {
            pending = false;
            if (player !== state.player)
                return;
            const props = reply?.[0];
            const length = Number(props?.Metadata?.['mpris:length']);
            const id = props?.Metadata?.['mpris:trackid'];
            track = props?.CanSeek && length > 0 && id?.startsWith('/') ? {id, length} : null;
            slider.visible = !!track;
            if (track && !dragging) {
                updating = true;
                slider.value = Math.max(0, Math.min(1, Number(props.Position ?? 0) / length));
                updating = false;
            }
        });
    };
    const seek = () => {
        if (!updating && !dragging && track && state.player)
            call(state.player, playerInterface, 'SetPosition',
                new GLib.Variant('(ox)', [track.id, Math.round(slider.value * track.length)]));
    };
    slider.connect('drag-begin', () => { dragging = true; });
    slider.connect('drag-end', () => {
        dragging = false;
        seek();
    });
    slider.connect('notify::value', seek);
    widget.actor.connect('destroy', () => {
        cancel.cancel();
        if (timer)
            GLib.source_remove(timer);
    });
    const source = options.player ? host.sources.players : host.sources.music;
    widget.subscribe(source, value => {
        const player = options.player ? value.find(item => item._busName === options.player) : value;
        if (state.player !== player) {
            slider.visible = false;
            track = null;
        }
        state.player = player;
        if (player && !timer && !options.preview) {
            timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                poll();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!player && timer) {
            GLib.source_remove(timer);
            timer = null;
        }
        poll();
        state.song.text = player?.trackTitle || (player ? 'Unknown track' : 'No player');
        if (options.player && !player)
            state.song.text = 'Player offline';
        state.artist.text = player?.trackArtists.join(', ') ?? 'Open a music app';
        state.controls[1].child.icon_name = player?.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        for (const button of state.controls)
            button.opacity = player ? 255 : 90;
        showCover(state.cover, state.note, player);
    });
    return widget;
}

export function calendar(host, options = {}) {
    return calendarCard(host, 'calendar', options);
}

export function battery(host) {
    const {Widget, label, SIZE} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const heading = label('ersa-widget-heading', {text: 'Battery'});
    const charges = new St.BoxLayout({orientation: vertical, y_expand: true});
    box.add_child(heading);
    box.add_child(charges);
    let width = SIZE;
    let height = SIZE;
    let rows = [];
    const draw = () => {
        charges.destroy_all_children();
        const limit = height > SIZE ? 5 : 2;
        heading.text = rows.length > limit ? 'Battery  +' + (rows.length - limit) : 'Battery';
        if (!rows.length) {
            charges.add_child(label('ersa-caption', {text: 'No battery readings', y_expand: true, y_align: center}));
            return;
        }
        for (const item of rows.slice(0, limit)) {
            const row = new St.BoxLayout({orientation: vertical, y_expand: true, y_align: center,
                style_class: 'ersa-widget-charge'});
            const details = new St.BoxLayout({style_class: 'ersa-battery-details'});
            const icon = new St.Icon({icon_name: item.icon, icon_size: 16, y_align: center});
            const name = label('ersa-device-name', {text: item.name, x_expand: true, y_align: center});
            const level = label(rows.length === 1 ? 'ersa-battery-level' : 'ersa-device-value',
                {text: item.level + '%', y_align: center});
            details.add_child(icon);
            details.add_child(name);
            if (item.charging)
                details.add_child(new St.Icon({icon_name: 'battery-good-charging-symbolic', icon_size: 16, y_align: center}));
            if (rows.length === 1) {
                row.add_child(level);
                row.add_child(details);
            } else {
                details.add_child(level);
                row.add_child(details);
            }
            const track = new St.Widget({style_class: 'ersa-progress-track', width: width - 34, height: 4});
            track.add_child(new St.Widget({style_class: 'ersa-progress-fill', height: 4,
                width: Math.round((width - 34) * item.level / 100)}));
            row.add_child(track);
            row.accessible_name = item.name + ', ' + item.level + '%' + (item.charging ? ', charging' : '');
            charges.add_child(row);
        }
    };
    const widget = new Widget('battery', box, {
        activate: () => open('gnome-power-panel.desktop'),
        resize: (w, h) => {
            width = w;
            height = h;
            draw();
        },
    });
    widget.subscribe(deviceSource(host.sources.battery), value => {
        rows = value.filter(item => item.level !== undefined);
        draw();
    });
    return widget;
}

export function pomodoro(host, options = {}) {
    const {Widget, label, SIZE} = host.modules.widgets;
    const minutes = options.duration ?? 25;
    const {timers} = host.sources;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-pomodoro'});
    const heading = label('ersa-widget-heading');
    const time = label('ersa-widget-time', {y_expand: true, y_align: center});
    const controls = new St.BoxLayout({style_class: 'ersa-pomodoro-controls'});
    const toggle = new St.Button({style_class: 'ersa-gallery-add', x_expand: true});
    const reset = new St.Button({style_class: 'ersa-gallery-toggle', label: 'Reset'});
    controls.add_child(toggle);
    controls.add_child(reset);
    box.add_child(heading);
    box.add_child(time);
    box.add_child(controls);
    const widget = new Widget('pomodoro', box, {
        activate: pressed => {
            if (reset === pressed || reset.contains(pressed))
                timers.reset(options.id);
            else if (toggle === pressed || toggle.contains(pressed))
                timers.toggle(options.id, minutes);
        },
        resize: (width, height) => time.set_style('font-size: ' + (height > SIZE ? 72 : 40) + 'px;'),
    });
    const render = () => {
        const {remaining, running, rest} = timers.state(options.id, minutes);
        heading.text = rest ? 'Break' : options.task || 'Focus';
        time.text = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
        toggle.label = running ? 'Pause' : 'Start';
    };
    if (!options.preview)
        widget.subscribe(timers.changed, render);
    render();
    return widget;
}

export function devices(host) {
    const {Widget, label, SIZE} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const heading = label('ersa-widget-heading', {text: 'Devices'});
    const list = new St.BoxLayout({orientation: vertical, y_expand: true});
    box.add_child(heading);
    box.add_child(list);
    let rows = [];
    let limit = 3;
    let wide = false;
    const render = () => {
        list.destroy_all_children();
        heading.text = rows.length > limit ? 'Devices  +' + (rows.length - limit) : 'Devices';
        if (!rows.length)
            list.add_child(label('ersa-caption', {text: 'No connected devices', y_expand: true, y_align: center}));
        for (const device of rows.slice(0, limit)) {
            const row = new St.BoxLayout({style_class: 'ersa-device-row', y_expand: true});
            row.add_child(new St.Icon({icon_name: device.icon, icon_size: 16, y_align: center}));
            row.add_child(label('ersa-device-name', {text: device.name, x_expand: true, y_align: center}));
            if (wide && device.level !== undefined) {
                const track = new St.Widget({width: 64, height: 4, y_align: center, style_class: 'ersa-progress-track'});
                track.add_child(new St.Widget({width: Math.round(64 * device.level / 100),
                    height: 4, style_class: 'ersa-progress-fill'}));
                row.add_child(track);
            }
            if (device.charging)
                row.add_child(new St.Icon({icon_name: 'battery-good-charging-symbolic', icon_size: 16, y_align: center}));
            const level = device.level === undefined ? '—' : device.level + '%';
            row.add_child(label('ersa-device-value', {text: level, y_align: center}));
            row.accessible_name = device.name + ', ' + (device.level === undefined ? 'Battery unavailable' : level) +
                (device.charging ? ', charging' : '');
            list.add_child(row);
        }
    };
    const widget = new Widget('devices', box, {
        activate: () => open('gnome-power-panel.desktop'),
        resize: (width, height) => {
            wide = width > SIZE;
            limit = height > SIZE ? 7 : 3;
            render();
        },
    });
    widget.subscribe(deviceSource(host.sources.battery), value => {
        rows = value;
        render();
    });
    return widget;
}

export function todos(host, options = {}) {
    const {Widget, label, SIZE} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const heading = label('ersa-widget-heading', {text: 'Todos'});
    const list = new St.BoxLayout({orientation: vertical, y_expand: true});
    box.add_child(heading);
    box.add_child(list);
    const source = taskSource(host, options.taskList);
    let data = {loading: true};
    let limit = 3;
    let wide = false;
    let destroyed = false;
    const pending = new Set();
    const render = () => {
        list.destroy_all_children();
        widget.interactive = [];
        const tasks = data.tasks ?? [];
        const selected = data.lists?.find(item => item.id === options.taskList);
        const title = selected?.name ?? 'Todos';
        heading.text = title + (tasks.length ? '  ' + tasks.length : '');
        if (!tasks.length) {
            let message = 'All caught up';
            if (data.loading)
                message = 'Loading tasks…';
            else if (data.error || data.failed)
                message = 'Tasks unavailable';
            else if (options.taskList && !selected)
                message = 'List unavailable';
            else if (!options.taskList && !data.lists?.some(item => item.dav))
                message = 'Enable tasks in Online Accounts';
            const status = label('ersa-caption', {text: message, y_expand: true, y_align: center});
            status.clutter_text.line_wrap = true;
            list.add_child(status);
        }
        const today = GLib.DateTime.new_now_local().format('%F');
        for (const task of tasks.slice(0, limit)) {
            const row = new St.BoxLayout({style_class: 'ersa-todo-row', y_expand: true});
            const key = JSON.stringify([task.list, task.uid, task.rid]);
            const checked = pending.has(key);
            const mark = new St.Button({style_class: 'ersa-task-check', y_align: center,
                can_focus: task.writable && !options.preview, reactive: task.writable && !checked && !options.preview,
                accessible_name: 'Complete ' + task.title});
            widget.interactive.push(mark);
            if (checked)
                mark.add_style_pseudo_class('checked');
            const title = label('ersa-device-name', {text: task.title, x_expand: true, y_align: center});
            row.add_child(mark);
            row.add_child(title);
            if (wide && task.due) {
                const date = GLib.DateTime.new_from_iso8601(task.due + 'T12:00:00', GLib.TimeZone.new_local());
                row.add_child(label('ersa-caption', {text: task.due === today ? 'Today' : date?.format('%b %-d') ?? '',
                    y_align: center}));
            }
            mark.connect('clicked', async () => {
                if (pending.has(key) || options.preview || !task.writable)
                    return;
                pending.add(key);
                render();
                try {
                    await completeTask(host, task);
                } catch {
                    pending.delete(key);
                    if (!destroyed) {
                        render();
                        heading.text = 'Could not save task';
                    }
                }
            });
            list.add_child(row);
        }
        if (data.failed && tasks.length)
            heading.text = title + ' · Partial';
    };
    const widget = new Widget('todos', box, {
        resize: (width, height) => {
            wide = width > SIZE;
            limit = height > SIZE ? 8 : 3;
            render();
        },
    });
    widget.actor.connect('destroy', () => { destroyed = true; });
    widget.subscribe(source, value => {
        data = value;
        pending.clear();
        render();
    });
    return widget;
}

export function world(host, options = {}) {
    const {Widget, label} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const zones = ['', options.first || 'Asia/Tokyo', options.second || 'Europe/London'];
    const rows = zones.map(zone => {
        const row = new St.BoxLayout({y_expand: true, style_class: 'ersa-world-row'});
        const city = label('ersa-device-name', {x_expand: true, y_align: center,
            text: zone ? zone.split('/').at(-1).replaceAll('_', ' ') : 'Local'});
        const time = label('ersa-world-time', {y_align: center});
        const day = label('ersa-caption', {y_align: center});
        row.add_child(city);
        row.add_child(day);
        row.add_child(time);
        box.add_child(row);
        return {zone: zone && GLib.TimeZone.new_identifier(zone), time, day};
    });
    const widget = new Widget('world', box, {
        size: [2, 1],
        activate: () => open('org.gnome.clocks.desktop'),
        resize: width => {
            for (const row of rows)
                row.day.visible = width > host.modules.widgets.SIZE;
        },
    });
    widget.subscribe(host.sources.clock, now => {
        for (const row of rows) {
            const local = row.zone ? now.to_timezone(row.zone) : now;
            row.time.text = local.format('%H:%M');
            const hour = local.get_hour();
            row.day.text = local.format('%a') + (hour >= 9 && hour < 17 && local.get_day_of_week() <= 5
                ? '  ·  Work hours' : '');
        }
    });
    return widget;
}

export function today(host, options = {}) {
    const {Widget, label} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const heading = label('ersa-widget-heading');
    const eventName = label('ersa-device-name', {y_expand: true, y_align: center});
    const when = label('ersa-caption');
    const free = label('ersa-caption');
    for (const field of [heading, eventName, when, free])
        box.add_child(field);
    const widget = new Widget('today', box, {activate: () => open('org.gnome.Calendar.desktop')});
    widget.subscribe(host.sources.events, ({events}) => {
        const now = new Date();
        const end = new Date(now);
        end.setHours(24, 0, 0, 0);
        const agenda = events.filter(event => event.end > now && event.date < end &&
            (!options.calendar || event.id?.split('\n')[0] === options.calendar)).sort((a, b) => a.date - b.date);
        heading.text = GLib.DateTime.new_now_local().format('%A, %-d %B');
        const event = agenda[0];
        eventName.text = event ? event.summary || 'Untitled event' : 'No more events';
        when.visible = free.visible = !!event;
        if (!event)
            return;
        const minutes = Math.ceil((event.date - now) / 60000);
        when.text = minutes <= 0 ? 'Happening now' : 'Starts in ' + minutes + ' min';
        let until = event.end;
        for (const item of agenda.slice(1)) {
            if (item.date > until)
                break;
            if (item.end > until)
                until = item.end;
        }
        const next = agenda.find(item => item.date > until);
        const gap = Math.max(0, Math.floor(((next?.date ?? end) - until) / 60000));
        free.text = gap ? 'Free afterward for ' + gap + ' min' : 'Booked until midnight';
    });
    return widget;
}

export function countdown(host, options = {}) {
    const {Widget, label} = host.modules.widgets;
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-status-list'});
    const title = label('ersa-widget-heading', {text: options.title || 'New Year'});
    const number = label('ersa-widget-time', {y_expand: true, y_align: center});
    const caption = label('ersa-caption');
    const track = new St.Widget({style_class: 'ersa-progress-track', height: 3, visible: options.progress !== false});
    const bar = new St.Widget({style_class: 'ersa-progress-fill', height: 3});
    track.add_child(bar);
    for (const field of [title, number, caption, track])
        box.add_child(field);
    let width = 134;
    let progress = 0;
    const widget = new Widget('countdown', box, {
        resize: size => {
            width = size - 34;
            bar.width = Math.round(width * progress);
        },
    });
    widget.subscribe(host.sources.clock, now => {
        const target = options.date || String(now.get_year() + 1) + '-01-01';
        const start = options.start || String(now.get_year()) + '-01-01';
        const today = Date.parse(now.format('%F'));
        const days = Math.round((Date.parse(target) - today) / 86400000);
        number.text = days === 0 ? 'Today' : String(Math.abs(days));
        caption.text = days === 0 ? target : (Math.abs(days) === 1 ? 'day' : 'days') + (days > 0 ? ' left' : ' ago');
        progress = Math.max(0, Math.min(1, (today - Date.parse(start)) / Math.max(1, Date.parse(target) - Date.parse(start))));
        bar.width = Math.round(width * progress);
    });
    return widget;
}
