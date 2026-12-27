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
install -m 644 scripts/piper-service.py "$data/scripts"
install -m 644 data/systemd/ersa-piper.* "$data/data/systemd"
install -m 755 "$build_dir/release/ersa-search" "$bin/ersa-search.new"
mv -f "$bin/ersa-search.new" "$bin/ersa-search"
python3 - "$bin/ersa-search" "$apps/net.ersa.search.desktop" <<'PY'
from pathlib import Path
import sys
executable, destination = sys.argv[1:]
escaped = executable.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
for name in ("net.ersa.search.desktop", "net.ersa.Intelligence.desktop"):
    entry = (Path("data") / name).read_text()
    Path(destination).with_name(name).write_text(entry.replace("Exec=ersa-search", f'Exec="{escaped}"'))
PY
autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/net.ersa.search.desktop"
if [ ! -e "$autostart" ]; then
    sed 's/^Exec=.*/& --background/' "$apps/net.ersa.search.desktop" > "$autostart"
fi
printf '%s\n' "Ersa Search and Intelligence installed in $bin/ersa-search"
if [ ! -e "${XDG_CONFIG_HOME:-$HOME/.config}/ersa-search/intelligence.disabled" ]; then
    "$data/scripts/setup-intelligence.sh" qwen || printf '%s\n' "Qwen download failed. Retry in Ersa Intelligence."
    "$data/scripts/setup-intelligence.sh" whisper || printf '%s\n' "Whisper download failed. Retry in Ersa Intelligence."
    if [ "${1:-}" != "--without-piper" ]; then
        "$data/scripts/setup-intelligence.sh" piper || printf '%s\n' "Piper setup failed. Retry in Ersa Intelligence."
    fi
fi
if [ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
    "$bin/ersa-search" --background </dev/null >/dev/null 2>&1 &
fi
