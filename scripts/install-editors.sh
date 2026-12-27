#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
data="${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search"
bin="$HOME/.local/bin"
if command -v kate >/dev/null && command -v cmake >/dev/null; then
    cmake -S integrations/kate -B target/kate -DCMAKE_BUILD_TYPE=Release
    cmake --build target/kate -j 2
    install -d "$data/qt/plugins/kf6/ktexteditor" "$bin"
    install -m 755 target/kate/ersasummary.so "$data/qt/plugins/kf6/ktexteditor/"
    cat > "$bin/ersa-kate" <<'KATE'
#!/bin/sh
plugins="${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search/qt/plugins"
export QT_PLUGIN_PATH="$plugins${QT_PLUGIN_PATH:+:$QT_PLUGIN_PATH}"
exec kate --new "$@"
KATE
    chmod +x "$bin/ersa-kate"
    printf '%s\n' 'Open ersa-kate and enable Ersa Intelligence in Settings → Configure Kate → Plugins.'
fi
if command -v code >/dev/null; then
    python3 integrations/vscode/package.py
    code --install-extension target/ersa-intelligence.vsix --force
fi
