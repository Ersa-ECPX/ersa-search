import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {WidgetSource} from './widget-registry.js';
import {parse} from './widgetlang.js';

const API = `<node><interface name="org.ersa.WidgetProvider1">
  <method name="Register">
    <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
    <arg type="s" direction="out"/>
  </method>
  <method name="Publish">
    <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
  </method>
  <method name="Unregister">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
  </method>
</interface></node>`;

function widgetId(app, key) {
    if (!/^(dev\.ersa|org\.ersa|org\.openersa)\.[A-Za-z0-9_.-]+$/.test(app) || !Gio.dbus_is_name(app))
        throw new Error('Use an Ersa application bus name.');
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(key))
        throw new Error('Use a lowercase widget ID.');
    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, app + ':' + key, -1);
    return 'app-' + hash.slice(0, 24);
}

function snapshot(json) {
    if (json.length > 16384)
        throw new Error('Widget data is too large.');
    const spec = parse(JSON.parse(json));
    if (!spec.blocks)
        throw new Error('Application widgets need content blocks.');
    return spec;
}

export class WidgetProviders {
    constructor(settings, registry) {
        this.settings = settings;
        this.registry = registry;
        this.entries = new Map();
        this.cancel = new Gio.Cancellable();
        let saved = {};
        try {
            saved = JSON.parse(settings.get_string('widget-providers'));
        } catch {
            // An empty catalog can be repopulated by the applications.
        }
        for (const record of Object.values(saved ?? {})) {
            try {
                this.install(record.app, record.key, snapshot(JSON.stringify(record.spec)));
            } catch (error) {
                console.warn('Ersa widget provider: ' + error.message);
            }
        }
        this.bus = Gio.DBusExportedObject.wrapJSObject(API, this);
        this.bus.export(Gio.DBus.session, '/org/ersa/WidgetProviders');
    }

    install(app, key, spec) {
        const id = widgetId(app, key);
        const source = new WidgetSource();
        const record = {app, key, spec, source, owner: null};
        source.publish({spec, online: false});
        record.remove = this.registry.register({
            id, title: spec.title, preview: spec,
            create: host => new host.modules.widgets.ProviderWidget(host, source),
        });
        record.watch = Gio.bus_watch_name_on_connection(Gio.DBus.session, app, Gio.BusNameWatcherFlags.NONE,
            (_, unused, owner) => {
                if (record.owner && owner !== record.owner)
                    this.offline(record);
            }, () => this.offline(record));
        this.entries.set(id, record);
        return record;
    }

    offline(record) {
        if (!record.owner)
            return;
        record.owner = null;
        this.save();
        record.source.publish({spec: record.spec, online: false});
    }

    save() {
        const saved = {};
        for (const [id, {app, key, spec}] of this.entries)
            saved[id] = {app, key, spec};
        this.settings.set_string('widget-providers', JSON.stringify(saved));
    }

    // Use the actual sender's unique name, not an application name supplied
    // by the caller, to bind updates to the current owner of the bus name.
    authorize(app, key, invocation, action) {
        const fail = error => invocation.return_dbus_error('org.ersa.WidgetProvider1.Failed', error.message);
        let id;
        try {
            id = widgetId(app, key);
        } catch (error) {
            fail(error);
            return;
        }
        const sender = invocation.get_sender();
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'GetNameOwner', new GLib.Variant('(s)', [app]), null, Gio.DBusCallFlags.NONE, 2000,
            this.cancel, (bus, result) => {
                try {
                    const [owner] = bus.call_finish(result).deepUnpack();
                    if (sender !== owner)
                        throw new Error('The caller does not own this application name.');
                    action(id, owner);
                } catch (error) {
                    fail(error);
                }
            });
    }

    RegisterAsync([app, key, json], invocation) {
        this.authorize(app, key, invocation, (id, owner) => {
            const spec = snapshot(json);
            const record = this.entries.get(id) ?? this.install(app, key, spec);
            record.owner = owner;
            record.spec = spec;
            record.source.publish({spec, online: true});
            this.save();
            invocation.return_value(new GLib.Variant('(s)', [id]));
        });
    }

    PublishAsync([app, key, json], invocation) {
        this.authorize(app, key, invocation, (id, owner) => {
            const record = this.entries.get(id);
            if (record?.owner !== owner)
                throw new Error('Register this widget first.');
            record.spec = snapshot(json);
            record.source.publish({spec: record.spec, online: true});
            invocation.return_value(null);
        });
    }

    UnregisterAsync([app, key], invocation) {
        this.authorize(app, key, invocation, id => {
            const record = this.entries.get(id);
            if (record) {
                Gio.bus_unwatch_name(record.watch);
                record.remove();
                this.entries.delete(id);
                this.save();
            }
            invocation.return_value(null);
        });
    }

    destroy() {
        if ([...this.entries.values()].some(record => record.owner))
            this.save();
        this.cancel.cancel();
        this.bus.unexport();
        for (const record of this.entries.values())
            Gio.bus_unwatch_name(record.watch);
        this.entries.clear();
    }
}
