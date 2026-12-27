//! What has been chosen for Ersa Intelligence, and the downloads it needs. Only the service changes these; Deck configures them
//! through it.
use crate::models::{self, Model};
use std::{
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
};

pub fn position_path() -> PathBuf {
    glib::user_config_dir().join("ersa-search/position")
}

pub fn gnome() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|desktop| {
        desktop
            .split(':')
            .any(|name| name.eq_ignore_ascii_case("GNOME"))
    })
}

pub fn bottom_right() -> bool {
    std::fs::read_to_string(position_path()).is_ok_and(|value| value.trim() == "bottom-right")
}

pub fn web_flag() -> PathBuf {
    glib::user_config_dir().join("ersa-search/web.disabled")
}

pub fn web_enabled() -> bool {
    enabled() && !web_flag().exists()
}

fn flag() -> PathBuf {
    glib::user_config_dir().join("ersa-search/intelligence.disabled")
}

pub fn enabled() -> bool {
    !flag().exists()
}

pub fn set_enabled(value: bool) -> std::io::Result<()> {
    set_flag(flag(), value)
}

pub fn set_flag(flag: PathBuf, value: bool) -> std::io::Result<()> {
    if value {
        if flag.exists() {
            std::fs::remove_file(flag)?;
        }
    } else {
        std::fs::create_dir_all(flag.parent().unwrap())?;
        std::fs::write(flag, b"disabled\n")?;
    }
    Ok(())
}

// Beside the person's own install first, then where a package puts it, then the source tree.
fn setup_script() -> PathBuf {
    std::iter::once(glib::user_data_dir())
        .chain(glib::system_data_dirs())
        .map(|data| data.join("ersa-search/scripts/setup-intelligence.sh"))
        .find(|script| script.is_file())
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scripts/setup-intelligence.sh")
        })
}

pub fn ready(key: &str) -> bool {
    let data = glib::user_data_dir().join("ersa-search");
    match key {
        "model" => models::selected().ready(),
        "whisper" => std::env::var_os("ERSA_WHISPER_MODEL")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let file = data.join("ggml-base.en.bin");
                if file.is_file() {
                    file
                } else {
                    glib::home_dir().join("Dev/whisper.cpp/models/ggml-base.en.bin")
                }
            })
            .is_file(),
        "piper" => {
            let model = std::env::var_os("ERSA_PIPER_MODEL")
                .map(PathBuf::from)
                .unwrap_or_else(|| data.join("voices/en_US-lessac-medium.onnx"));
            model.is_file()
                && model.with_extension("onnx.json").is_file()
                && (data.join("piper/bin/python").is_file()
                    || std::env::var_os("ERSA_PIPER_CLI").is_some())
        }
        _ => false,
    }
}

/// A download or removal in progress.
pub struct Task {
    pub child: Child,
    pub key: &'static str,
    pub model: Option<Model>,
}

impl Drop for Task {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            // The installer and its download subprocesses share a dedicated process group.
            unsafe {
                libc::kill(-(self.child.id() as i32), libc::SIGTERM);
            }
            let _ = self.child.wait();
        }
    }
}

/// Starts "model" (download the chosen one), "delete" (remove it), "whisper", "piper", "enable" or "disable".
pub fn start(key: &'static str) -> Result<Task, &'static str> {
    let mut command = if key == "delete" {
        let Model::Hub(id) = models::selected() else {
            return Err("Only a downloaded model can be deleted.");
        };
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg(
                r#"
            if [ ! -S "$1" ]; then "$2" service start || exit 1; fi
            exec curl -q -fsS --noproxy '*' --max-time 20 --unix-socket "$1" \
                --request DELETE --get --data-urlencode "model=$3" http://localhost/models
        "#,
            )
            .arg("ersa-delete")
            .arg(crate::intelligence::service_socket())
            .arg(crate::intelligence::llama())
            .arg(id);
        command
    } else if key == "model" {
        let Model::Hub(id) = models::selected() else {
            return Err("Choose an existing GGUF file.");
        };
        let mut command = Command::new(crate::intelligence::llama());
        command.args(["download", "-hf", &id, "--no-mmproj"]);
        command
    } else {
        let mut command = Command::new("sh");
        command.arg(setup_script()).arg(key);
        command
    };
    let child = command
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|_| "Could not start setup.")?;
    let model = matches!(key, "model" | "delete").then(models::selected);
    Ok(Task { child, key, model })
}
