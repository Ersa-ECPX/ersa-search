#!/bin/sh
set -eu
data="${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search"
mkdir -p "$data/voices"
# Piper publishes wheels for Python 3.13. Keep its interpreter isolated on
# distributions that ship a newer system Python.
if [ -x "$data/piper/bin/python" ] && "$data/piper/bin/python" -c "import piper_tts" 2>/dev/null; then
    :
elif command -v python3.13 >/dev/null 2>&1; then
    python3.13 -m venv "$data/piper"
    "$data/piper/bin/python" -m pip install 'piper-tts>=1.9,<2'
else
    if command -v uv >/dev/null 2>&1; then
        runner=uv
    else
        python3 -m venv "$data/piper-tools"
        "$data/piper-tools/bin/python" -m pip install uv
        runner="$data/piper-tools/bin/uv"
    fi
    "$runner" venv --python 3.13 --allow-existing "$data/piper"
    "$runner" pip install --python "$data/piper/bin/python" 'piper-tts>=1.9,<2'
fi
if [ ! -f "$data/voices/en_US-lessac-medium.onnx" ] || [ ! -f "$data/voices/en_US-lessac-medium.onnx.json" ]; then
    "$data/piper/bin/python" -m piper_tts.download_voices --data-dir "$data/voices" en_US-lessac-medium
fi
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
install -d "$units"
install -m 644 "$root/scripts/piper-service.py" "$data/piper-service.py"
install -m 644 "$root/data/systemd/ersa-piper.socket" "$units/ersa-piper.socket"
python3 - "$root/data/systemd/ersa-piper.service" "$units/ersa-piper.service" "$data" <<'PY'
from pathlib import Path
import sys
source, destination, data = map(Path, sys.argv[1:])
path = str(data.resolve()).replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%").replace("$", "$$")
destination.write_text(source.read_text().replace("%h/.local/share/ersa-search", path))
PY
systemctl --user daemon-reload
systemctl --user enable --now ersa-piper.socket
systemctl --user stop ersa-piper.service
