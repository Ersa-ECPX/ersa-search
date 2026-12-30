import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import UPowerGlib from 'gi://UPowerGlib';
import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import {WidgetSource} from './widget-registry.js';

// These sources belong to the extension session. Rebuilding a card never
// creates another MPRIS client or takes ownership of the phone chip.
export function widgetSources(phone) {
    const clock = new WidgetSource(publish => {
        const wall = new GnomeDesktop.WallClock();
        const tick = () => publish(GLib.DateTime.new_now_local());
        const signal = wall.connect('notify::clock', tick);
        tick();
        return () => {
            wall.disconnect(signal);
            wall.run_dispose();
        };
    });

    const seconds = new WidgetSource(publish => {
        publish(GLib.DateTime.new_now_local());
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            publish(GLib.DateTime.new_now_local());
            return GLib.SOURCE_CONTINUE;
        });
        return () => GLib.source_remove(timer);
    });

    const events = new WidgetSource(publish => {
        const calendar = new Calendar.DBusEventSource();
        let begin;
        let end;
        const update = () => {
            if (begin)
                publish({begin, events: calendar.getEvents(begin, end)});
        };
        const signal = calendar.connect('changed', update);
        const unsubscribe = clock.subscribe(() => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (today.getTime() !== begin?.getTime()) {
                begin = today;
                end = new Date(begin);
                end.setDate(end.getDate() + 30);
                calendar.requestRange(begin, end);
            }
            update();
        });
        return () => {
            unsubscribe();
            calendar.disconnect(signal);
            calendar.destroy();
        };
    });

    const battery = new WidgetSource(publish => {
        const power = UPowerGlib.Client.new();
        const device = power.get_display_device();
        const update = () => {
            const charge = device.is_present ? Math.round(device.percentage) : undefined;
            const mobile = phone.info;
            publish({
                battery: charge,
                computer: device.kind === UPowerGlib.DeviceKind.BATTERY ? charge : undefined,
                phone: mobile?.Battery >= 0 ? mobile.Battery : undefined,
                name: mobile?.Alias || mobile?.Name || 'Phone',
            });
        };
        const signals = ['notify::percentage', 'notify::is-present'].map(name => device.connect(name, update));
        const unsubscribe = phone.subscribe(update);
        update();
        return () => {
            unsubscribe();
            for (const signal of signals)
                device.disconnect(signal);
        };
    });

    return {clock, seconds, events, battery, music: new WidgetSource(), players: new WidgetSource()};
}
