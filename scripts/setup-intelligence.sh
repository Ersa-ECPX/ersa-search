#!/bin/sh
set -eu
data="${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search"
config="${XDG_CONFIG_HOME:-$HOME/.config}/ersa-search"
mkdir -p "$data" "$config"
export PATH="$HOME/.local/bin:$PATH"
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
case "${1:-all}" in
    disable)
        if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/ersa-piper.socket" ]; then
            systemctl --user disable --now ersa-piper.socket
            systemctl --user stop ersa-piper.service
        fi
        exit 0 ;;
    enable)
        if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/ersa-piper.socket" ]; then
            systemctl --user enable --now ersa-piper.socket
        fi
        exit 0 ;;
esac
if [ -e "$config/intelligence.disabled" ]; then
    exit 0
fi
case "${1:-all}" in
    qwen|all)
        if [ -f "$config/model" ]; then
            selected=$(cat "$config/model")
            case "$selected" in
                file:*) exit 0 ;;
                hf:*) 
                    if [ -f "$config/removed/${selected#hf:}" ]; then exit 0; fi
                    llama download -hf "${selected#hf:}" --no-mmproj; exit 0 ;;
            esac
        fi
        if [ -f "$config/removed/Qwen/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M" ]; then exit 0; fi
        hub="${HF_HUB_CACHE:-${HF_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/huggingface}/hub}"
        for cached in "$hub"/models--Qwen--Qwen2.5-1.5B-Instruct-GGUF/snapshots/*/qwen2.5-1.5b-instruct-q4_k_m.gguf; do
            if [ -f "$cached" ]; then exit 0; fi
        done
        if [ ! -f "${ERSA_MODEL:-$data/qwen2.5-1.5b-instruct-q4_k_m.gguf}" ]; then
            llama download -hf Qwen/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M
        fi ;;
esac
case "${1:-all}" in
    whisper|all)
        if [ ! -f "${ERSA_WHISPER_MODEL:-$data/ggml-base.en.bin}" ] && [ ! -f "$HOME/Dev/whisper.cpp/models/ggml-base.en.bin" ]; then
            curl -q -fL --retry 2 -C - -o "$data/ggml-base.en.bin.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
            mv "$data/ggml-base.en.bin.part" "$data/ggml-base.en.bin"
        fi ;;
esac
case "${1:-all}" in
    piper|all) "$root/scripts/setup-piper.sh" ;;
esac
