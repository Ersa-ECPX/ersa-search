use std::path::{Path, PathBuf};

pub const DEFAULT: &str = "Qwen/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M";
pub const BALANCED: &str = "ggml-org/Qwen3.5-4B-GGUF:Q4_K_M";

#[derive(Clone, PartialEq, Eq)]
pub enum Model {
    Hub(String),
    File(PathBuf),
}

fn preference() -> PathBuf {
    glib::user_config_dir().join("ersa-search/model")
}

pub fn selected() -> Model {
    if let Ok(value) = std::fs::read_to_string(preference()) {
        if let Some(path) = value.strip_prefix("file:") {
            return Model::File(PathBuf::from(path));
        }
        if let Some(id) = value.strip_prefix("hf:").filter(|id| valid_id(id)) {
            return Model::Hub(id.to_owned());
        }
    }
    let local = glib::user_data_dir().join("ersa-search/qwen2.5-1.5b-instruct-q4_k_m.gguf");
    match std::env::var_os("ERSA_MODEL")
        .map(PathBuf::from)
        .or_else(|| local.is_file().then_some(local))
    {
        Some(path) => Model::File(path),
        None => Model::Hub(DEFAULT.to_owned()),
    }
}

pub fn valid_id(id: &str) -> bool {
    let Some((repo, quant)) = id.split_once(':') else {
        return false;
    };
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    [owner, name, quant].iter().all(|part| {
        !part.is_empty()
            && !part.starts_with(['.', '-'])
            && part.len() <= 100
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    })
}

impl Model {
    fn removed_marker(&self) -> Option<PathBuf> {
        let Self::Hub(id) = self else { return None };
        Some(preference().parent().unwrap().join("removed").join(id))
    }

    pub fn removed(&self) -> bool {
        self.removed_marker().is_some_and(|path| path.exists())
    }

    pub fn mark_removed(&self, removed: bool) -> std::io::Result<()> {
        if let Some(path) = self.removed_marker() {
            if removed {
                std::fs::create_dir_all(path.parent().unwrap())?;
                std::fs::write(path, b"")?;
            } else if path.exists() {
                std::fs::remove_file(path)?;
            }
        }
        Ok(())
    }

    pub fn save(&self) -> std::io::Result<()> {
        let path = preference();
        std::fs::create_dir_all(path.parent().unwrap())?;
        let value = match self {
            Self::Hub(id) => format!("hf:{id}"),
            Self::File(file) => format!("file:{}", file.display()),
        };
        let temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        std::fs::write(temp.path(), value)?;
        temp.persist(path).map_err(|e| e.error)?;
        Ok(())
    }

    pub fn label(&self) -> String {
        match self {
            Self::Hub(id) if id == DEFAULT => "Qwen 2.5 · 1.5B".into(),
            Self::Hub(id) if id == BALANCED => "Qwen 3.5 · 4B · Q4_K_M".into(),
            Self::Hub(id) => id
                .split_once('/')
                .map_or(id.as_str(), |(_, name)| name)
                .to_owned(),
            Self::File(file) => file
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
        }
    }

    pub fn ready(&self) -> bool {
        let Self::Hub(id) = self else {
            return matches!(self, Self::File(path) if path.is_file());
        };
        let Some((repo, quant)) = id.split_once(':') else {
            return false;
        };
        let path = cache(repo).join("snapshots");
        let suffix = format!("-{}.gguf", quant.to_ascii_lowercase());
        std::fs::read_dir(path).is_ok_and(|entries| {
            entries.flatten().any(|snapshot| {
                std::fs::read_dir(snapshot.path()).is_ok_and(|files| {
                    files.flatten().any(|file| {
                        let name = file.file_name().to_string_lossy().to_ascii_lowercase();
                        !name.starts_with("mmproj")
                            && name.ends_with(&suffix)
                            && file.path().is_file()
                    })
                })
            })
        })
    }
}

/// Where llama.cpp keeps a Hugging Face repository.
pub fn cache(repo: &str) -> PathBuf {
    std::env::var_os("HF_HUB_CACHE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("HF_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| glib::user_cache_dir().join("huggingface"))
                .join("hub")
        })
        .join(format!("models--{}", repo.replace('/', "--")))
}

pub fn is_gguf(path: &Path) -> bool {
    use std::io::Read;
    let mut magic = [0; 4];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut magic))
        .is_ok()
        && &magic == b"GGUF"
}
