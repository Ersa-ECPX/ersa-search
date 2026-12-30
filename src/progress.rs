//! How far a download has got: the bytes that have arrived against the size the server publishes.
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Command,
};

use serde_json::Value;

use crate::models::{self, Model};

#[derive(Clone)]
pub enum Measure {
    /// The new files under a repository's blobs; those already complete are left out.
    Blobs(PathBuf, HashSet<PathBuf>),
    File(PathBuf),
    /// Nothing to count, such as a Python install.
    Unknown,
}

impl Measure {
    pub fn of(key: &str) -> Self {
        match (key, models::selected()) {
            ("model", Model::Hub(id)) => {
                let cache = models::cache(id.split(':').next().unwrap_or_default());
                let complete = std::fs::read_dir(cache.join("snapshots"))
                    .into_iter()
                    .flatten()
                    .flatten()
                    .flat_map(|snapshot| std::fs::read_dir(snapshot.path()).into_iter().flatten())
                    .flatten()
                    .filter_map(|file| std::fs::canonicalize(file.path()).ok())
                    .collect();
                Self::Blobs(cache.join("blobs"), complete)
            }
            ("tinyasr", _) => {
                Self::File(crate::asr::selected().model().with_extension("tzf.gz.part"))
            }
            _ => Self::Unknown,
        }
    }

    pub fn arrived(&self) -> Option<u64> {
        let size = |path: &Path| std::fs::metadata(path).map_or(0, |data| data.len());
        match self {
            Self::Blobs(directory, complete) => Some(
                std::fs::read_dir(directory)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|file| file.path())
                    .filter(|path| {
                        !std::fs::canonicalize(path).is_ok_and(|path| complete.contains(&path))
                    })
                    .map(|path| size(&path))
                    .sum(),
            ),
            Self::File(path) => Some(size(path)),
            Self::Unknown => None,
        }
    }
}

/// The published size of what `key` downloads. Asks the model's server, so call it off the main thread.
pub fn expected(key: &str) -> Option<u64> {
    if key == "tinyasr" {
        let name = format!("models/{}.tzf.gz", crate::asr::selected().pack);
        let reply = Command::new("curl")
            .args([
                "-q",
                "-fsSL",
                "--max-time",
                "20",
                "https://huggingface.co/api/models/TelegramMessenger/TinyASR/tree/main/models",
            ])
            .output()
            .ok()?;
        let files: Vec<Value> = serde_json::from_slice(&reply.stdout).ok()?;
        return files.iter().find(|file| file["path"] == name)?["size"].as_u64();
    }
    let ("model", Model::Hub(id)) = (key, models::selected()) else {
        return None;
    };
    let (repo, quant) = id.split_once(':')?;
    let reply = Command::new("curl")
        .args(["-q", "-fsSL", "--max-time", "20"])
        .arg(format!(
            "https://huggingface.co/api/models/{repo}/tree/main"
        ))
        .output()
        .ok()?;
    let files: Vec<Value> = serde_json::from_slice(&reply.stdout).ok()?;
    let quant = quant.to_ascii_lowercase();
    let total: u64 = files
        .iter()
        .filter(|file| {
            let name = file["path"]
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase();
            !name.starts_with("mmproj") && name.ends_with(&format!("{quant}.gguf"))
        })
        .filter_map(|file| file["size"].as_u64())
        .sum();
    (total > 0).then_some(total)
}

/// The fraction done (below zero when it cannot be told) and the words for it.
pub fn describe(arrived: Option<u64>, expected: Option<u64>) -> (f64, String) {
    let amount = |bytes: u64| {
        if bytes >= 1_000_000_000 {
            format!("{:.1} GB", bytes as f64 / 1e9)
        } else {
            format!("{} MB", bytes / 1_000_000)
        }
    };
    match (arrived, expected) {
        (Some(arrived), Some(total)) => (
            (arrived as f64 / total as f64).min(1.0),
            format!("{} of {}", amount(arrived.min(total)), amount(total)),
        ),
        (Some(arrived), None) => (-1.0, amount(arrived)),
        _ => (-1.0, "Installing…".into()),
    }
}
