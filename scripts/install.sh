#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
build_dir="${CARGO_TARGET_DIR:-target}"
cargo build --release --locked --target-dir "$build_dir"
if command -v gnome-extensions >/dev/null; then
    extension="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/search@ersa.dev"
    install -d "$extension"
    install -d "$extension/icons" "$extension/schemas"
    install -m 644 integrations/gnome/metadata.json integrations/gnome/*.js integrations/gnome/stylesheet.css "$extension/"
    install -m 644 integrations/gnome/widget-tasks.py "$extension/"
    install -m 644 integrations/gnome/icons/*.svg "$extension/icons/"
    install -m 644 integrations/gnome/schemas/*.gschema.xml "$extension/schemas/"
    glib-compile-schemas "$extension/schemas"
    theme="${XDG_DATA_HOME:-$HOME/.local/share}/icons/Ersa"
    install -d "$theme"
    cp -r data/icon-theme/Ersa/. "$theme/"
    # The outline set is offered, not switched on; it falls back to Ersa.
    install -d "$theme-Line"
    cp -r data/icon-theme/Ersa-Line/. "$theme-Line/"
    # The lock screen is a separate extension, installed but not switched on.
    lock="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/lock@ersa.dev"
    install -d "$lock/icons"
    install -m 644 integrations/gnome-lock/* "$lock/"
    for name in music-note skip-back play pause skip-forward arrow; do
        install -m 644 "integrations/gnome/icons/ersa-$name-symbolic.svg" "$lock/icons/"
    done
    # GNOME Settings still asks for its old icon name in the title bar.
    settings_icon=/usr/share/icons/hicolor/scalable/apps/org.gnome.Settings.svg
    [ ! -f "$settings_icon" ] || ln -sf "$settings_icon" "$theme/scalable/actions/gnome-control-center.svg"
fi
bin="$HOME/.local/bin"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
data="${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search"
install -d "$bin" "$apps" "${XDG_CONFIG_HOME:-$HOME/.config}/autostart" "$data/scripts" "$data/data/systemd"
install -m 755 scripts/setup-intelligence.sh scripts/setup-piper.sh "$data/scripts"
install -m 644 scripts/piper-service.py scripts/ersa-speech.py scripts/setup-accessibility.py "$data/scripts"
install -m 644 data/systemd/ersa-piper.* "$data/data/systemd"
install -m 755 "$build_dir/release/ersa-search" "$bin/ersa-search.new"
mv -f "$bin/ersa-search.new" "$bin/ersa-search"
share="${XDG_DATA_HOME:-$HOME/.local/share}"
install -d "$share/dbus-1/services" "$share/foundation/pages.d"
# Deck is where Intelligence is set up; without it, it has a window of its own.
# The app was called net.ersa.* before; its old launchers would sit beside the new ones.
rm -f "$apps/net.ersa.search.desktop" "$apps/net.ersa.Intelligence.desktop" \
    "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/net.ersa.search.desktop"
if command -v ersa-deck >/dev/null; then own_window=0; rm -f "$apps/dev.ersa.Intelligence.desktop"; else own_window=1; fi
python3 - "$bin/ersa-search" "$apps" "$share/dbus-1/services" "$own_window" <<'PY'
from pathlib import Path
import sys
executable, apps, services, own_window = sys.argv[1:]
escaped = executable.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
names = ["dev.ersa.search.desktop"] + (["dev.ersa.Intelligence.desktop"] if own_window == "1" else [])
for name in names:
    entry = (Path("data") / name).read_text()
    Path(apps, name).write_text(entry.replace("Exec=ersa-search", f'Exec="{escaped}"'))
name = "org.ersa.Intelligence1.service"
entry = (Path("data") / name).read_text()
Path(services, name).write_text(entry.replace("Exec=ersa-search", f'Exec="{escaped}"'))
PY
install -m 644 data/intelligence.page.json "$share/foundation/pages.d/intelligence.json"
# A running service is an older build; the bus starts the new one when next asked.
pkill -u "$(id -u)" -f "^$bin/ersa-search --service\$" || true
busctl --user call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus ReloadConfig >/dev/null 2>&1 || true
autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/dev.ersa.search.desktop"
if [ ! -e "$autostart" ]; then
    sed 's/^Exec=.*/& --background/' "$apps/dev.ersa.search.desktop" > "$autostart"
fi
printf '%s\n' "Ersa Search and Intelligence installed in $bin/ersa-search"
# Models are not part of the install: they are downloaded when Intelligence is set up.
if [ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
    "$bin/ersa-search" --background </dev/null >/dev/null 2>&1 &
fi
