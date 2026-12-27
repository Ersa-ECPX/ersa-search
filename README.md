# Ersa Search

A compact Rust launcher for KDE Plasma and GNOME, built with GTK4 and libadwaita.
It provides application search, file search, quick session controls, and a global
shortcut when the desktop's XDG Global Shortcuts portal is available.

## Build and run

Install Rust, GTK 4 development files, and libadwaita development files, then:

```sh
cargo run --release
```

The app is also described by `data/net.ersa.search.desktop` for local desktop-menu
installation. Its preferred shortcut is `Alt+Space`; the desktop portal may
show a confirmation or let you edit the binding.

## Install for your user

Run `./scripts/install.sh` from the project directory. It builds Ersa Search,
installs `~/.local/bin/ersa-search`, registers the desktop entry, and sets up
Piper. Use `./scripts/install.sh --without-piper` to skip the voice download.
The installer registers both Ersa Search and Ersa Intelligence in the app
menu, starts the launcher and adds a login entry. The Intelligence window
shows the local models and their download buttons. Choose Bottom center or Bottom right under Launcher position. Its switch defaults to
on. Turning it off stops recording, speech, downloads and assistant requests.
It preserves installed models and ordinary search. To open the manager from
source, run `cargo run -- --intelligence`. Open Ersa Search from the app menu, then
type `ask what time is it` and press Enter. The clock works without a model.
Choose the language model in Ersa Intelligence. The default remains Qwen2.5
1.5B. Choose Qwen3.5 4B Q4_K_M and click Download for the larger model.
Use Local GGUF to select a file, or enter a Hugging Face model ID in the form
`owner/repo:Q4_K_M` and press Enter. Choose a text chat or instruct model
with a compatible llama.cpp chat template. The selection takes effect on the
next request, including editor summaries. Ersa uses `ERSA_MODEL` as a default
only if there is no saved selection. Delete removes the selected downloaded
model from llama.cpp's shared cache after confirmation. If another app is
using it, close that model session first. Ersa skips automatic downloads for
deleted models until you click Download again. Forget removes the selected
local GGUF from the picker without deleting the file.

Piper uses the systemd user socket `ersa-piper.socket` and starts
`ersa-piper.service` on the first spoken response. The voice stays in memory
for five minutes after the last request. Inspect it with
`systemctl --user status ersa-piper.socket ersa-piper.service` or
`journalctl --user -u ersa-piper.service`. An inactive service is normal
before the first request. Custom Piper paths use the direct CLI.

## GNOME bottom bar

The GNOME extension turns the top panel into a bottom bar with a dock, a media
widget and the launcher. The bar takes a tint from the wallpaper or window
above it. Alt+Space opens a floating search pill in the middle of the screen. GNOME uses
that key for the window menu; remove it under Settings, Keyboard, if the portal
does not give it to Ersa.
The GNOME overview is turned off while the extension is enabled. The extension
does not blur anything itself; use Blur my Shell for a blurred bar.

The pill in the far corner shows the workspaces: two to start with and up to
four as they fill. Scroll it or click a dot to switch; click the
current dot to show the desktop, and again to restore the windows. GNOME's dynamic
workspaces are turned off while the extension is enabled.

An Ersa menu for the left end of the bar (system information, settings,
software, Ersa Intelligence, session actions) is off by default; turn it on in
the extension's preferences.

The media pill shows how far the track has got, with a tint whose leading edge squiggles
during playback.

The lock screen is a second extension, off until you enable it with
`gnome-extensions enable lock@ersa.dev`. It moves and restyles GNOME's own lock
screen and leaves signing in to GNOME; its cards take their tint from the
wallpaper. If it ever gets in the way, switch to a
text console (Ctrl+Alt+F3), log in and run `loginctl unlock-sessions`, then
`gnome-extensions disable lock@ersa.dev`.

Two icon themes are installed: `Ersa` (filled, from the icon sheet) and
`Ersa-Line` (thin outlines, built by `scripts/build-line-icons.py`, falling back
to `Ersa`). Choose one with
`gsettings set org.gnome.desktop.interface icon-theme Ersa-Line`.

When a phone is connected through `ersa-bluetoothd`, a chip at the left end of
the bar shows its name and battery. Click it to open Ersa Dialer.

Panels and the volume and brightness pop-ups share the bar's tint. So does the
search window, which reads the colour from `$XDG_RUNTIME_DIR/ersa-tint`. Right-click
an application in search to add it to the dock or remove it. Type a sum such as
`3+3/3` and press Enter to copy the result.

The chevron opens GNOME's control center. The clock opens a panel with the
date, tiles for the weather (choose a location in GNOME Weather first) and the
next event, today's events, the month and notifications. Summarize digests the waiting notifications
with Ersa Intelligence on this computer. The weather, the summary button and
the year and day progress bars (both off by default) can be switched in the
extension's preferences.

`./scripts/install.sh` installs it; log out and back in
to load a new version. Configure it with `gnome-extensions prefs search@ersa.dev`
or right-click a dock icon and choose Dock Settings. The dock options follow
Dash to Dock.

The installer also adds the `Ersa` icon theme, built from the icon sheet by
`scripts/build-icons.py`. Enable it with
`gsettings set org.gnome.desktop.interface icon-theme Ersa`.

## Search providers

- GNOME: queries the LocalSearch command line interface when `localsearch` is
  installed and available.
- KDE Plasma: queries Baloo through `baloosearch6` or `baloosearch`.
- Other desktops, or missing/unavailable indexers: uses a small in-memory
  filename index of the configured XDG Desktop, Documents, Downloads, Pictures,
  Music, and Videos folders.

The app combines native and local results and removes duplicate paths. Local
fallback indexing skips symlinks and caps itself at 80,000 entries. It is
rebuilt on app startup. The desktop indexes are owned and configured by the
desktop environment.

Kerything is not a runtime requirement. Its current daemon protocol does not
expose a file-search request. A future optional provider can be added behind the
`FileSearchProvider` interface if whole-device filename search becomes a goal.

## Session controls

Volume buttons use `wpctl`; brightness buttons use `brightnessctl`. If a command
is unavailable or fails, the app opens the matching GNOME or KDE settings panel.
The action rows also expose those settings directly.

## Ersa Intelligence

Click the microphone, speak, and click again to finish. Ersa also stops after
1.2 seconds of quiet following speech. For typed requests, enter a question
after `ask` and press Enter. Examples include `ask what time is it`,
`ask open Firefox`, `ask turn up the volume`, and `ask summarize this: …`.
Ordinary searches work without a prefix. Exact desktop commands use the
launcher directly. Model-suggested settings changes require confirmation.

Voice input requires `pw-record`, `whisper-cli`, and the Whisper English
base model. Set `ERSA_WHISPER_CLI` and `ERSA_WHISPER_MODEL` to override the
default paths. Ersa checks the local Whisper checkout in `~/Dev/whisper.cpp`
and the model directory under `~/.local/share/ersa-search`.

Questions use the existing llama service socket, normally `~/.llama/service.sock`. Ersa requests the selected model ID. If needed it starts `llama serve` without changing router settings. The first
model request loads the chosen model on CPU. If there is no local
model, llama.cpp downloads the weights from Hugging Face. Set `ERSA_MODEL`
to the path of a local instruct GGUF to use it directly. The default local
filename is `~/.local/share/ersa-search/qwen2.5-1.5b-instruct-q4_k_m.gguf`.
Ersa releases its own model session after five minutes of inactivity. The shared router manages cached models. Transcripts and prompts
stay on the machine. Voice requests can also be read aloud by Piper. Install the English Lessac
medium voice with `./scripts/setup-piper.sh`. This installs Piper into a
private Python environment under the Ersa data directory. To use a different
voice, set `ERSA_PIPER_MODEL` to an ONNX file with its adjacent .onnx.json
configuration. `ERSA_PIPER_CLI` can point to a compatible Piper executable.
Run `./scripts/setup-piper.sh` to refresh the installed service without downloading an existing voice. Tap the microphone again to stop speaking. Typed requests remain silent.


## Summarize a selection in place

Install Ersa with `./scripts/install.sh`, then run `./scripts/install-editors.sh`
to build the Kate plugin and install the local Code extension. The Kate
build needs CMake, Qt 6 Widgets, KF6 TextEditor and KF6 CoreAddons development
files. The Code installer uses the `code` command.

- **Kate** — Launch `~/.local/bin/ersa-kate` and enable **Ersa Intelligence**
  in Settings → Configure Kate → Plugins. This launcher adds the per-user
  plugin directory to Kate's search path.
- **Code / Code OSS** — Reload the editor window after installing the extension.
- **Ersa Search** — The search field includes the action directly.

Select a single editable passage, right-click, and choose **Summarize with
Ersa**. The replacement is applied to that selection. Kate and Code group
the change into one Undo step. If the document or selection changes during
generation, Ersa discards the result. The maximum selection is 8 KiB of UTF-8.
The assistant switch also disables this command. No clipboard or simulated
keystrokes are used.

Other editors can send UTF-8 text to `ersa-search --summarize-stdin` and
read the replacement from stdout. Only apply it on exit status zero, after
checking that the original selection still matches. The command uses the
local model and never invokes desktop actions.


### Global selection and web access

With Ersa Search running, select a passage in a writable field and press
**Ctrl+Alt+S**. This uses the desktop's AT-SPI accessibility interface and
requires Python 3 with PyGObject and the Atspi 2.0 typelib. The same command
can be bound to a desktop shortcut as `~/.local/bin/ersa-search --summarize-selection`.
The editor must expose an editable text selection. For reliable one-step Undo
use the native Kate or Code actions. The global path uses separate insertion
and deletion operations. It skips password fields and checks the selection
again before applying the result.

**Web search** in Ersa Intelligence lets Qwen decide when to look up current
information. It is enabled by default. Ersa sends a short generated query
to DuckDuckGo, then uses the returned snippets locally and displays source
links. Switch it off to keep questions offline. Editor summaries always use
the local model. The web lookup cannot trigger desktop actions. Queries about
recent news, weather, and other time-sensitive facts also trigger a lookup
directly. To request a lookup explicitly, type `ask search the web for …`.


When DuckDuckGo returns a verification challenge or no results, Ersa uses
Wikipedia's public search API. Those answers are marked “Wikipedia only”.
For general web search via the Brave Search API, set `BRAVE_SEARCH_API_KEY`
in the launcher's environment before starting Ersa. This selects Brave in
place of DuckDuckGo. The key is sent in the API header, never to the model.

## Login screen

`sudo ./scripts/install-gdm.sh [wallpaper]` gives GDM the lock screen's layout.
It is installed system-wide and shows after a reboot. To undo it, run the same
script with `--remove`; from a broken login screen, use Ctrl+Alt+F3 first. For an
image build, set `DESTDIR` and run `dconf update` inside the image.

The cards and clock use Adwaita Sans, GNOME's build of Inter. The script also
sets the greeter's system font to Inter (`inter-font` on Arch).
