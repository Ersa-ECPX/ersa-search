//! Local speech playback. Only voice requests opt in.
use gtk::prelude::*;
use std::{
    cell::RefCell,
    io::{Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    path::PathBuf,
    process::{Child, Command, Stdio},
    rc::Rc,
    sync::mpsc,
    time::Duration,
};

struct Playback {
    id: u64,
    child: Option<Child>,
    service: Option<(UnixStream, mpsc::Receiver<bool>)>,
    temp: tempfile::TempDir,
    synthesizing: bool,
}

impl Drop for Playback {
    fn drop(&mut self) {
        if let Some((socket, _)) = &self.service {
            let _ = socket.shutdown(Shutdown::Both);
        }
        if let Some(child) = &mut self.child {
            if child.try_wait().ok().flatten().is_none() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

/// What is worth reading aloud: no addresses or markup, and only as many whole sentences as stay brief.
fn spoken(text: &str) -> String {
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|word| !word.contains("://"))
        .map(|word| word.trim_matches(['*', '`', '#', '|']))
        .filter(|word| !word.is_empty() && *word != "-")
        .collect();
    let mut brief = String::new();
    for word in words {
        brief.push_str(word);
        brief.push(' ');
        let ended = word.ends_with(['.', '!', '?']);
        if (brief.len() > 400 && ended) || brief.len() > 700 {
            break;
        }
    }
    brief.trim_end().to_owned()
}

fn synthesize(text: &str) -> Result<Playback, &'static str> {
    let text = &spoken(text);
    let data = glib::user_data_dir().join("ersa-search");
    let model = std::env::var_os("ERSA_PIPER_MODEL")
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("voices/en_US-lessac-medium.onnx"));
    if !model.is_file() || !model.with_extension("onnx.json").is_file() {
        return Err("Voice unavailable · Run the Piper setup");
    }
    if std::env::var_os("ERSA_PIPER_CLI").is_none()
        && std::env::var_os("ERSA_PIPER_MODEL").is_none()
    {
        if let Ok(socket) = UnixStream::connect(glib::user_runtime_dir().join("ersa-piper.sock")) {
            return request_voice(socket, text);
        }
    }
    let mut command = if let Some(executable) = std::env::var_os("ERSA_PIPER_CLI") {
        Command::new(executable)
    } else {
        let python = data.join("piper/bin/python");
        let mut command = Command::new(if python.is_file() {
            python
        } else {
            PathBuf::from("python3")
        });
        command.args(["-m", "piper_tts"]);
        command
    };
    let temp = tempfile::tempdir().map_err(|_| "Could not prepare speech")?;
    let input = temp.path().join("text");
    std::fs::write(&input, text).map_err(|_| "Could not prepare speech")?;
    let child = command
        .arg("-m")
        .arg(model)
        .arg("-f")
        .arg(temp.path().join("reply.wav"))
        .arg("--input-file")
        .arg(input)
        .args(["--sentence-silence", "0.18"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|_| "Could not start Piper")?;
    Ok(Playback {
        id: 0,
        child: Some(child),
        service: None,
        temp,
        synthesizing: true,
    })
}

fn request_voice(socket: UnixStream, text: &str) -> Result<Playback, &'static str> {
    let temp = tempfile::tempdir().map_err(|_| "Could not prepare speech")?;
    let mut stream = socket
        .try_clone()
        .map_err(|_| "Could not connect to Piper")?;
    let (send, receive) = mpsc::channel();
    let mut output = std::fs::File::create(temp.path().join("reply.wav"))
        .map_err(|_| "Could not prepare speech")?;
    let text = text.to_owned();
    std::thread::spawn(move || {
        let result = (|| -> std::io::Result<bool> {
            stream.set_read_timeout(Some(Duration::from_secs(60)))?;
            stream.set_write_timeout(Some(Duration::from_secs(5)))?;
            stream.write_all(text.as_bytes())?;
            stream.shutdown(Shutdown::Write)?;
            let count = std::io::copy(&mut stream.take(32 * 1024 * 1024), &mut output)?;
            Ok(count > 44 && count < 32 * 1024 * 1024)
        })();
        let _ = send.send(result.unwrap_or(false));
    });
    Ok(Playback {
        id: 0,
        child: None,
        service: Some((socket, receive)),
        temp,
        synthesizing: true,
    })
}

impl Playback {
    fn advance(&mut self) -> Result<bool, &'static str> {
        if let Some((_, receiver)) = &self.service {
            match receiver.try_recv() {
                Ok(true) => self.service = None,
                Err(mpsc::TryRecvError::Empty) => return Ok(true),
                _ => return Err("Piper could not generate speech"),
            }
        } else if let Some(child) = &mut self.child {
            let Some(status) = child.try_wait().map_err(|_| "Speech playback failed")? else {
                return Ok(true);
            };
            if !status.success() {
                return Err("Speech playback failed");
            }
            if !self.synthesizing {
                return Ok(false);
            }
        }
        self.child = Some(
            Command::new("pw-play")
                .arg(self.temp.path().join("reply.wav"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit())
                .spawn()
                .map_err(|_| "Could not start PipeWire playback")?,
        );
        self.synthesizing = false;
        Ok(true)
    }
}

/// Reads text aloud for the desktop, until it ends or `stop` is set.
pub fn say(text: &str, stop: &std::sync::atomic::AtomicBool) -> Result<(), &'static str> {
    let mut playback = synthesize(text)?;
    while !stop.load(std::sync::atomic::Ordering::Relaxed) && playback.advance()? {
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

#[derive(Clone, Default)]
pub struct Speech(Rc<RefCell<Option<Playback>>>);

impl Speech {
    pub fn stop(&self) -> bool {
        self.0.borrow_mut().take().is_some()
    }

    pub fn speak(&self, text: &str, mic: &gtk::Button, status: &gtk::Label) {
        self.stop();
        let mut playback = match synthesize(text) {
            Ok(playback) => playback,
            Err(error) => {
                status.set_text(error);
                status.set_visible(true);
                return;
            }
        };
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        playback.id = id;
        *self.0.borrow_mut() = Some(playback);
        mic.set_tooltip_text(Some("Stop speaking"));
        mic.add_css_class("speaking");
        let speech = self.clone();
        let mic = mic.clone();
        let status = status.clone();
        glib::timeout_add_local(Duration::from_millis(50), move || {
            let result = speech
                .0
                .borrow_mut()
                .as_mut()
                .filter(|playback| playback.id == id)
                .map(Playback::advance);
            if result.is_none() && speech.0.borrow().is_some() {
                return glib::ControlFlow::Break;
            }
            if matches!(result, Some(Ok(true))) {
                return glib::ControlFlow::Continue;
            }
            speech.stop();
            mic.remove_css_class("speaking");
            if !mic.has_css_class("recording") {
                mic.set_tooltip_text(Some("Ask Ersa Intelligence"));
            }
            if let Some(Err(error)) = result {
                status.set_text(error);
                status.set_visible(true);
            }
            glib::ControlFlow::Break
        });
    }
}

#[cfg(test)]
mod tests {
    use super::spoken;

    #[test]
    fn speech_is_brief_and_plain() {
        assert_eq!(
            spoken("## Kernel\n- **7.3** is out: https://kernel.org"),
            "Kernel 7.3 is out:"
        );
        assert!(spoken(&"This is a sentence. ".repeat(200)).len() < 430);
    }
}
