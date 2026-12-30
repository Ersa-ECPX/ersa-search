import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import UPowerGlib from 'gi://UPowerGlib';
import {WidgetSource} from './widget-registry.js';

const kinds = new Map([
    [UPowerGlib.DeviceKind.MOUSE, ['Mouse', 'input-mouse-symbolic']],
    [UPowerGlib.DeviceKind.KEYBOARD, ['Keyboard', 'input-keyboard-symbolic']],
    [UPowerGlib.DeviceKind.PHONE, ['Phone', 'phone-symbolic']],
    [UPowerGlib.DeviceKind.HEADSET, ['Headset', 'audio-headphones-symbolic']],
    [UPowerGlib.DeviceKind.HEADPHONES, ['Headphones', 'audio-headphones-symbolic']],
    [UPowerGlib.DeviceKind.TABLET, ['Tablet', 'computer-symbolic']],
    [UPowerGlib.DeviceKind.GAMING_INPUT, ['Controller', 'input-gaming-symbolic']],
    [UPowerGlib.DeviceKind.WEARABLE, ['Wearable', 'watch-symbolic']],
    [UPowerGlib.DeviceKind.BLUETOOTH_GENERIC, ['Bluetooth', 'bluetooth-symbolic']],
]);

function address(value) {
    const key = value?.replace(/[:-]/g, '').toLowerCase();
    return /^[a-f0-9]{12}$/.test(key) ? key : '';
}

function bluetoothType(icon, name) {
    if (/earbuds|airpods|buds|earphones/i.test(name))
        return ['Earbuds', 'audio-headphones-symbolic'];
    const match = [...kinds.values()].find(([, symbol]) => symbol === icon + '-symbolic');
    return match ?? ['Bluetooth', 'bluetooth-symbolic'];
}

export function deviceRows(power, bluetooth, mobile) {
    const rows = [];
    for (const device of power) {
        const type = device.display && device.Type === UPowerGlib.DeviceKind.BATTERY
            ? ['Computer', 'computer-symbolic'] : kinds.get(device.Type);
        if (!type || !device.IsPresent)
            continue;
        const [fallback, icon] = type;
        const level = Number.isFinite(device.Percentage) ? Math.round(device.Percentage) : undefined;
        rows.push({name: device.display ? fallback : device.Model || fallback, icon, address: address(device.Serial),
            level, charging: device.State === UPowerGlib.DeviceState.CHARGING});
    }
    for (const item of bluetooth) {
        const key = address(item.address);
        const [fallback, icon] = bluetoothType(item.icon, item.name);
        const name = item.name || fallback;
        const existing = rows.find(row => (key && row.address === key) ||
            (!row.address && row.name.toLowerCase() === name.toLowerCase()));
        if (existing) {
            existing.name = name;
            existing.level = item.level ?? existing.level;
        } else {
            rows.push({name, icon, address: key, level: item.level});
        }
    }
    if (mobile?.phone !== undefined) {
        const existing = rows.find(row => row.icon === 'phone-symbolic' && row.name === mobile.name);
        if (existing)
            existing.level = mobile.phone;
        else
            rows.push({name: mobile.name, icon: 'phone-symbolic', level: mobile.phone});
    }
    return rows;
}

const sources = new WeakMap();

export function deviceSource(battery) {
    if (sources.has(battery))
        return sources.get(battery);
    const source = new WidgetSource(publish => {
        const cancel = new Gio.Cancellable();
        const bus = Gio.DBus.system;
        const service = 'org.freedesktop.UPower';
        const root = '/org/freedesktop/UPower';
        const deviceInterface = service + '.Device';
        const display = root + '/devices/DisplayDevice';
        const signalsBluez = [];
        let power = [];
        let manager;
        let mobile;
        let revision = 0;
        const property = (proxy, key) => proxy?.get_cached_property(key)?.deepUnpack();
        const update = () => {
            const bluetooth = [];
            for (const object of manager?.get_objects() ?? []) {
                const device = object.get_interface('org.bluez.Device1');
                if (!property(device, 'Connected'))
                    continue;
                const battery = object.get_interface('org.bluez.Battery1');
                bluetooth.push({address: property(device, 'Address'), name: property(device, 'Alias'),
                    icon: property(device, 'Icon'), level: property(battery, 'Percentage')});
            }
            publish(deviceRows(power, bluetooth, mobile));
        };
        // Read plain property snapshots. Some GJS/UPower combinations hand
        // out invalid native device wrappers from get_devices2().
        const call = (path, iface, method, args) => new Promise((resolve, reject) => {
            bus.call(service, path, iface, method, args, null, Gio.DBusCallFlags.NONE, 3000, cancel,
                (connection, result) => {
                    try {
                        resolve(connection.call_finish(result).recursiveUnpack()[0]);
                    } catch (error) {
                        reject(error);
                    }
                });
        });
        const refresh = async () => {
            const current = ++revision;
            try {
                const paths = await call(root, service, 'EnumerateDevices', null);
                const snapshots = await Promise.allSettled([display, ...paths].map(async path => {
                    const properties = await call(path, 'org.freedesktop.DBus.Properties', 'GetAll',
                        new GLib.Variant('(s)', [deviceInterface]));
                    return {...properties, display: path === display};
                }));
                if (cancel.is_cancelled() || revision !== current)
                    return;
                power = snapshots.filter(item => item.status === 'fulfilled').map(item => item.value);
                update();
            } catch (error) {
                if (!cancel.is_cancelled())
                    console.debug('Ersa power status: ' + error.message);
            }
        };
        const signals = [
            bus.signal_subscribe(service, service, null, root, null, Gio.DBusSignalFlags.NONE, refresh),
            bus.signal_subscribe(service, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null,
                deviceInterface, Gio.DBusSignalFlags.NONE, refresh),
        ];
        const unsubscribe = battery.subscribe(value => {
            mobile = value;
            update();
        });
        refresh();
        Gio.DBusObjectManagerClient.new_for_bus(Gio.BusType.SYSTEM,
            Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START, 'org.bluez', '/', null, cancel, (_, result) => {
                if (cancel.is_cancelled())
                    return;
                try {
                    manager = Gio.DBusObjectManagerClient.new_for_bus_finish(result);
                    for (const signal of ['object-added', 'object-removed', 'interface-added', 'interface-removed',
                        'interface-proxy-properties-changed'])
                        signalsBluez.push(manager.connect(signal, update));
                    update();
                } catch (error) {
                    console.debug('Ersa device status: ' + error.message);
                }
            });
        return () => {
            cancel.cancel();
            unsubscribe();
            for (const signal of signals)
                bus.signal_unsubscribe(signal);
            for (const signal of signalsBluez)
                manager.disconnect(signal);
        };
    });
    sources.set(battery, source);
    return source;
}
