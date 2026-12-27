use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SystemAction {
    VolumeDown,
    VolumeUp,
    BrightnessDown,
    BrightnessUp,
    SoundSettings,
    DisplaySettings,
    Panel(Panel),
}

impl SystemAction {
    pub fn title(self) -> &'static str {
        match self {
            Self::VolumeDown => "Lower volume",
            Self::VolumeUp => "Raise volume",
            Self::BrightnessDown => "Lower brightness",
            Self::BrightnessUp => "Raise brightness",
            Self::SoundSettings => "Sound settings",
            Self::DisplaySettings => "Display settings",
            Self::Panel(panel) => panel.title,
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::VolumeDown | Self::VolumeUp => "Adjust the current audio output",
            Self::BrightnessDown | Self::BrightnessUp => "Adjust the screen backlight",
            Self::SoundSettings => "Open your desktop sound controls",
            Self::DisplaySettings => "Open your desktop display controls",
            Self::Panel(_) => "Open system settings",
        }
    }

    pub fn icon(self) -> &'static str {
        match self {
            Self::VolumeDown | Self::VolumeUp | Self::SoundSettings => "audio-volume-high-symbolic",
            Self::BrightnessDown | Self::BrightnessUp => "display-brightness-symbolic",
            Self::DisplaySettings => "video-display-symbolic",
            Self::Panel(panel) => panel.icon,
        }
    }

    pub fn keywords(self) -> &'static [&'static str] {
        match self {
            Self::VolumeDown | Self::VolumeUp | Self::SoundSettings => {
                &["sound", "volume", "audio"]
            }
            Self::BrightnessDown | Self::BrightnessUp => &["brightness", "screen", "backlight"],
            Self::DisplaySettings => &["display", "screen", "monitor"],
            Self::Panel(panel) => panel.keywords,
        }
    }

    pub fn run(self) -> Result<String, String> {
        match self {
            Self::VolumeDown => run_control(
                "wpctl",
                &["set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"],
                self,
            ),
            Self::VolumeUp => run_control(
                "wpctl",
                &["set-volume", "@DEFAULT_AUDIO_SINK@", "5%+"],
                self,
            ),
            Self::BrightnessDown => run_control("brightnessctl", &["set", "5%-"], self),
            Self::BrightnessUp => run_control("brightnessctl", &["set", "5%+"], self),
            Self::SoundSettings | Self::DisplaySettings => open_settings(self),
            Self::Panel(panel) => open_panel(panel),
        }
    }
}

fn run_control(program: &str, args: &[&str], action: SystemAction) -> Result<String, String> {
    match Command::new(program).args(args).output() {
        Ok(output) if output.status.success() => Ok(format!("{} updated", action.title())),
        _ => open_settings(match action {
            SystemAction::VolumeDown | SystemAction::VolumeUp => SystemAction::SoundSettings,
            _ => SystemAction::DisplaySettings,
        }),
    }
}

fn open_settings(action: SystemAction) -> Result<String, String> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let (program, args): (&str, &[&str]) = if desktop.contains("gnome") {
        if action == SystemAction::SoundSettings {
            ("gnome-control-center", &["sound"])
        } else {
            ("gnome-control-center", &["display"])
        }
    } else if desktop.contains("kde") || desktop.contains("plasma") {
        if action == SystemAction::SoundSettings {
            ("systemsettings", &["kcm_pulseaudio"])
        } else {
            ("systemsettings", &["kcm_kscreen"])
        }
    } else if action == SystemAction::SoundSettings {
        ("pavucontrol", &[])
    } else {
        ("xrandr", &["--query"])
    };

    Command::new(program)
        .args(args)
        .spawn()
        .map(|_| format!("Opening {}", action.title().to_lowercase()))
        .map_err(|error| format!("Could not open settings: {error}"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Panel {
    title: &'static str,
    keywords: &'static [&'static str],
    icon: &'static str,
    kde: &'static str,
    gnome: &'static str,
}

pub fn panels() -> Vec<SystemAction> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_lowercase();
    let kde = desktop.contains("kde") || desktop.contains("plasma");
    let cellular = std::process::Command::new("nmcli")
        .args(["-t", "-f", "TYPE", "device"])
        .output()
        .is_ok_and(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|kind| matches!(kind, "gsm" | "cdma" | "wwan"))
        });
    let mut panels = Vec::new();
    let mut add = |title, keywords, icon, kde_id, gnome| {
        panels.push(SystemAction::Panel(Panel {
            title,
            keywords,
            icon,
            kde: kde_id,
            gnome,
        }));
    };
    add(
        "Settings",
        &[
            "settings",
            "preferences",
            "control center",
            "system settings",
        ],
        "preferences-system-symbolic",
        "",
        "",
    );
    add(
        "Bluetooth",
        &["bluetooth", "bt", "pair", "headphones"],
        "bluetooth-symbolic",
        "kcm_bluetooth",
        "bluetooth",
    );
    add(
        "Wi-Fi",
        &[
            "wifi", "wi-fi", "wireless", "wlan", "network", "ethernet", "vpn",
        ],
        "network-wireless-symbolic",
        "kcm_networkmanagement",
        "wifi",
    );
    if cellular
        && (!kde
            || std::path::Path::new("/usr/share/applications/kcm_cellular_network.desktop")
                .exists())
    {
        add(
            "Cellular",
            &["cellular", "mobile data", "sim", "wwan", "lte", "5g"],
            "network-cellular-symbolic",
            "kcm_cellular_network",
            "wwan",
        );
    }
    add(
        "Power",
        &["battery", "power", "sleep"],
        "battery-symbolic",
        "kcm_powerdevilprofilesconfig",
        "power",
    );
    add(
        "Keyboard",
        &["keyboard", "shortcuts", "typing"],
        "input-keyboard-symbolic",
        "kcm_keyboard",
        "keyboard",
    );
    add(
        "Mouse",
        &["mouse", "pointer", "scroll"],
        "input-mouse-symbolic",
        "kcm_mouse",
        "mouse",
    );
    add(
        "Night Light",
        &["night light", "night mode", "blue light"],
        "weather-clear-night-symbolic",
        "kcm_nightlight",
        "display",
    );
    panels
}

fn open_panel(panel: Panel) -> Result<String, String> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_lowercase();
    let (program, id) = if desktop.contains("gnome") {
        ("gnome-control-center", panel.gnome)
    } else {
        ("systemsettings", panel.kde)
    };
    let mut command = Command::new(program);
    if !id.is_empty() {
        command.arg(id);
    }
    command
        .spawn()
        .map(|_| String::new())
        .map_err(|error| error.to_string())
}
