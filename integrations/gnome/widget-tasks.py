"""Read and complete Online Accounts tasks outside the GNOME Shell process."""
import json
import sys

import gi

gi.require_version("ECal", "2.0")
gi.require_version("EDataServer", "1.2")
gi.require_version("ICalGLib", "4.0")
from gi.repository import ECal, EDataServer as EDS, GLib, ICalGLib as ICal


def account_lists(registry):
    sources = {}
    for source in registry.list_enabled(EDS.SOURCE_EXTENSION_TASK_LIST):
        parent = source
        while parent:
            if parent.has_extension(EDS.SOURCE_EXTENSION_GOA):
                sources[source.get_uid()] = source
                break
            parent = registry.ref_source(parent.get_parent()) if parent.get_parent() else None
    return sources


def describe(source):
    backend = source.get_extension(EDS.SOURCE_EXTENSION_TASK_LIST).get_backend_name()
    return {"id": source.get_uid(), "name": source.get_display_name(), "dav": backend == "caldav"}


def connect(source):
    return ECal.Client.connect_sync(source, ECal.ClientSourceType.TASKS, 3, None)


def task_info(component, source, writable):
    due = component.get_due()
    due_date = None
    if due and not due.is_null_time():
        due_date = f"{due.get_year():04d}-{due.get_month():02d}-{due.get_day():02d}"
    recurrence = component.get_recurrenceid()
    rid = recurrence.as_ical_string() if recurrence and not recurrence.is_null_time() else None
    return {
        "list": source.get_uid(), "uid": component.get_uid(), "rid": rid,
        "title": component.get_summary() or "Untitled task", "due": due_date,
        "writable": writable,
    }


def complete(client, uid, rid):
    if client.is_readonly():
        raise ValueError("This task list is read-only.")
    ok, task = client.get_object_sync(uid, rid, None)
    if not ok:
        raise ValueError("The task is no longer available.")
    if task.get_status() == ICal.PropertyStatus.COMPLETED:
        return
    if task.get_status() == ICal.PropertyStatus.CANCELLED:
        raise ValueError("This task was cancelled.")
    task.set_status(ICal.PropertyStatus.COMPLETED)
    for kind in (ICal.PropertyKind.PERCENTCOMPLETE_PROPERTY, ICal.PropertyKind.COMPLETED_PROPERTY):
        prop = task.get_first_property(kind)
        if prop:
            task.remove_property(prop)
    task.add_property(ICal.Property.new_percentcomplete(100))
    task.add_property(ICal.Property.new_completed(ICal.Time.new_current_with_zone(ICal.Timezone.get_utc_timezone())))
    if not client.modify_object_sync(task, ECal.ObjModType.THIS, ECal.OperationFlags.NONE, None):
        raise ValueError("The account could not complete the task.")


def run(request):
    registry = EDS.SourceRegistry.new_sync(None)
    sources = account_lists(registry)
    lists = [describe(source) for source in sources.values()]
    if request["action"] == "lists":
        return {"lists": lists}
    if request["action"] == "complete":
        complete(connect(sources[request["list"]]), request["uid"], request.get("rid"))
        return {"completed": True}
    if request["action"] != "read":
        raise ValueError("Unknown task request.")
    selected = request.get("list")
    tasks = []
    failed = 0
    for item in lists:
        if (selected and item["id"] != selected) or (not selected and not item["dav"]):
            continue
        source = sources[item["id"]]
        try:
            client = connect(source)
            ok, objects = client.get_object_list_sync("(not (is-completed?))", None)
            if not ok:
                failed += 1
                continue
            for task in objects:
                if task.get_status() not in (ICal.PropertyStatus.CANCELLED, ICal.PropertyStatus.COMPLETED):
                    tasks.append(task_info(task, source, not client.is_readonly()))
        except (GLib.Error, ValueError):
            failed += 1
    tasks.sort(key=lambda task: (task["due"] or "9999", task["title"].casefold()))
    return {"tasks": tasks, "lists": lists, "failed": failed}


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.load(sys.stdin))))
    except (GLib.Error, KeyError, ValueError) as error:
        print(json.dumps({"error": str(error)}))
