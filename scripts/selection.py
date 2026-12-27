"""Summarize the focused editable selection through AT-SPI, without a clipboard."""
import os
import sys

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi as A, Gio, GLib


class SelectionError(Exception):
    pass


def focused_field():
    desktop = A.get_desktop(0)
    states = A.StateSet.new([A.StateType.FOCUSED, A.StateType.EDITABLE])
    match = A.CollectionMatchType
    rule = A.MatchRule.new(states, match.ALL, None, match.EMPTY, None, match.EMPTY,
                           None, match.EMPTY, False)
    for index in range(desktop.get_child_count()):
        try:
            app = desktop.get_child_at_index(index)
            if not app or app.get_process_id() == os.getpid():
                continue
            collection = app.get_collection_iface()
            if collection:
                candidates = collection.get_matches(rule, A.CollectionSortOrder.CANONICAL, 2, True)
                if len(candidates) == 1:
                    return candidates[0]
        except (GLib.Error, RuntimeError):
            continue
    raise SelectionError("No accessible editable field is focused.")


def selection(field):
    field.clear_cache()
    state = field.get_state_set()
    if not all(state.contains(s) for s in (A.StateType.FOCUSED, A.StateType.EDITABLE)):
        raise SelectionError("The field lost focus.")
    if state.contains(A.StateType.READ_ONLY) or field.get_role() == A.Role.PASSWORD_TEXT:
        raise SelectionError("This field is protected.")
    attrs = field.get_attributes() or {}
    if attrs.get("text-input-type", "").lower() == "password" or attrs.get("type", "").lower() == "password":
        raise SelectionError("This field is protected.")
    text = field.get_text_iface()
    if not text or not field.get_editable_text_iface() or text.get_n_selections() != 1:
        raise SelectionError("Select one editable passage first.")
    span = A.Text.get_selection(text, 0)
    start, end = span.start_offset, span.end_offset
    if start < 0 or end <= start or end - start > 8192:
        raise SelectionError("Select a passage of up to 8 KiB.")
    value = A.Text.get_text(text, start, end)
    if not value.strip() or len(value.encode()) > 8192:
        raise SelectionError("Select a passage of up to 8 KiB.")
    return start, end, value, text.get_character_count()


def replace(field, snapshot, summary):
    if selection(field) != snapshot:
        raise SelectionError("Selection changed. Summary discarded.")
    start, end, original, length = snapshot
    edit = field.get_editable_text_iface()
    text = field.get_text_iface()
    if not field.get_state_set().contains(A.StateType.MULTI_LINE):
        summary = " ".join(summary.splitlines())
    # Insert first, so a rejected insertion never deletes the selected text.
    if not edit.insert_text(end, summary, len(summary.encode())):
        raise SelectionError("The editor rejected the summary.")
    field.clear_cache()
    inserted = text.get_character_count() - length
    if inserted <= 0 or A.Text.get_text(text, start, end) != original:
        raise SelectionError("The editor changed the selection. Check the text before continuing.")
    actual = A.Text.get_text(text, end, end + inserted)
    if actual != summary or not edit.delete_text(start, end):
        if A.Text.get_text(text, start, end) == original and A.Text.get_text(text, end, end + inserted) == actual:
            edit.delete_text(end, end + inserted)
        raise SelectionError("The editor could not replace the selection.")
    text.set_caret_offset(start + inserted)


def service(method, arguments, reply, timeout):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    return bus.call_sync("org.ersa.Intelligence1", "/org/ersa/Intelligence", "org.ersa.Intelligence1", method,
                         arguments, GLib.VariantType(reply), Gio.DBusCallFlags.NONE, timeout, None).unpack()[0]


def main():
    if not service("GetStatus", None, "(a{sv})", 30_000)["Ready"]:
        raise SelectionError("Set up Ersa Intelligence first.")
    A.set_timeout(1000, 1500)
    if A.init() not in (0, 1):
        raise SelectionError("The desktop accessibility service is unavailable.")
    try:
        field = focused_field()
        snapshot = selection(field)
        summary = service("Transform", GLib.Variant("(ss)", ("summarize", snapshot[2])), "(s)", 720_000)
        replace(field, snapshot, summary)
    finally:
        A.exit()


if __name__ == "__main__":
    try:
        main()
    except (SelectionError, GLib.Error, OSError) as exc:
        print(str(exc) if isinstance(exc, SelectionError) else "The editor could not be reached.", file=sys.stderr)
        sys.exit(1)
