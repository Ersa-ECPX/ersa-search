import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {taskRequest} from './widget-todos.js';

const vertical = Clutter.Orientation.VERTICAL;

function entry(hint, value = '') {
    return new St.Entry({hint_text: hint, text: value, can_focus: true, x_expand: true,
        style_class: 'ersa-gallery-entry'});
}

function choice(choices, value) {
    const box = new St.BoxLayout({orientation: vertical, style_class: 'ersa-gallery-form'});
    let selected = value;
    for (const [id, name] of choices) {
        const button = new St.Button({style_class: 'ersa-gallery-toggle', label: name, can_focus: true});
        if (id === selected)
            button.add_style_pseudo_class('checked');
        button.connect('clicked', () => {
            for (const child of box.get_children())
                child.remove_style_pseudo_class('checked');
            button.add_style_pseudo_class('checked');
            selected = id;
        });
        box.add_child(button);
    }
    const scroller = new St.ScrollView({style_class: 'ersa-widget-options', child: box});
    return {actor: scroller, value: () => selected};
}

function dialog(host, title, applyText, apply) {
    host.dialog?.destroy();
    const modal = host.dialog = new ModalDialog.ModalDialog();
    const content = new St.BoxLayout({style_class: 'ersa-widget-dialog', orientation: vertical});
    modal.contentLayout.add_child(content);
    content.add_child(new St.Label({text: title, style_class: 'ersa-widget-dialog-title'}));
    const status = new St.Label({style_class: 'ersa-caption'});
    status.clutter_text.line_wrap = true;
    const cancel = new Gio.Cancellable();
    modal.connect('destroy', () => {
        cancel.cancel();
        if (host.dialog === modal)
            host.dialog = null;
    });
    let busy = false;
    const submit = async () => {
        if (busy)
            return;
        busy = true;
        try {
            await apply(cancel);
            if (!cancel.is_cancelled())
                modal.close();
        } catch (error) {
            if (!cancel.is_cancelled())
                status.text = error.message;
        } finally {
            busy = false;
        }
    };
    modal.setButtons([
        {label: 'Cancel', key: Clutter.KEY_Escape, action: () => modal.close()},
        {label: applyText, default: true, action: submit},
    ]);
    return {
        content, cancel, status, modal,
        open() {
            content.add_child(status);
            modal.open();
        },
    };
}

async function calendars(cancel) {
    const {default: EDataServer} = await import('gi://EDataServer?version=1.2');
    const registry = await new Promise((resolve, reject) => {
        EDataServer.SourceRegistry.new(cancel, (_, result) => {
            try {
                resolve(EDataServer.SourceRegistry.new_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    const sources = registry.list_enabled(EDataServer.SOURCE_EXTENSION_CALENDAR);
    return {sources, defaultId: registry.ref_default_calendar()?.get_uid()};
}

function timezonePicker(form, initial) {
    const {content, status, modal} = form;
    const field = entry('Search cities or time zones');
    const selectedLabel = new St.Label({style_class: 'ersa-zone-current'});
    const results = new St.BoxLayout({orientation: vertical, style_class: 'ersa-zone-results'});
    content.add_child(selectedLabel);
    content.add_child(field);
    content.add_child(results);
    modal.setInitialKeyFocus(field);
    const zones = Intl.supportedValuesOf('timeZone');
    const defaults = ['', 'Asia/Tokyo', 'Asia/Kolkata', 'Europe/London', 'America/New_York'];
    const city = zone => zone ? zone.split('/').at(-1).replaceAll('_', ' ') : 'Local time';
    let selected = initial || '';
    const draw = () => {
        const query = field.text.toLowerCase().trim().replaceAll(' ', '_');
        const matches = query ? [...new Set([...defaults, ...zones])].filter(zone =>
            zone.toLowerCase().includes(query) || city(zone).toLowerCase().replaceAll(' ', '_').includes(query))
            : [...new Set([selected, ...defaults])];
        results.destroy_all_children();
        selectedLabel.text = city(selected) + (selected ? '  ·  ' + selected : '');
        status.text = matches.length ? '' : 'No matching city or time zone';
        for (const zone of matches.slice(0, 6)) {
            const row = new St.BoxLayout({style_class: 'ersa-zone-row'});
            const name = new St.Label({text: city(zone), x_expand: true});
            const time = new Intl.DateTimeFormat('en-GB', {timeZone: zone || undefined,
                hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset'}).format(new Date());
            row.add_child(name);
            row.add_child(new St.Label({text: time, style_class: 'ersa-zone-time'}));
            const button = new St.Button({child: row, style_class: 'ersa-zone-choice', can_focus: true});
            if (zone === selected)
                button.add_style_pseudo_class('checked');
            button.connect('clicked', () => {
                selected = zone;
                draw();
            });
            results.add_child(button);
        }
    };
    field.clutter_text.connect('text-changed', draw);
    draw();
    return () => selected;
}

export function editWidget(host, id, definition, options) {
    const key = definition.edit;
    let getValue;
    const form = dialog(host, key === 'timezone' ? 'Time zone' : 'Edit ' + definition.title, 'Save', () => {
        if (!getValue)
            throw new Error('Choose a value first.');
        const value = getValue();
        if (key === 'duration' && value !== options.duration)
            host.sources.timers.reset(id);
        const changes = ['cities', 'countdown', 'focus'].includes(key) ? value : {[key]: value};
        host.saveInstance(id, {...options, kind: definition.id, ...changes});
    });
    const {content, status, cancel} = form;
    if (key === 'timezone') {
        getValue = timezonePicker(form, options.timezone);
    } else if (key === 'cities') {
        const first = entry('First city or time zone', options.first ?? 'Asia/Tokyo');
        const second = entry('Second city or time zone', options.second ?? 'Europe/London');
        content.add_child(first);
        content.add_child(second);
        getValue = () => {
            const resolve = value => {
                const name = value.trim().toLowerCase().replaceAll(' ', '_');
                const zone = ['Asia/Kolkata', ...Intl.supportedValuesOf('timeZone')].find(zone =>
                    zone.toLowerCase() === name || zone.split('/').at(-1).toLowerCase() === name);
                if (!zone)
                    throw new Error('Enter a city or time zone, such as Tokyo or Asia/Tokyo.');
                return zone;
            };
            return {first: resolve(first.text), second: resolve(second.text)};
        };
    } else if (key === 'countdown') {
        const title = entry('Name', options.title ?? 'New Year');
        const date = entry('YYYY-MM-DD', options.date ?? String(new Date().getFullYear() + 1) + '-01-01');
        const progress = new St.Button({label: 'Show progress', toggle_mode: true, checked: options.progress ?? true,
            style_class: 'ersa-gallery-toggle', can_focus: true});
        for (const child of [title, date, progress])
            content.add_child(child);
        getValue = () => {
            const value = date.text.trim();
            const target = GLib.DateTime.new_from_iso8601(value + 'T00:00:00', GLib.TimeZone.new_local());
            if (!target || target.format('%F') !== value || !title.text.trim())
                throw new Error('Enter a name and date in YYYY-MM-DD format.');
            return {title: title.text.trim().slice(0, 40), date: value, progress: progress.checked,
                start: options.date === value ? options.start : GLib.DateTime.new_now_local().format('%F')};
        };
    } else if (key === 'focus') {
        const duration = entry('Focus minutes (1–180)', String(options.duration ?? 25));
        content.add_child(duration);
        status.text = 'Loading tasks…';
        let picker;
        taskRequest({action: 'read'}).then(({tasks}) => {
            if (cancel.is_cancelled())
                return;
            const choices = [['', 'No task'], ...tasks.map(task => [task.title, task.title])];
            picker = choice(choices, options.task ?? '');
            content.insert_child_below(picker.actor, status);
            status.text = '';
        }).catch(() => {
            if (!cancel.is_cancelled())
                status.text = 'Tasks unavailable';
        });
        getValue = () => {
            const minutes = Number(duration.text);
            if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180)
                throw new Error('Enter a whole number from 1 to 180.');
            if (minutes !== (options.duration ?? 25))
                host.sources.timers.reset(id);
            return {duration: minutes, task: picker?.value() ?? options.task ?? ''};
        };
    } else if (key === 'location' || key === 'duration') {
        const hints = {location: 'Default location or New Delhi, India',
            duration: 'Focus minutes (1–180)'};
        const field = entry(hints[key], String(options[key] ?? (key === 'duration' ? 25 : '')));
        content.add_child(field);
        getValue = () => {
            const value = field.text.trim();
            if (key === 'duration') {
                if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 180)
                    throw new Error('Enter a whole number from 1 to 180.');
                return Number(value);
            }
            if (key === 'location' && value)
                return host.modules.weather.findCity(value).name;
            return value;
        };
    } else if (key === 'player') {
        const players = host.sources.players.value ?? [];
        const choices = [['', 'Active player'], ...players.map(player =>
            [player._busName, player.identity || player._busName.split('.')[3]])];
        if (options.player && !choices.some(([value]) => value === options.player))
            choices.push([options.player, 'Offline · ' + options.player.split('.')[3]]);
        const picker = choice(choices, options.player ?? '');
        content.add_child(picker.actor);
        getValue = picker.value;
    } else if (key === 'taskList') {
        status.text = 'Loading task lists…';
        taskRequest({action: 'lists'}, cancel).then(({lists}) => {
            if (cancel.is_cancelled())
                return;
            const choices = [['', 'All DAV lists'], ...lists.map(list => [list.id, list.name])];
            const picker = choice(choices, options.taskList ?? '');
            content.insert_child_below(picker.actor, status);
            getValue = picker.value;
            status.text = lists.length ? '' : 'Enable tasks in Online Accounts.';
        }).catch(() => {
            if (!cancel.is_cancelled())
                status.text = 'Task lists are unavailable.';
        });
    } else if (key === 'calendar') {
        status.text = 'Loading calendars…';
        calendars(cancel).then(({sources}) => {
            if (cancel.is_cancelled())
                return;
            const choices = [['', 'All calendars'], ...sources.map(source =>
                [source.get_uid(), source.get_display_name()])];
            const picker = choice(choices, options.calendar ?? '');
            content.insert_child_below(picker.actor, status);
            getValue = picker.value;
            status.text = '';
        }).catch(error => {
            if (!cancel.is_cancelled())
                status.text = error.message;
        });
    }
    form.open();
}

async function saveEvent(source, title, start, end, cancel) {
    const {default: ECal} = await import('gi://ECal?version=2.0');
    const {default: ICal} = await import('gi://ICalGLib?version=4.0');
    const client = await new Promise((resolve, reject) => {
        ECal.Client.connect(source, ECal.ClientSourceType.EVENTS, 5, cancel, (_, result) => {
            try {
                resolve(ECal.Client.connect_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    if (client.is_readonly())
        throw new Error('This calendar is read-only. Choose another calendar.');
    const event = ICal.Component.new_vevent();
    event.set_summary(title);
    event.set_uid(GLib.uuid_string_random());
    const utc = ICal.Timezone.get_utc_timezone();
    event.set_dtstart(ICal.Time.new_from_timet_with_zone(start, false, utc));
    event.set_dtend(ICal.Time.new_from_timet_with_zone(end, false, utc));
    await new Promise((resolve, reject) => {
        client.create_object(event, ECal.OperationFlags.NONE, cancel, (_, result) => {
            try {
                client.create_object_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function addEvent(host, calendar) {
    const title = entry('Event title');
    const next = GLib.DateTime.new_now_local().add_hours(1);
    const day = entry('YYYY-MM-DD', next.format('%F'));
    const time = entry('HH:MM', next.format('%H:00'));
    const duration = entry('Minutes', '30');
    let sources;
    let picker;
    const form = dialog(host, 'Add Event', 'Create', async cancel => {
        if (!title.text.trim())
            throw new Error('Enter an event title.');
        if (!picker)
            throw new Error('Choose a calendar.');
        const source = sources.find(item => item.get_uid() === picker.value());
        if (!source)
            throw new Error('Choose an available calendar.');
        const dateTime = day.text.trim() + 'T' + time.text.trim();
        const start = GLib.DateTime.new_from_iso8601(dateTime + ':00', GLib.TimeZone.new_local());
        if (!start || start.format('%FT%H:%M') !== dateTime)
            throw new Error('Enter a valid local date and time.');
        const minutes = Number(duration.text);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
            throw new Error('Enter a duration from 1 to 1440 minutes.');
        form.status.text = 'Creating event…';
        await saveEvent(source, title.text.trim(), start.to_unix(), start.add_minutes(minutes).to_unix(), cancel);
    });
    const {content, cancel, status} = form;
    const fields = new St.BoxLayout({style_class: 'ersa-gallery-toggles'});
    for (const item of [day, time, duration])
        fields.add_child(item);
    content.add_child(title);
    content.add_child(fields);
    status.text = 'Loading calendars…';
    calendars(cancel).then(result => {
        if (cancel.is_cancelled())
            return;
        sources = result.sources;
        const choices = sources.map(source => [source.get_uid(), source.get_display_name()]);
        picker = choice(choices, calendar || result.defaultId || choices[0]?.[0]);
        content.insert_child_below(picker.actor, status);
        status.text = choices.length ? '' : 'No calendars available.';
    }).catch(error => {
        if (!cancel.is_cancelled())
            status.text = error.message;
    });
    form.open();
}
