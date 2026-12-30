//! What Ersa can do on this computer, for its own chat and for other apps through MCP (`ersa-search --mcp`).
//!
//! Everything here is easily undone. There is deliberately no way to run a command, or to read or change a file.
use std::{
    io::{BufRead, Write},
    process::Command,
};

use gio::prelude::*;
use serde_json::{Value, json};

/// (name, what it does, JSON schema of its arguments).
pub fn list() -> Vec<(&'static str, &'static str, Value)> {
    let object = |properties: Value, required: &[&str]| json!({"type": "object", "properties": properties, "required": required, "additionalProperties": false});
    let level = || {
        object(
            json!({"percent": {"type": "integer", "minimum": 0, "maximum": 100, "description": "Set to this level"},
                "change": {"type": "integer", "minimum": -100, "maximum": 100, "description": "Or move by this much"}}),
            &[],
        )
    };
    let switch = || object(json!({"on": {"type": "boolean"}}), &["on"]);
    vec![
        ("set_volume", "Set or change the speaker volume.", level()),
        ("set_mute", "Mute or unmute the speakers.", switch()),
        (
            "set_brightness",
            "Set or change the screen brightness.",
            level(),
        ),
        (
            "media",
            "Control the media player.",
            object(
                json!({"action": {"type": "string", "enum": ["play_pause", "next", "previous"]}}),
                &["action"],
            ),
        ),
        (
            "open_app",
            "Open an installed application by name.",
            object(json!({"name": {"type": "string"}}), &["name"]),
        ),
        (
            "set_do_not_disturb",
            "Silence notification banners, or allow them again.",
            switch(),
        ),
        (
            "set_dark_style",
            "Switch the desktop between the dark and light style.",
            switch(),
        ),
        (
            "set_power_mode",
            "Change the performance or power mode.",
            object(
                json!({"mode": {"type": "string", "enum": ["performance", "balanced", "power-saver"]}}),
                &["mode"],
            ),
        ),
        (
            "set_night_light",
            "Turn night light, the warmer screen colours, on or off.",
            switch(),
        ),
        ("set_wifi", "Turn Wi-Fi on or off.", switch()),
        ("set_bluetooth", "Turn Bluetooth on or off.", switch()),
        (
            "lock_screen",
            "Lock the screen now.",
            object(json!({}), &[]),
        ),
        (
            "add_widget",
            "Add a widget to the desktop. Each block is an object with exactly one key: figure (a big number or time), text, caption (small), list (up to 5 strings) or progress (\"year\" or \"day\"). Live values go in braces: {time} {weekday} {date} {yyyy} {year} {day} {battery} {phone} {time:Asia/Tokyo} {days:2027-02-14} {until:2027-02-14}. Optional size: small, wide or large. Optional theme: ocean, paper or night. A widget cannot fetch data.",
            object(
                json!({
                    "title": {"type": "string"},
                    "size": {"type": "string", "enum": ["small", "wide", "large"]},
                    "theme": {"type": "string", "enum": ["ocean", "paper", "night"]},
                    "blocks": {"type": "array", "maxItems": 4, "items": {"type": "object"}}
                }),
                &["title", "blocks"],
            ),
        ),
    ]
}

fn run(program: &str, arguments: &[&str]) -> Result<(), String> {
    match Command::new(program).args(arguments).output() {
        Ok(output) if output.status.success() => Ok(()),
        Ok(_) => Err(format!("{program} could not do that.")),
        Err(_) => Err(format!("{program} is not installed.")),
    }
}

// "40%" to set, "5%+" or "5%-" to move.
fn amount(arguments: &Value) -> Result<String, String> {
    // A small model may send both, and then the step is what was asked for.
    let Some(change) = arguments["change"].as_i64().filter(|change| *change != 0) else {
        let percent = arguments["percent"].as_i64().ok_or("Say how much.")?;
        return Ok(format!("{}%", percent.clamp(0, 100)));
    };
    Ok(format!(
        "{}%{}",
        change.clamp(-100, 100).abs(),
        if change < 0 { '-' } else { '+' }
    ))
}

fn media(action: &str) -> Result<String, String> {
    let method = match action {
        "play_pause" => "PlayPause",
        "next" => "Next",
        "previous" => "Previous",
        _ => return Err("Unknown media action.".into()),
    };
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .map_err(|e| e.to_string())?;
    let call = |name: &str,
                path: &str,
                interface: &str,
                method: &str,
                parameters: Option<&glib::Variant>| {
        bus.call_sync(
            Some(name),
            path,
            interface,
            method,
            parameters,
            None,
            gio::DBusCallFlags::NONE,
            3000,
            gio::Cancellable::NONE,
        )
    };
    let names = call(
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "ListNames",
        None,
    )
    .map_err(|e| e.to_string())?;
    let players: Vec<String> = names
        .child_value(0)
        .iter()
        .filter_map(|name| name.str().map(str::to_owned))
        .filter(|name| {
            name.starts_with("org.mpris.MediaPlayer2.") && !name.ends_with(".playerctld")
        })
        .collect();
    let playing = |name: &&String| {
        call(
            name,
            "/org/mpris/MediaPlayer2",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&("org.mpris.MediaPlayer2.Player", "PlaybackStatus").to_variant()),
        )
        .is_ok_and(|reply| {
            reply
                .child_value(0)
                .as_variant()
                .is_some_and(|v| v.str() == Some("Playing"))
        })
    };
    let player = players
        .iter()
        .find(playing)
        .or(players.first())
        .ok_or("Nothing is playing.")?;
    call(
        player,
        "/org/mpris/MediaPlayer2",
        "org.mpris.MediaPlayer2.Player",
        method,
        None,
    )
    .map_err(|e| e.to_string())?;
    Ok("Done.".into())
}

fn open_app(wanted: &str) -> Result<String, String> {
    let wanted = wanted.trim().to_lowercase();
    let apps: Vec<gio::AppInfo> = gio::AppInfo::all()
        .into_iter()
        .filter(|app| app.should_show())
        .collect();
    let named = |exact: bool| {
        apps.iter().find(|app| {
            let name = app.display_name().to_lowercase();
            if exact {
                name == wanted
            } else {
                name.split_whitespace().any(|word| word == wanted)
            }
        })
    };
    let app = named(true)
        .or_else(|| named(false))
        .ok_or_else(|| format!("No app called {wanted}."))?;
    app.launch(&[], None::<&gio::AppLaunchContext>)
        .map_err(|e| e.to_string())?;
    Ok(format!("Opened {}.", app.display_name()))
}

fn add_widget(spec: &Value) -> Result<String, String> {
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .map_err(|e| e.to_string())?;
    let reply = bus
        .call_sync(
            Some("org.gnome.Shell"),
            "/org/ersa/Widgets",
            "org.ersa.Widgets1",
            "Add",
            Some(&(spec.to_string(),).to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            5000,
            gio::Cancellable::NONE,
        )
        .map_err(|_| "The Ersa desktop could not add that widget.")?;
    let (title,) = reply
        .get::<(String,)>()
        .ok_or("Could not add the widget.")?;
    Ok(format!("Added the {title} widget."))
}

/// Runs a tool and says what happened.
pub fn call(name: &str, arguments: &Value) -> Result<String, String> {
    let on = || arguments["on"].as_bool().ok_or("Say on or off.");
    let text = |key: &str| {
        arguments[key]
            .as_str()
            .ok_or_else(|| format!("Missing {key}."))
    };
    match name {
        "set_volume" => {
            let amount = amount(arguments)?;
            // Never past 100%.
            run(
                "wpctl",
                &["set-volume", "-l", "1.0", "@DEFAULT_AUDIO_SINK@", &amount],
            )?;
            Ok("Volume changed.".into())
        }
        "set_mute" => {
            let on = on()?;
            run(
                "wpctl",
                &[
                    "set-mute",
                    "@DEFAULT_AUDIO_SINK@",
                    if on { "1" } else { "0" },
                ],
            )?;
            Ok(if on { "Muted." } else { "Unmuted." }.into())
        }
        "set_brightness" => {
            run("brightnessctl", &["set", &amount(arguments)?])?;
            Ok("Brightness changed.".into())
        }
        "media" => media(text("action")?),
        "open_app" => open_app(text("name")?),
        "set_do_not_disturb" => {
            let on = on()?;
            run(
                "gsettings",
                &[
                    "set",
                    "org.gnome.desktop.notifications",
                    "show-banners",
                    if on { "false" } else { "true" },
                ],
            )?;
            Ok(if on {
                "Do not disturb is on."
            } else {
                "Do not disturb is off."
            }
            .into())
        }
        "set_dark_style" => {
            let on = on()?;
            run(
                "gsettings",
                &[
                    "set",
                    "org.gnome.desktop.interface",
                    "color-scheme",
                    if on { "prefer-dark" } else { "default" },
                ],
            )?;
            Ok(if on {
                "Dark style is on."
            } else {
                "Light style is on."
            }
            .into())
        }
        "set_power_mode" => {
            let mode = text("mode")?;
            if !["performance", "balanced", "power-saver"].contains(&mode) {
                return Err("There is no such power mode.".into());
            }
            const PROFILES: &str = "org.freedesktop.UPower.PowerProfiles";
            run(
                "busctl",
                &[
                    "set-property",
                    PROFILES,
                    "/org/freedesktop/UPower/PowerProfiles",
                    PROFILES,
                    "ActiveProfile",
                    "s",
                    mode,
                ],
            )
            .map_err(|_| format!("This computer has no {mode} mode."))?;
            Ok(format!("Power mode is now {mode}."))
        }
        "set_night_light" => {
            let on = on()?;
            run(
                "gsettings",
                &[
                    "set",
                    "org.gnome.settings-daemon.plugins.color",
                    "night-light-enabled",
                    if on { "true" } else { "false" },
                ],
            )?;
            Ok(if on {
                "Night light is on. It warms the screen during its scheduled hours."
            } else {
                "Night light is off."
            }
            .into())
        }
        "set_wifi" => {
            let on = on()?;
            run("nmcli", &["radio", "wifi", if on { "on" } else { "off" }])?;
            Ok(if on { "Wi-Fi is on." } else { "Wi-Fi is off." }.into())
        }
        "set_bluetooth" => {
            let on = on()?;
            run(
                "bluetoothctl",
                &["--timeout", "5", "power", if on { "on" } else { "off" }],
            )?;
            Ok(if on {
                "Bluetooth is on."
            } else {
                "Bluetooth is off."
            }
            .into())
        }
        "lock_screen" => {
            run(
                "gdbus",
                &[
                    "call",
                    "--session",
                    "--dest",
                    "org.gnome.ScreenSaver",
                    "--object-path",
                    "/org/gnome/ScreenSaver",
                    "--method",
                    "org.gnome.ScreenSaver.Lock",
                ],
            )?;
            Ok("Locked.".into())
        }
        "add_widget" => add_widget(arguments),
        _ => Err("There is no such tool.".into()),
    }
}

/// Plain commands that need no model: the tool and arguments they mean.
pub fn direct(said: &str) -> Option<(&'static str, Value)> {
    let said = said.trim().trim_end_matches(['.', '!', '?']).to_lowercase();
    let said = said.strip_prefix("please ").unwrap_or(&said);
    let said = said.strip_suffix(" please").unwrap_or(said);
    let number = |prefix: &str| {
        said.strip_prefix(prefix)?
            .trim_end_matches('%')
            .trim()
            .parse::<i64>()
            .ok()
    };
    if let Some(percent) = number("set volume to ").or_else(|| number("set the volume to ")) {
        return Some(("set_volume", json!({"percent": percent})));
    }
    if let Some(percent) = number("set brightness to ").or_else(|| number("set the brightness to "))
    {
        return Some(("set_brightness", json!({"percent": percent})));
    }
    let (tool, arguments) = match said {
        "volume up" | "turn up the volume" | "turn the volume up" | "louder" => {
            ("set_volume", json!({"change": 5}))
        }
        "volume down" | "turn down the volume" | "turn the volume down" | "quieter" => {
            ("set_volume", json!({"change": -5}))
        }
        "mute" => ("set_mute", json!({"on": true})),
        "unmute" => ("set_mute", json!({"on": false})),
        "brightness up" => ("set_brightness", json!({"change": 5})),
        "brightness down" => ("set_brightness", json!({"change": -5})),
        "play" | "pause" | "pause the music" | "play the music" => {
            ("media", json!({"action": "play_pause"}))
        }
        "next" | "next song" | "skip" => ("media", json!({"action": "next"})),
        "previous" | "previous song" => ("media", json!({"action": "previous"})),
        "do not disturb on" | "turn on do not disturb" => {
            ("set_do_not_disturb", json!({"on": true}))
        }
        "do not disturb off" | "turn off do not disturb" => {
            ("set_do_not_disturb", json!({"on": false}))
        }
        "dark mode on" | "turn on dark mode" => ("set_dark_style", json!({"on": true})),
        "dark mode off" | "turn off dark mode" => ("set_dark_style", json!({"on": false})),
        "performance mode" => ("set_power_mode", json!({"mode": "performance"})),
        "balanced mode" => ("set_power_mode", json!({"mode": "balanced"})),
        "power saver" | "power saver mode" | "battery saver" => {
            ("set_power_mode", json!({"mode": "power-saver"}))
        }
        "night light on" | "turn on night light" => ("set_night_light", json!({"on": true})),
        "night light off" | "turn off night light" => ("set_night_light", json!({"on": false})),
        "lock" | "lock the screen" => ("lock_screen", json!({})),
        _ => {
            let name = said
                .strip_prefix("open ")
                .or_else(|| said.strip_prefix("launch "))?;
            // Longer sentences are for the model to read.
            if name.split_whitespace().count() > 3 {
                return None;
            }
            ("open_app", json!({"name": name}))
        }
    };
    Some((tool, arguments))
}

/// One MCP request's answer; notifications get none.
fn answer(request: &Value) -> Option<Value> {
    let id = request.get("id")?.clone();
    let result = match request["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": request["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "ersa", "version": env!("CARGO_PKG_VERSION")}
        }),
        "ping" => json!({}),
        "tools/list" => json!({"tools": list().into_iter()
            .map(|(name, description, schema)| json!({"name": name, "description": description, "inputSchema": schema}))
            .collect::<Vec<_>>()}),
        "tools/call" => {
            let outcome = call(
                request["params"]["name"].as_str().unwrap_or_default(),
                &request["params"]["arguments"],
            );
            let failed = outcome.is_err();
            json!({"content": [{"type": "text", "text": outcome.unwrap_or_else(|error| error)}], "isError": failed})
        }
        _ => {
            return Some(
                json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}}),
            );
        }
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// The MCP stdio transport: one JSON message a line.
pub fn serve_mcp() -> glib::ExitCode {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(request) => answer(&request),
            Err(_) => Some(
                json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}),
            ),
        };
        if let Some(reply) = reply {
            if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
                break;
            }
        }
    }
    glib::ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_commands_need_no_model() {
        assert_eq!(direct("Volume up!").unwrap().0, "set_volume");
        assert_eq!(direct("set the volume to 40%").unwrap().1["percent"], 40);
        assert_eq!(direct("open Files").unwrap().1["name"], "files");
        assert!(direct("open the pod bay doors for me").is_none());
        assert_eq!(direct("Performance mode").unwrap().1["mode"], "performance");
        assert_eq!(
            amount(&json!({"change": 10, "percent": 10})).unwrap(),
            "10%+"
        );
        assert_eq!(amount(&json!({"change": 0, "percent": 40})).unwrap(), "40%");
        assert!(direct("what is the volume of a sphere").is_none());
    }

    #[test]
    fn mcp_answers_requests_only() {
        assert!(answer(&json!({"method": "notifications/initialized"})).is_none());
        let tools = answer(&json!({"id": 1, "method": "tools/list"})).unwrap();
        assert_eq!(tools["result"]["tools"][0]["name"], "set_volume");
        assert_eq!(amount(&json!({"change": -5})).unwrap(), "5%-");
    }
}
