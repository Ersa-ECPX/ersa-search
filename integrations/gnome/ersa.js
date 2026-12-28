// Ersa Intelligence over the session bus. The service owns the model; nothing
// here runs a program.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const NAME = 'org.ersa.Intelligence1';
const PATH = '/org/ersa/Intelligence';

function call(method, parameters, cancellable, done) {
    // A first answer waits for the model to load.
    Gio.DBus.session.call(NAME, PATH, NAME, method, parameters, null, Gio.DBusCallFlags.NONE, 720000,
        cancellable, done);
}

// Runs one of the text tasks; done gets the answer, or null and why not.
// Nothing is said after the caller cancels.
export function transform(task, text, cancellable, done) {
    call('Transform', new GLib.Variant('(ss)', [task, text]), cancellable, (bus, result) => {
        try {
            const [answer] = bus.call_finish(result).recursiveUnpack();
            done(answer);
        } catch (error) {
            if (cancellable.is_cancelled())
                return;
            const missing = error.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN);
            Gio.DBusError.strip_remote_error(error);
            done(null, missing ? 'Ersa is not installed.' : error.message);
        }
    });
}

// Continues a conversation; done gets the reply and its (title, address)
// sources, or null and why not. Nothing is said after the caller cancels.
export function converse(history, cancellable, done) {
    call('Chat', new GLib.Variant('(a(ss))', [history]), cancellable, (bus, result) => {
        try {
            const [reply, sources] = bus.call_finish(result).recursiveUnpack();
            done(reply, sources);
        } catch (error) {
            if (cancellable.is_cancelled())
                return;
            Gio.DBusError.strip_remote_error(error);
            done(null, [], error.message);
        }
    });
}

// Says who will answer, so that "on this device" is only claimed when true.
export function caption(label, prefix = '') {
    call('GetStatus', null, null, (bus, result) => {
        try {
            const [status] = bus.call_finish(result).recursiveUnpack();
            const where = status.Online ? 'sent to ChatGPT' : 'on this device';
            label.text = prefix ? `${prefix} · ${where}` : where[0].toUpperCase() + where.slice(1);
        } catch {
            label.text = prefix;
        }
    });
}

// Stops the service working on what was asked.
export function cancel(cancellable) {
    if (!cancellable)
        return;
    cancellable.cancel();
    call('Cancel', null, null, null);
}

// Ersa Search keeps this file while Ersa Intelligence is turned off.
const off = () => Gio.File.new_for_path(GLib.build_filenamev(
    [GLib.get_user_config_dir(), 'ersa-search', 'intelligence.disabled']));

export const enabled = () => !off().query_exists(null);

// Calls changed now and whenever it is turned on or off, until cancelled.
export function watchEnabled(changed) {
    const monitor = off().monitor_file(Gio.FileMonitorFlags.NONE, null);
    monitor.connect('changed', () => changed(enabled()));
    changed(enabled());
    return monitor;
}
