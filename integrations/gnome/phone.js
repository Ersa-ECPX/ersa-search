// A small chip for the connected phone, from ersa-bluetoothd. It opens Ersa
// Dialer, which handles the calls itself.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const NAME = 'org.openersa.Bluetooth';
const PATH = '/org/openersa/Bluetooth';
const DIALER = 'dev.ersa.Dialer.desktop';
// Hands-free audio gateway: what a phone offers and a headset does not.
const GATEWAY = '0000111f-0000-1000-8000-00805f9b34fb';

function isPhone(device) {
    return device.Icon === 'phone' || (device.Class & 0x1f00) === 0x0200 || !!device.UUIDs?.includes(GATEWAY);
}

export class Phone {
    constructor() {
        const center = Clutter.ActorAlign.CENTER;
        const box = new St.BoxLayout({style_class: 'ersa-phone-box'});
        box.add_child(new St.Icon({icon_name: 'phone-symbolic', icon_size: 16, y_align: center}));
        this.name = new St.Label({style_class: 'ersa-phone-name', y_align: center});
        this.name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.battery = new St.Label({style_class: 'ersa-phone-battery', y_align: center});
        box.add_child(this.name);
        box.add_child(this.battery);
        this.actor = new St.Button({style_class: 'ersa-phone', child: box, can_focus: true, visible: false,
            y_align: center});
        this.actor.connect('clicked', () => this.open());

        // The daemon serves the session bus as a user service, the system bus otherwise.
        this.cancellable = new Gio.Cancellable();
        this.buses = new Map();
        this.listeners = new Set();
        this.watches = [Gio.BusType.SESSION, Gio.BusType.SYSTEM].map(type => Gio.bus_watch_name(type, NAME,
            Gio.BusNameWatcherFlags.NONE,
            bus => {
                const subscription = bus.signal_subscribe(NAME, `${NAME}.Manager1`, null, PATH, null,
                    Gio.DBusSignalFlags.NONE, () => this.refresh());
                this.buses.set(type, {bus, subscription});
                this.refresh();
            },
            () => {
                const entry = this.buses.get(type);
                entry?.bus.signal_unsubscribe(entry.subscription);
                this.buses.delete(type);
                this.refresh();
            }));
    }

    refresh() {
        const entry = this.buses.values().next().value;
        if (!entry) {
            this.show(null);
            return;
        }
        entry.bus.call(NAME, PATH, `${NAME}.Manager1`, 'GetDevices', null, null, Gio.DBusCallFlags.NONE, 5000,
            this.cancellable, (bus, result) => {
                let phone;
                try {
                    const [devices] = bus.call_finish(result).recursiveUnpack();
                    phone = Object.values(devices).find(device => device.Connected && isPhone(device));
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.debug(`Ersa phone: ${error.message}`);
                }
                this.show(phone);
            });
    }

    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    show(phone) {
        this.info = phone;
        for (const listener of this.listeners)
            listener(phone);
        this.actor.visible = !!phone;
        if (!phone)
            return;
        const name = phone.Alias || phone.Name || 'Phone';
        const charge = phone.Battery >= 0 ? `${phone.Battery}%` : '';
        this.name.text = name;
        this.battery.text = charge;
        this.battery.visible = !!charge;
        this.actor.accessible_name = `${name} ${charge}, open Ersa Dialer`;
    }

    open() {
        const app = Shell.AppSystem.get_default().lookup_app(DIALER);
        if (app)
            app.activate();
        else
            Main.notify('Ersa Dialer is not installed', 'Install it to call from this computer.');
    }

    destroy() {
        this.cancellable.cancel();
        this.watches.forEach(id => Gio.bus_unwatch_name(id));
        for (const {bus, subscription} of this.buses.values())
            bus.signal_unsubscribe(subscription);
        this.buses.clear();
        this.listeners.clear();
        this.actor.destroy();
    }
}
