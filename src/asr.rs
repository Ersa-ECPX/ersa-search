//! Local speech recognition. One pack can serve several languages.
use std::path::PathBuf;

pub struct Language {
    pub code: &'static str,
    pub name: &'static str,
    pub pack: &'static str,
}

macro_rules! languages {
    ($($pack:literal => [$($code:literal : $name:literal),+]),+ $(,)?) => {
        pub const LANGUAGES: &[Language] = &[
            $($(Language {code: $code, name: $name, pack: $pack},)+)+
        ];
    };
}

languages! {
    "en-ru-uk" => ["en": "English", "ru": "Russian", "uk": "Ukrainian"],
    "hi-mr-ur" => ["hi-Deva": "Hindi", "mr-Deva": "Marathi", "ur": "Urdu"],
    "bn" => ["bn": "Bengali"],
    "gu-bn-pa-si-or-as" => ["gu": "Gujarati", "pa": "Punjabi", "si": "Sinhala", "or": "Odia", "as": "Assamese"],
    "ta-te-kn-ml" => ["ta": "Tamil", "te": "Telugu", "kn": "Kannada", "ml": "Malayalam"],
    "ar" => ["ar": "Arabic"],
    "am" => ["am": "Amharic"],
    "be" => ["be": "Belarusian"],
    "bg-sr-hr-bs-sl-mk" => ["bg": "Bulgarian", "sr": "Serbian", "hr": "Croatian", "bs": "Bosnian", "sl": "Slovenian", "mk": "Macedonian"],
    "el" => ["el": "Greek"],
    "en-es-it-pt" => ["es": "Spanish", "it": "Italian", "pt": "Portuguese"],
    "fa" => ["fa": "Persian"],
    "en-km" => ["km": "Khmer"],
    "fr-de" => ["fr": "French", "de": "German"],
    "he" => ["he": "Hebrew"],
    "hu-fi-et" => ["hu": "Hungarian", "fi": "Finnish", "et": "Estonian"],
    "id-ms" => ["id": "Indonesian", "ms": "Malay"],
    "ja" => ["ja": "Japanese"],
    "ka-hy" => ["ka": "Georgian", "hy": "Armenian"],
    "kk-ky" => ["kk": "Kazakh", "ky": "Kyrgyz"],
    "ko" => ["ko": "Korean"],
    "ku" => ["ku": "Kurdish"],
    "lt-lv" => ["lt": "Lithuanian", "lv": "Latvian"],
    "mn" => ["mn": "Mongolian"],
    "my" => ["my": "Burmese"],
    "nl-sv-no-da-is-af" => ["nl": "Dutch", "sv": "Swedish", "no": "Norwegian", "da": "Danish", "is": "Icelandic", "af": "Afrikaans"],
    "pl-cs-sk" => ["pl": "Polish", "cs": "Czech", "sk": "Slovak"],
    "ro-sq" => ["ro": "Romanian", "sq": "Albanian"],
    "tg" => ["tg": "Tajik"],
    "th-lo" => ["th": "Thai", "lo": "Lao"],
    "tk" => ["tk": "Turkmen"],
    "tr-az" => ["tr": "Turkish", "az": "Azerbaijani"],
    "tt-ba" => ["tt": "Tatar", "ba": "Bashkir"],
    "uz" => ["uz": "Uzbek"],
    "vi" => ["vi": "Vietnamese"],
    "yue" => ["yue": "Cantonese"],
    "zh" => ["zh": "Chinese"],
}

fn preference() -> PathBuf {
    glib::user_config_dir().join("ersa-search/voice-language")
}

pub fn selected() -> &'static Language {
    let code = std::fs::read_to_string(preference()).unwrap_or_default();
    LANGUAGES
        .iter()
        .find(|lang| lang.code == code.trim())
        .unwrap_or(&LANGUAGES[0])
}

pub fn choose(code: &str) -> Result<(), &'static str> {
    if !LANGUAGES.iter().any(|lang| lang.code == code) {
        return Err("Unknown voice language.");
    }
    let path = preference();
    std::fs::create_dir_all(path.parent().unwrap())
        .map_err(|_| "Could not save voice language.")?;
    std::fs::write(path, code).map_err(|_| "Could not save voice language.")
}

pub fn directory() -> PathBuf {
    glib::user_data_dir().join("ersa-search/tinyasr")
}

impl Language {
    pub fn model(&self) -> PathBuf {
        directory().join(format!("{}.tzf", self.pack))
    }

    pub fn ready(&self) -> bool {
        self.model().is_file() && directory().join("silero_vad.onnx").is_file()
    }

    pub fn transcribe(&self, pcm: &[u8], wanted: fn() -> bool) -> Result<String, &'static str> {
        if !wanted() {
            return Err("Intelligence disabled");
        }
        let asr =
            std::fs::read(self.model()).map_err(|_| "Download this language in Voice settings")?;
        let vad = std::fs::read(directory().join("silero_vad.onnx"))
            .map_err(|_| "Missing voice detector")?;
        let mut models = tinyasr::Models::load(tinyasr::Files {
            asr: &asr,
            vad: &vad,
        })
        .map_err(|_| "Could not load TinyASR models")?;
        drop(asr);
        drop(vad);
        models.set_threads(2);
        let languages = models.langs();
        let language = languages
            .iter()
            .copied()
            .find(|code| *code == self.code)
            .or_else(|| {
                languages
                    .iter()
                    .copied()
                    .find(|code| code.split('-').next() == Some(self.code))
            })
            .ok_or("This pack does not support the selected language")?;
        let samples: Vec<f32> = pcm
            .chunks_exact(2)
            .map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0)
            .collect();
        let mut text = String::new();
        for words in
            tinyasr::Transcription::new(&models, &samples, &[language], tinyasr::DEFAULT_BEAM)
        {
            if !wanted() {
                return Err("Intelligence disabled");
            }
            for word in words {
                if !text.is_empty() && !word.join {
                    text.push(' ');
                }
                text.push_str(&word.text);
            }
        }
        if text.trim().is_empty() {
            return Err("No speech detected");
        }
        Ok(text)
    }
}
