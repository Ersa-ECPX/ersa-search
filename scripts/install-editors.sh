#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if command -v code >/dev/null; then
    python3 integrations/vscode/package.py
    code --install-extension target/ersa-intelligence.vsix --force
fi
