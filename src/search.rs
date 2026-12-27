use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, RwLock};

use walkdir::WalkDir;

#[derive(Clone, Debug)]
pub struct FileMatch {
    pub path: PathBuf,
    pub name: String,
    pub source: &'static str,
}

pub trait FileSearchProvider {
    fn search(&self, query: &str, limit: usize) -> Vec<FileMatch>;
}

#[derive(Clone, Default)]
pub struct LocalIndex {
    files: Arc<RwLock<Vec<PathBuf>>>,
}

impl LocalIndex {
    pub fn build_async() -> (Self, std::sync::mpsc::Receiver<usize>) {
        let index = Self::default();
        let worker_index = index.clone();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();

        std::thread::spawn(move || {
            let mut roots = standard_home_folders();
            roots.sort();
            roots.dedup();

            let mut files = Vec::new();
            for root in roots {
                for entry in WalkDir::new(root)
                    .follow_links(false)
                    .into_iter()
                    .filter_map(Result::ok)
                {
                    if entry.file_type().is_file() || entry.file_type().is_dir() {
                        files.push(entry.into_path());
                        if files.len() >= 80_000 {
                            break;
                        }
                    }
                }
                if files.len() >= 80_000 {
                    break;
                }
            }

            let count = files.len();
            if let Ok(mut current) = worker_index.files.write() {
                *current = files;
            }
            let _ = ready_tx.send(count);
        });

        (index, ready_rx)
    }
}

impl FileSearchProvider for LocalIndex {
    fn search(&self, query: &str, limit: usize) -> Vec<FileMatch> {
        if query.trim().is_empty() {
            return Vec::new();
        }
        let needle = query.to_lowercase();
        let Ok(files) = self.files.read() else {
            return Vec::new();
        };

        let mut matches: Vec<_> = files
            .iter()
            .filter_map(|path| {
                let name = path.file_name()?.to_string_lossy().into_owned();
                let lowered_name = name.to_lowercase();
                if lowered_name.starts_with(&needle) {
                    Some((
                        0_u8,
                        FileMatch {
                            path: path.clone(),
                            name,
                            source: "Home folders",
                        },
                    ))
                } else if lowered_name.contains(&needle) {
                    Some((
                        1_u8,
                        FileMatch {
                            path: path.clone(),
                            name,
                            source: "Home folders",
                        },
                    ))
                } else {
                    None
                }
            })
            .collect();
        matches.sort_by(|left, right| {
            left.0
                .cmp(&right.0)
                .then_with(|| left.1.name.to_lowercase().cmp(&right.1.name.to_lowercase()))
        });
        matches
            .into_iter()
            .take(limit)
            .map(|(_, result)| result)
            .collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Desktop {
    Gnome,
    Kde,
    Other,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct DesktopIndex;

impl FileSearchProvider for DesktopIndex {
    fn search(&self, query: &str, limit: usize) -> Vec<FileMatch> {
        if query.trim().is_empty() {
            return Vec::new();
        }

        match desktop() {
            Desktop::Gnome => local_search(query, limit),
            Desktop::Kde => baloo_search(query, limit),
            Desktop::Other => Vec::new(),
        }
    }
}

pub fn search_files(local: &LocalIndex, query: &str, limit: usize) -> Vec<FileMatch> {
    let mut combined = DesktopIndex.search(query, limit);
    combined.extend(local.search(query, limit));

    let mut seen = std::collections::HashSet::new();
    combined.retain(|result| seen.insert(normalized_path(&result.path)));
    combined.sort_by(|left, right| {
        score(query, &left.name)
            .cmp(&score(query, &right.name))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    combined.truncate(limit);
    combined
}

fn desktop() -> Desktop {
    let name = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if name.contains("gnome") {
        Desktop::Gnome
    } else if name.contains("kde") || name.contains("plasma") {
        Desktop::Kde
    } else {
        Desktop::Other
    }
}

fn local_search(query: &str, limit: usize) -> Vec<FileMatch> {
    let limit_arg = format!("--limit={limit}");
    let Ok(output) = Command::new("localsearch")
        .args(["search", "--files", &limit_arg, query])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    parse_paths(&output.stdout, "GNOME LocalSearch", limit)
}

fn baloo_search(query: &str, limit: usize) -> Vec<FileMatch> {
    let escaped = query.replace('\\', "\\\\").replace('"', "\\\"");
    let expression = format!("filename:\"{escaped}\"");
    let limit_arg = limit.to_string();
    let binary = if command_exists("baloosearch6") {
        "baloosearch6"
    } else {
        "baloosearch"
    };
    let Ok(output) = Command::new(binary)
        .args(["--limit", &limit_arg, expression.as_str()])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    parse_paths(&output.stdout, "KDE Baloo", limit)
}

fn command_exists(name: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
}

fn parse_paths(output: &[u8], source: &'static str, limit: usize) -> Vec<FileMatch> {
    String::from_utf8_lossy(output)
        .lines()
        .filter_map(|line| {
            let path = PathBuf::from(line.trim());
            if !path.is_absolute() || !path.exists() {
                return None;
            }
            let name = path.file_name()?.to_string_lossy().into_owned();
            Some(FileMatch { path, name, source })
        })
        .take(limit)
        .collect()
}

fn standard_home_folders() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut folders = Vec::new();
    for key in [
        "XDG_DESKTOP_DIR",
        "XDG_DOCUMENTS_DIR",
        "XDG_DOWNLOAD_DIR",
        "XDG_PICTURES_DIR",
        "XDG_MUSIC_DIR",
        "XDG_VIDEOS_DIR",
    ] {
        if let Some(path) = xdg_user_dir(key) {
            folders.push(path);
        }
    }
    if folders.is_empty() {
        if let Some(home) = home {
            folders.extend(
                [
                    "Desktop",
                    "Documents",
                    "Downloads",
                    "Pictures",
                    "Music",
                    "Videos",
                ]
                .into_iter()
                .map(|name| home.join(name)),
            );
        }
    }
    folders.into_iter().filter(|path| path.is_dir()).collect()
}

fn xdg_user_dir(key: &str) -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&home).join(".config"));
    let contents = std::fs::read_to_string(config.join("user-dirs.dirs")).ok()?;
    let value = contents.lines().find_map(|line| {
        let (name, value) = line.split_once('=')?;
        (name.trim() == key).then(|| value.trim().trim_matches('"').to_owned())
    })?;
    Some(PathBuf::from(value.replace("$HOME", &home)))
}

fn normalized_path(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn score(query: &str, name: &str) -> u8 {
    let query = query.to_lowercase();
    let name = name.to_lowercase();
    if name == query {
        0
    } else if name.starts_with(&query) {
        1
    } else if name.contains(&query) {
        2
    } else {
        3
    }
}
