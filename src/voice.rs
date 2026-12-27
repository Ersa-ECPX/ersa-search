use gtk::prelude::*;
use std::{
    cell::RefCell,
    io::{Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    rc::Rc,
    time::{Duration, Instant},
};

struct Recording {
    child: Child,
    directory: tempfile::TempDir,
    started: Instant,
    samples: std::fs::File,
    last_sound: Option<Instant>,
    cli: PathBuf,
    model: PathBuf,
}

impl Recording {
    fn start() -> Result<Self, &'static str> {
        let checkout = glib::home_dir().join("Dev/whisper.cpp");
        let cli = std::env::var_os("ERSA_WHISPER_CLI")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let local = checkout.join("build/bin/whisper-cli");
                if local.is_file() {
                    local
                } else {
                    PathBuf::from("whisper-cli")
                }
            });
        if glib::find_program_in_path(&cli).is_none() {
            return Err("Install whisper-cli to use voice search");
        }
        let model = std::env::var_os("ERSA_WHISPER_MODEL")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let installed = glib::user_data_dir().join("ersa-search/ggml-base.en.bin");
                if installed.is_file() {
                    installed
                } else {
                    checkout.join("models/ggml-base.en.bin")
                }
            });
        if !model.is_file() {
            return Err("Set ERSA_WHISPER_MODEL to your Whisper model");
        }
        let directory = tempfile::tempdir().map_err(|_| "Could not create a recording")?;
        let output = std::fs::File::create(directory.path().join("speech.raw"))
            .map_err(|_| "Could not create audio file")?;
        let samples = std::fs::File::open(directory.path().join("speech.raw"))
            .map_err(|_| "Could not read audio file")?;
        let child = Command::new("pw-record")
            .args([
                "--raw",
                "--rate",
                "16000",
                "--channels",
                "1",
                "--format",
                "s16",
                "--sample-count",
                "480000",
            ])
            .arg("-")
            .stdin(Stdio::null())
            .stdout(Stdio::from(output))
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|_| "Could not start PipeWire recording")?;
        Ok(Self {
            child,
            directory,
            started: Instant::now(),
            samples,
            last_sound: None,
            cli,
            model,
        })
    }

    /// Reads what has been recorded since last time and returns how loud it was.
    fn listen(&mut self) -> f64 {
        let mut bytes = [0u8; 8192];
        let count = self.samples.read(&mut bytes).unwrap_or(0);
        let power = bytes[..count]
            .chunks_exact(2)
            .map(|pair| {
                let value = f64::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.;
                value * value
            })
            .sum::<f64>();
        let level = (power / (count / 2).max(1) as f64).sqrt();
        if level > 0.012 {
            self.last_sound = Some(Instant::now());
        }
        level
    }

    // A pause after speech ends the recording, as does its length.
    fn done(&mut self) -> bool {
        self.last_sound
            .is_some_and(|time| time.elapsed() >= Duration::from_millis(1200))
            || self.child.try_wait().ok().flatten().is_some()
            || self.started.elapsed() >= Duration::from_secs(30)
    }

    fn transcribe(mut self, wanted: fn() -> bool) -> Result<String, &'static str> {
        if self.child.try_wait().ok().flatten().is_none() {
            unsafe {
                libc::kill(self.child.id() as libc::pid_t, libc::SIGINT);
            }
        }
        if self.child.wait().is_err() {
            return Err("Could not record audio");
        }
        let pcm = std::fs::read(self.directory.path().join("speech.raw"))
            .map_err(|_| "Could not read audio")?;
        if pcm.len() < 3200 || self.last_sound.is_none() {
            return Err("No speech detected");
        }
        let length = pcm.len() as u32;
        let mut wav = std::fs::File::create(self.directory.path().join("speech.wav"))
            .map_err(|_| "Could not prepare audio")?;
        let mut header = b"RIFF".to_vec();
        header.extend((length + 36).to_le_bytes());
        header.extend(b"WAVEfmt ");
        header.extend(16u32.to_le_bytes());
        header.extend(1u16.to_le_bytes());
        header.extend(1u16.to_le_bytes());
        header.extend(16000u32.to_le_bytes());
        header.extend(32000u32.to_le_bytes());
        header.extend(2u16.to_le_bytes());
        header.extend(16u16.to_le_bytes());
        header.extend(b"data");
        header.extend(length.to_le_bytes());
        wav.write_all(&header)
            .and_then(|_| wav.write_all(&pcm))
            .map_err(|_| "Could not prepare audio")?;
        let prefix = self.directory.path().join("transcript");
        let mut whisper = Command::new(&self.cli)
            .arg("-m")
            .arg(&self.model)
            .arg("-f")
            .arg(self.directory.path().join("speech.wav"))
            .args(["-l", "en", "-nt", "-otxt", "-of"])
            .arg(&prefix)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start Whisper")?;
        let status = loop {
            if !wanted() {
                let _ = whisper.kill();
                let _ = whisper.wait();
                return Err("Intelligence disabled");
            }
            if let Some(status) = whisper.try_wait().map_err(|_| "Whisper failed")? {
                break status;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        if !status.success() {
            return Err("Whisper could not transcribe the recording");
        }
        let text = std::fs::read_to_string(prefix.with_extension("txt"))
            .map_err(|_| "Could not read the transcript")?;
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() || text == "[BLANK_AUDIO]" {
            return Err("No speech detected");
        }
        Ok(text)
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// Records one utterance for the desktop and returns its words. `stop` ends the recording early.
pub fn listen(stop: &std::sync::atomic::AtomicBool) -> Result<String, &'static str> {
    let mut session = Recording::start()?;
    loop {
        std::thread::sleep(Duration::from_millis(60));
        session.listen();
        let silent = session.last_sound.is_none() && session.started.elapsed().as_secs() >= 8;
        if stop.load(std::sync::atomic::Ordering::Relaxed) || session.done() || silent {
            break;
        }
    }
    session.transcribe(crate::settings::enabled)
}

fn message(status: &gtk::Label, text: &str) {
    status.set_text(text);
    status.set_visible(true);
}

pub fn connect(
    button: &gtk::Button,
    entry: &gtk::Entry,
    status: &gtk::Label,
    speech: crate::speech::Speech,
    submit: impl Fn(String) + 'static,
) {
    let submit = Rc::new(submit);
    button.set_tooltip_text(Some("Ask Ersa Intelligence"));
    button.set_focusable(false);
    let original_icon = button.child().unwrap();
    let recording = Rc::new(RefCell::new(None::<Recording>));
    let pill = gtk::Box::new(gtk::Orientation::Horizontal, 3);
    pill.set_valign(gtk::Align::Center);
    let bars: Vec<_> = (0..7)
        .map(|_| {
            let bar = gtk::Box::new(gtk::Orientation::Vertical, 0);
            bar.set_valign(gtk::Align::Center);
            bar.add_css_class("voice-bar");
            pill.append(&bar);
            bar
        })
        .collect();
    let stop = gtk::Box::new(gtk::Orientation::Vertical, 0);
    stop.add_css_class("voice-stop");
    stop.set_valign(gtk::Align::Center);
    pill.append(&stop);
    let active = recording.clone();
    let label = status.clone();
    let input = entry.clone();
    button.connect_clicked(move |mic| {
        if !crate::client::enabled() || speech.stop() {
            return;
        }
        let previous = active.borrow_mut().take();
        if let Some(session) = previous {
            mic.remove_css_class("recording");
            mic.set_child(Some(&original_icon));
            mic.set_tooltip_text(Some("Ask Ersa Intelligence"));
            mic.set_sensitive(false);
            message(&label, "Transcribing…");
            let input = input.clone();
            let label = label.clone();
            let mic = mic.clone();
            let original = input.text();
            let submit = submit.clone();
            let task = gio::spawn_blocking(move || session.transcribe(crate::client::enabled));
            glib::spawn_future_local(async move {
                let result = task.await;
                mic.set_sensitive(true);
                if !crate::client::enabled()
                    || !input.is_mapped()
                    || input.text() != original
                    || label.text() != "Transcribing…"
                {
                    return;
                }
                match result {
                    Ok(Ok(text)) => {
                        label.set_visible(false);
                        submit(text);
                    }
                    Ok(Err(error)) => message(&label, error),
                    Err(_) => message(&label, "Voice search failed"),
                }
            });
            return;
        }
        match Recording::start() {
            Ok(session) => {
                *active.borrow_mut() = Some(session);
                label.set_visible(false);
                mic.add_css_class("recording");
                mic.set_child(Some(&pill));
                mic.set_tooltip_text(Some("Stop recording"));
            }
            Err(error) => {
                message(&label, error);
                return;
            }
        }
        let active = active.clone();
        let mic = mic.clone();
        let bars = bars.clone();
        glib::timeout_add_local(Duration::from_millis(60), move || {
            let mut state = active.borrow_mut();
            let Some(session) = state.as_mut() else {
                return glib::ControlFlow::Break;
            };
            let level = session.listen();
            let phase = session.started.elapsed().as_secs_f64() * 10.;
            for (index, bar) in bars.iter().enumerate() {
                let wave = (phase + index as f64).sin().abs();
                let height = 4. + wave * (3. + (level * 180.).min(15.));
                bar.set_size_request(3, height as i32);
            }
            if session.done() {
                drop(state);
                mic.emit_clicked();
                return glib::ControlFlow::Break;
            }
            glib::ControlFlow::Continue
        });
    });
    let label = status.clone();
    let icon = button.child().unwrap();
    button.connect_unmap(move |mic| {
        recording.borrow_mut().take();
        mic.remove_css_class("recording");
        mic.set_child(Some(&icon));
        mic.set_tooltip_text(Some("Ask Ersa Intelligence"));
        label.set_text("");
        label.set_visible(false);
    });
}
