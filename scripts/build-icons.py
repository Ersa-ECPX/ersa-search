#!/usr/bin/env python3
"""Build the Ersa symbolic icon theme from the icon sheet (Regular corners).

Styles are the sheet's columns: fill (default) or line.

Needs picosvg (pip), rsvg-convert and tesseract.
Usage: build-icons.py Icons.svg OUTPUT_THEME_DIR [fill|line]
"""
import concurrent.futures
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from picosvg.svg import SVG

NS = "{http://www.w3.org/2000/svg}"
# freedesktop/GNOME name -> label on the sheet (first one present wins)
ALIASES = {
    "network-wireless": "wifi-high",
    "network-wireless-signal-excellent": "wifi-high",
    "network-wireless-signal-good": "wifi-high",
    "network-wireless-signal-ok": "wifi-medium",
    "network-wireless-signal-weak": "wifi-low",
    "network-wireless-signal-none": "wifi-none",
    "network-wireless-offline": "wifi-off",
    "network-wireless-disabled": "wifi-off",
    "network-wireless-no-route": "wifi-problem",
    "network-wired": "ethernet",
    "network-cellular-signal-excellent": "signal-high",
    "network-cellular-signal-ok": "signal-medium",
    "network-cellular-signal-weak": "signal-low",
    "network-cellular-signal-none": "signal-none",
    "bluetooth-active": "bluetooth",
    "bluetooth-disabled": "bluetooth-off",
    "battery-level-100": "battery-full",
    "battery-level-90": "battery-full",
    "battery-level-80": "battery-full",
    "battery-level-70": "battery-medium",
    "battery-level-60": "battery-medium",
    "battery-level-50": "battery-medium",
    "battery-level-40": "battery-medium",
    "battery-level-30": "battery-low",
    "battery-level-20": "battery-low",
    "battery-level-10": "battery-low",
    "battery-level-0": "battery-empty",
    "battery-level-100-charged": "battery-full",
    "battery-level-100-charging": "battery-charging",
    "battery-level-90-charging": "battery-charging",
    "battery-level-80-charging": "battery-charging",
    "battery-level-70-charging": "battery-charging",
    "battery-level-60-charging": "battery-charging",
    "battery-level-50-charging": "battery-charging",
    "battery-level-40-charging": "battery-charging",
    "battery-level-30-charging": "battery-charging",
    "battery-level-20-charging": "battery-charging",
    "battery-level-10-charging": "battery-charging",
    "battery-level-0-charging": "battery-charging",
    "audio-volume-high": "volume-high",
    "audio-volume-medium": "volume-low volume",
    "audio-volume-low": "volume-low",
    "audio-volume-muted": "volume-off volume-close",
    "audio-headphones": "headphones",
    "audio-input-microphone": "microphone",
    "microphone-sensitivity-high": "microphone",
    "microphone-sensitivity-muted": "microphone-off",
    "media-playback-start": "play",
    "media-playback-pause": "pause",
    "media-skip-backward": "skip-back",
    "media-skip-forward": "skip-forward",
    "emblem-music": "music-note",
    "audio-x-generic": "music-note",
    "system-search": "search",
    "edit-find": "search",
    "pan-up": "chevron-up",
    "pan-down": "chevron-down",
    "pan-start": "chevron-left",
    "pan-end": "chevron-right",
    "go-up": "arrow-up",
    "emblem-system": "settings",
    "preferences-system": "settings",
    "system-shutdown": "power",
    "system-lock-screen": "lock",
    "display-brightness": "sun",
    "input-keyboard": "keyboard",
    "input-mouse": "mouse",
    "video-display": "monitor",
    "airplane-mode": "plane",
    "user-trash": "trash",
    "user-trash-full": "trash-full",
    "folder": "folder",
    "folder-open": "folder-open",
    "folder-download": "folder-download",
    "camera-photo": "camera",
    "printer": "printer",
    "view-refresh": "reload",
}


def ocr(job):
    index, d, card_x, card_y = job
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="2496" height="288" '
           f'viewBox="{card_x} {card_y + 208} 312 36">'
           f'<rect x="{card_x}" y="{card_y + 208}" width="312" height="36" fill="white"/>'
           f'<path d="{d}" fill="black"/></svg>')
    png = subprocess.run(["rsvg-convert"], input=svg.encode(), capture_output=True, check=True).stdout
    text = subprocess.run(["tesseract", "stdin", "stdout", "--psm", "7", "-l", "eng"], input=png,
                          capture_output=True, check=True, env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    return index, re.sub(r"[^a-z0-9]+", "-", text.stdout.decode().lower()).strip("-")


def outline(paths, box_x, box_y):
    body = "".join(
        "<path " + " ".join(f'{k}="{v}"' for k, v in p.attrib.items()) + "/>" for p in paths)
    source = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box_x} {box_y} 24 24" fill="none">'
              f"{body}</svg>")
    pico = SVG.fromstring(source).topicosvg()
    shapes = "".join(f'<path d="{shape.as_path().d}" fill="#2e3436"/>' for shape in pico.shapes())
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" '
            f'viewBox="{box_x} {box_y} 24 24">{shapes}</svg>\n')


def main():
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    column = {"line": 0, "fill": 3}[sys.argv[3] if len(sys.argv) > 3 else "fill"]
    cards = []
    for group in ET.parse(source).getroot():
        children = list(group)
        if group.tag != NS + "g" or len(children) < 19 or children[0].tag != NS + "rect":
            continue
        cards.append((float(children[0].get("x")), float(children[0].get("y")), children))

    jobs = [(i, c[-1].get("d"), x, y) for i, (x, y, c) in enumerate(cards)]
    with concurrent.futures.ThreadPoolExecutor(os.cpu_count()) as pool:
        names = dict(pool.map(ocr, jobs))

    output = target / "scalable" / "actions"
    output.mkdir(parents=True, exist_ok=True)
    built, failed = {}, []
    for index, (x, y, children) in enumerate(cards):
        name = names[index] or f"unnamed-{index}"
        while name in built:
            name += "-alt"
        # A solid magnifier reads as a blob, so search always keeps the outline.
        box_x, box_y = x + 32 + 56 * (0 if name == "search" else column), y + 32
        first = []
        for path in children[3:-1]:
            start = re.match(r"M\s*(-?[\d.]+)[ ,](-?[\d.]+)", path.get("d", ""))
            if start and box_x - 4 <= float(start[1]) <= box_x + 28 and box_y - 4 <= float(start[2]) <= box_y + 28:
                first.append(path)
        try:
            built[name] = outline(first, box_x, box_y)
        except Exception as error:  # report every icon that could not be converted
            failed.append((name, str(error)))
            continue
        (output / f"ersa-{name}-symbolic.svg").write_text(built[name])

    missing = []
    for icon, labels in ALIASES.items():
        label = next((label for label in labels.split() if label in built), None)
        if label:
            (output / f"{icon}-symbolic.svg").write_text(built[label])
        else:
            missing.append(icon)
    (target / "index.theme").write_text(
        "[Icon Theme]\nName=Ersa\nComment=Ersa symbolic icons\nInherits=Adwaita,hicolor\n"
        "Directories=scalable/actions\n\n[scalable/actions]\nContext=Actions\n"
        "Size=16\nMinSize=8\nMaxSize=512\nType=Scalable\n")
    (target / "names.txt").write_text("".join(f"{name}\n" for name in sorted(built)))
    print(f"{len(cards)} cards, {len(built)} icons, {len(failed)} failed, unmapped aliases: {missing}")
    for name, error in failed[:5]:
        print("failed", name, error)


if __name__ == "__main__":
    main()
