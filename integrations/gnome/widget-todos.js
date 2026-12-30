import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {WidgetSource} from './widget-registry.js';

const script = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('widget-tasks.py').get_path();

// Isolate EDS's native clients from Shell. Requests travel over stdin, so no
// account names, task IDs or descriptions appear in process arguments.
export async function taskRequest(request, cancellable = null) {
    const child = Gio.Subprocess.new(['python3', script],
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 25, () => {
        child.force_exit();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const output = await new Promise((resolve, reject) => {
            child.communicate_utf8_async(JSON.stringify(request), cancellable, (process, result) => {
                try {
                    const [, stdout] = process.communicate_utf8_finish(result);
                    resolve(stdout);
                } catch (error) {
                    reject(error);
                }
            });
        });
        if (!child.get_successful())
            throw new Error('Task service unavailable');
        const data = JSON.parse(output);
        if (data.error)
            throw new Error(data.error);
        return data;
    } finally {
        GLib.source_remove(timer);
        if (cancellable?.is_cancelled())
            child.force_exit();
    }
}

export function taskSource(host, list = '') {
    host.sources.todos ??= new Map();
    const sources = host.sources.todos;
    if (sources.has(list))
        return sources.get(list);
    const source = new WidgetSource(publish => {
        const cancel = new Gio.Cancellable();
        let loading = false;
        let revision = 0;
        const refresh = async () => {
            if (loading)
                return;
            loading = true;
            const current = revision;
            try {
                const data = await taskRequest({action: 'read', list}, cancel);
                if (!cancel.is_cancelled() && current === revision)
                    publish(data);
            } catch {
                if (!cancel.is_cancelled() && current === revision)
                    publish({error: true});
            } finally {
                loading = false;
                if (current !== revision && !cancel.is_cancelled())
                    refresh();
            }
        };
        source.refresh = () => {
            revision++;
            refresh();
        };
        publish({loading: true});
        refresh();
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            refresh();
            return GLib.SOURCE_CONTINUE;
        });
        return () => {
            cancel.cancel();
            GLib.source_remove(timer);
            sources.delete(list);
        };
    });
    sources.set(list, source);
    return source;
}

export async function completeTask(host, task) {
    await taskRequest({action: 'complete', list: task.list, uid: task.uid, rid: task.rid});
    for (const source of host.sources.todos.values())
        source.refresh();
}
