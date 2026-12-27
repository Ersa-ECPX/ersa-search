# Ersa Search

A compact Rust launcher for KDE Plasma and GNOME, built with GTK4 and libadwaita.
It provides application search, file search, quick session controls, and a global
shortcut when the desktop's XDG Global Shortcuts portal is available.

## Build and run

Install Rust, GTK 4 development files, and libadwaita development files, then:

```sh
cargo run --release
```

The app is also described by `data/dev.ersa.search.desktop` for local desktop-menu
installation. Its preferred shortcut is `Alt+Space`; the desktop portal may
show a confirmation or let you edit the binding.

## Install for your user

Run `./scripts/install.sh` from the project directory. It builds Ersa Search,
installs `~/.local/bin/ersa-search`, registers the desktop entry and the
Ersa Intelligence service, starts the launcher and adds a login entry. No model
is part of the install: set Intelligence up once, and it downloads then.

**Setting it up.** Where Deck (`ersa-deck`) is installed, open its
**Intelligence** page. Elsewhere, open the **Ersa Intelligence** app. Both draw
the same page from the service. Turning Intelligence on downloads the chosen
model (Qwen2.5 1.5B by default); voice input and spoken replies are separate
downloads. Until the model is there, Search shows no assistant. Then open Ersa
Search from the app menu, type `ask what time is it` and press Enter. The clock works without a model.
The **Model** page offers other models, a Hugging Face ID in the form
`owner/repo:Q4_K_M`, or a GGUF file. Choose a text chat or instruct model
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
model request loads the chosen model on CPU. Set `ERSA_MODEL`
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
to install the local Code extension. It uses the `code` command.

- **Code / Code OSS** — Reload the editor window after installing the extension.
- **Ersa Search** — The search field includes the action directly.

Select a single editable passage, right-click, and choose **Summarize with
Ersa**. The replacement is applied to that selection. Code groups
the change into one Undo step. If the document or selection changes during
generation, Ersa discards the result. The maximum selection is 8 KiB of UTF-8.
The assistant switch also disables this command. No clipboard or simulated
keystrokes are used.

Other programs call the service on the session bus and apply the reply
themselves, after checking that the selection still matches:

    busctl --user call org.ersa.Intelligence1 /org/ersa/Intelligence \
        org.ersa.Intelligence1 Transform ss summarize "the text"

The tasks are `summarize`, `proofread`, `shorten`, `explain` and `design` (a
desktop widget). The service never performs desktop actions.


### Global selection and web access

With Ersa Search running, select a passage in a writable field and press
**Ctrl+Alt+S**. This uses the desktop's AT-SPI accessibility interface and
requires Python 3 with PyGObject and the Atspi 2.0 typelib. The same command
can be bound to a desktop shortcut as `~/.local/bin/ersa-search --summarize-selection`.
The editor must expose an editable text selection. For reliable one-step Undo
use the native Code action. The global path uses separate insertion
and deletion operations. It skips password fields and checks the selection
again before applying the result.

**Web search**, on the Search page, lets the model look up current information
and lists the source links. Search engines refuse unattended requests, so to
search the whole web set a **SearXNG address** (the instance must allow JSON
results: add `json` to `search.formats` in its `settings.yml`) or a **Brave
Search API key**. With neither, only Wikipedia is searched. Switch it off to
keep questions offline. Text actions on a selection never use the web.

## ChatGPT instead of a local model

On the **ChatGPT** page, **Continue with ChatGPT** signs in through your
browser, so a Plus or Pro plan can answer in place of the local model. It is
off until you choose it. While it is on, what you select or ask (including
notifications you ask Ersa to summarize) is sent to OpenAI, and the desktop
says so. Tokens are kept in `~/.config/ersa-search/chatgpt.json`, readable only
by you; **Sign Out** revokes them.

## A page in Deck

`ersa-search` installs `foundation/pages.d/intelligence.json` under the data
directory. Deck reads such manifests and draws the page each service describes
through `org.ersa.Deck.Provider1` (`Describe`, `Set`, `Run`, `Changed`).

## Chat

The round button at the left end of the bar opens a small chat. It uses
whichever answers elsewhere: the model on this computer, or your ChatGPT plan
(which may also search the web). The chat is not saved; **Clear** or logging out
forgets it. Press an answer to copy it.

## Tools and MCP

The chat can set volume and brightness, control media, open apps, switch Do Not
Disturb, dark style, night light, power mode, Wi-Fi and Bluetooth, lock the
screen, and add widgets. Both the local model and ChatGPT can use these; with the
local model, widgets are asked for as "make a widget for ...". Nothing can run a
command or touch a file.

Other apps can use the same tools through MCP, with `ersa-search --mcp` as a
stdio server:

```json
{"mcpServers": {"ersa": {"command": "ersa-search", "args": ["--mcp"]}}}
```

## Desktop widgets

Widgets sit on the wallpaper, on a grid; drag one to move it, right-click to
remove it. **New Widget…** in the desktop's right-click menu opens the widgets
panel: click a widget to add it, or drag it onto the desktop. Its **Custom** page
makes one from a form, from a description, or from pasted JSON. **Super+E** and
Ersa Search also take a description, such as
"make a widget for the time in Tokyo". Widgets can also be written by hand, one
JSON file each in `~/.config/ersa-search/widgets/`:

    {"title": "Year", "accent": false, "blocks": [
      {"figure": "{year}%"}, {"caption": "of {yyyy} gone"}, {"progress": "year"}]}

A block is `figure`, `text`, `caption`, `list` or `progress` (`"year"`, `"day"`
or a number from 0 to 1). Text may use `{time}`, `{weekday}`, `{date}`,
`{yyyy}`, `{year}`, `{day}`, `{battery}`, `{phone}`, `{time:Asia/Tokyo}`,
`{days:2027-02-14}` and `{until:2027-02-14}`. Nothing in a widget is run.

**Super+E** on selected text, in any application, offers to summarize,
proofread, shorten or explain it.
