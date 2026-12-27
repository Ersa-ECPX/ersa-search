#!/usr/bin/env python3
"""Build the "Ersa Line" symbolic icon theme: thin rounded outlines.

The icons are drawn here on a 24px grid. GTK and GNOME Shell recolour fills
only, so picosvg turns every stroke into a filled shape.

Needs picosvg (pip). Usage: build-line-icons.py OUTPUT_THEME_DIR
"""
import sys
from pathlib import Path

from picosvg.svg import SVG


def line(d, width=2):
    return (f'<path d="{d}" fill="none" stroke="#000" stroke-width="{width}" '
            'stroke-linecap="round" stroke-linejoin="round"/>')


def solid(d):
    return f'<path d="{d}" fill="#000"/>'


def circle(x, y, r):
    return f"M{x - r} {y}a{r} {r} 0 1 0 {2 * r} 0a{r} {r} 0 1 0 {-2 * r} 0z"


def box(x, y, w, h, r):
    return (f"M{x + r} {y}h{w - 2 * r}a{r} {r} 0 0 1 {r} {r}v{h - 2 * r}a{r} {r} 0 0 1 {-r} {r}"
            f"h{2 * r - w}a{r} {r} 0 0 1 {-r} {-r}v{2 * r - h}a{r} {r} 0 0 1 {r} {-r}z")


SLASH = line("M3 3l18 18")
EYE = line("M2.5 12Q6 5.5 12 5.5T21.5 12Q18 18.5 12 18.5T2.5 12z") + line(circle(12, 12, 3))
# Arcs from the outside in; the innermost stands where a dot would.
WIFI = ["M2 9.5a15 15 0 0 1 20 0", "M5.5 13.5a10 10 0 0 1 13 0", "M9 17.5a5 5 0 0 1 6 0"]
BARS = ["M4 20v-3", "M9.5 20v-7", "M15 20V9", "M20.5 20V4"]
SPEAKER = line("M3 9h4l5-4.5v15L7 15H3z")
WAVES = ["M15.5 9a4.5 4.5 0 0 1 0 6", "M18.5 6.5a8.5 8.5 0 0 1 0 11"]
BLUETOOTH = line("M7 7l10 10-5 4.5v-19L17 7 7 17")
MIC = line(box(9, 3, 6, 11, 3)) + line("M5 11a7 7 0 0 0 14 0M12 18v3")
BELL = line("M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4")
MOON = line("M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z")
GAUGE = line("M4.5 18a9.5 9.5 0 1 1 15 0")
LEAF = line("M5 19c0-9 6-14 15-14 0 10-5 15-12 14M5 19c2-4 5-7 9-9")
SUN = line(circle(12, 12, 4)) + line("M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.8 1.8"
                                     "M17.2 17.2L19 19M19 5l-1.8 1.8M6.8 17.2L5 19")
GEAR = (line(circle(12, 12, 6.5)) + line(circle(12, 12, 2.2)) +
        line("M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1"
             "M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1", 2.4))
LOCK = line(box(5, 10.5, 14, 10, 2)) + line("M8 10.5V8a4 4 0 0 1 8 0v2.5")
MONITOR = line(box(3, 4, 18, 13, 2)) + line("M8 21h8M12 17v4")
PHONES = line("M4 15v-3a8 8 0 0 1 16 0v3") + line(box(3, 14, 4, 6, 1.5)) + line(box(17, 14, 4, 6, 1.5))


def wifi(level):
    """The first `level` arcs from the inside at full strength, the rest faint."""
    faint = len(WIFI) - level
    return "".join(f'<g opacity="0.35">{line(d)}</g>' if i < faint else line(d) for i, d in enumerate(WIFI))


def bars(level):
    return "".join(line(d, 2.5) if i < level else f'<g opacity="0.35">{line(d, 2.5)}</g>'
                   for i, d in enumerate(BARS))


def battery(percent, charging=False):
    shape = line(box(2, 7, 18, 10, 3)) + line("M22.5 10.5v3")
    if charging:
        return shape + solid("M12 8.5L7.5 13h3l-.8 2.8L14.5 11h-3z")
    width = round(12 * percent / 100, 2)
    return shape + (solid(box(5, 10, width, 4, min(1, width / 2))) if width >= 1 else "")


ICONS = {
    "view-reveal": EYE,
    "view-conceal": EYE + SLASH,
    "network-wireless": wifi(3),
    "network-wireless-signal-excellent": wifi(3),
    "network-wireless-signal-good": wifi(3),
    "network-wireless-signal-ok": wifi(2),
    "network-wireless-signal-weak": wifi(1),
    "network-wireless-signal-none": wifi(0),
    "network-wireless-acquiring": wifi(1),
    "network-wireless-offline": wifi(3) + SLASH,
    "network-wireless-disabled": wifi(3) + SLASH,
    "network-wired": line(box(4, 4, 16, 16, 3)) + line("M9 14v2M12 14v2M15 14v2M8 8h8v3H8z"),
    "network-vpn": line("M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"),
    "network-cellular": bars(4),
    "network-cellular-signal-excellent": bars(4),
    "network-cellular-signal-good": bars(3),
    "network-cellular-signal-ok": bars(2),
    "network-cellular-signal-weak": bars(1),
    "network-cellular-signal-none": bars(0),
    "network-cellular-connected": bars(4),
    "network-cellular-disabled": bars(4) + SLASH,
    "network-cellular-offline": bars(4) + SLASH,
    "bluetooth": BLUETOOTH,
    "bluetooth-active": BLUETOOTH,
    "bluetooth-disconnected": BLUETOOTH,
    "bluetooth-disabled": BLUETOOTH + SLASH,
    "audio-volume-high": SPEAKER + "".join(map(line, WAVES)),
    "audio-volume-medium": SPEAKER + line(WAVES[0]),
    "audio-volume-low": SPEAKER,
    "audio-volume-muted": SPEAKER + line("M16 9.5l5 5M21 9.5l-5 5"),
    "audio-headphones": PHONES,
    "audio-headset": PHONES,
    "audio-input-microphone": MIC,
    "microphone-sensitivity-high": MIC,
    "microphone-sensitivity-medium": MIC,
    "microphone-sensitivity-low": MIC,
    "microphone-sensitivity-muted": MIC + SLASH,
    "display-brightness": SUN,
    "keyboard-brightness": line(box(2.5, 11, 19, 9, 2)) + line("M8 16.5h8M12 3v3M5 5l2 2M19 5l-2 2"),
    "night-light": MOON,
    "weather-clear-night": MOON,
    "dark-mode": line(circle(12, 12, 9)) + solid("M12 3a9 9 0 0 1 0 18z"),
    "notifications": BELL,
    "preferences-system-notifications": BELL,
    "notifications-disabled": BELL + SLASH,
    "power-profile-performance": GAUGE + line("M12 14.5l4.500-5"),
    "power-profile-balanced": GAUGE + line("M12 14.5V8"),
    "power-profile-power-saver": LEAF,
    "airplane-mode": line("M12 3c1 0 1.500 1 1.500 2v4.500l7.500 4.500v2l-7.500-2.500v4l2.500 2v1.500l-4-1-4 1v-1.500"
                          "l2.500-2v-4L3 16v-2l7.500-4.500V5c0-1 .5-2 1.500-2z", 1.6),
    "screenshooter": line("M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3"
                          "M8 21H5a2 2 0 0 1-2-2v-3") + line(circle(12, 12, 3.5)),
    "emblem-system": GEAR,
    "preferences-system": GEAR,
    "org.gnome.Settings": GEAR,
    "system-lock-screen": LOCK,
    "system-shutdown": line("M12 3v8M7.500 6a8 8 0 1 0 9 0"),
    "system-reboot": line("M20 12a8 8 0 1 1-2.500-5.800M20 3v4h-4"),
    "system-log-out": line("M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"),
    "system-suspend": MOON,
    "system-search": line(circle(10.5, 10.5, 6.5)) + line("M15.500 15.500L21 21"),
    "edit-find": line(circle(10.5, 10.5, 6.5)) + line("M15.500 15.500L21 21"),
    "go-next": line("M9 5l7 7-7 7"),
    "go-previous": line("M15 5l-7 7 7 7"),
    "go-up": line("M5 15l7-7 7 7"),
    "go-down": line("M5 9l7 7 7-7"),
    "pan-end": line("M9 6l6 6-6 6"),
    "pan-start": line("M15 6l-6 6 6 6"),
    "pan-up": line("M6 15l6-6 6 6"),
    "pan-down": line("M6 9l6 6 6-6"),
    "window-close": line("M6 6l12 12M18 6L6 18"),
    "list-add": line("M12 5v14M5 12h14"),
    "object-select": line("M5 12.500l4.500 4.500L19 7"),
    "open-menu": line("M4 7h16M4 12h16M4 17h16"),
    "view-more": line("M5 12h.01M12 12h.01M19 12h.01", 3),
    "view-refresh": line("M20 12a8 8 0 1 1-2.500-5.800M20 3v4h-4"),
    "media-playback-start": line("M7 5l12 7-12 7z"),
    "media-playback-pause": line("M8.500 5v14M15.500 5v14", 3),
    "media-playback-stop": line(box(6, 6, 12, 12, 2)),
    "media-skip-forward": line("M5 6l10 6-10 6zM19 6v12"),
    "media-skip-backward": line("M19 6L9 12l10 6zM5 6v12"),
    "media-playlist-shuffle": line("M3 7h3c5 0 7 10 12 10h3M3 17h3c2 0 3.500-1.500 4.500-3M14 10c1-1.700 2.300-3 4-3h3"
                                   "M18.500 4.500L21 7l-2.500 2.500M18.500 14.500L21 17l-2.500 2.500"),
    "media-playlist-repeat": line("M4 12V9a3 3 0 0 1 3-3h13M17 3l3 3-3 3M20 12v3a3 3 0 0 1-3 3H4M7 21l-3-3 3-3"),
    "computer": MONITOR,
    "video-display": MONITOR,
    "input-keyboard": line(box(2.5, 6, 19, 12, 2)) + line("M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14.500h8"),
    "input-mouse": line(box(6.5, 3, 11, 18, 5.5)) + line("M12 7v4"),
    "phone": line(box(6.5, 2.5, 11, 19, 2.5)) + line("M11 18h2"),
    "camera-photo": line("M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z")
                    + line(circle(12, 13, 3.5)),
    "printer": line("M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3M7 14h10v7H7z"),
    "folder": line("M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
    "user-trash": line("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"),
    "x-office-calendar": line(box(3.5, 5, 17, 15.5, 2.5)) + line("M3.500 10h17M8 3v4M16 3v4"),
    "document-open-recent": line(circle(12, 12, 9)) + line("M12 7v5l3.500 2"),
}
for level in range(0, 101, 10):
    ICONS[f"battery-level-{level}"] = battery(level)
    ICONS[f"battery-level-{level}-charging"] = battery(level, charging=True)
    ICONS[f"battery-level-{level}-plugged-in"] = battery(level, charging=True)
ICONS["battery-level-100-charged"] = battery(100)


def outline(body):
    source = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">{body}</svg>'
    shapes = []
    for shape in SVG.fromstring(source).topicosvg().shapes():
        faint = f' fill-opacity="{shape.opacity:g}"' if shape.opacity < 1 else ""
        shapes.append(f'<path d="{shape.as_path().d}" fill="#2e3436"{faint}/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24">'
            f'{"".join(shapes)}</svg>\n')


def main():
    target = Path(sys.argv[1])
    output = target / "scalable" / "actions"
    output.mkdir(parents=True, exist_ok=True)
    for name, body in ICONS.items():
        (output / f"{name}-symbolic.svg").write_text(outline(body))
    # Settings asks for its old name in the title bar. That name is not recoloured,
    # so this one is a grey that shows on light and dark alike.
    (output / "gnome-control-center.svg").write_text(outline(GEAR).replace("#2e3436", "#9a9996"))
    # Anything not drawn here comes from the filled Ersa set, then Adwaita.
    (target / "index.theme").write_text(
        "[Icon Theme]\nName=Ersa Line\nComment=Ersa outline icons\nInherits=Ersa,Adwaita,hicolor\n"
        "Directories=scalable/actions\n\n[scalable/actions]\nContext=Actions\n"
        "Size=16\nMinSize=8\nMaxSize=512\nType=Scalable\n")
    print(f"{len(ICONS)} icons")


if __name__ == "__main__":
    main()
