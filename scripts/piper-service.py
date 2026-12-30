"""Serve one local voice over the systemd user socket, one request per connection."""
import io
import os
from pathlib import Path
import socket
import sys
import wave

from piper_tts import PiperVoice, SynthesisConfig

MAX_TEXT = 16_384
SPEECH = SynthesisConfig(sentence_silence=0.18)


def serve():
    if os.environ.get("LISTEN_PID") != str(os.getpid()) or os.environ.get("LISTEN_FDS") != "1":
        raise RuntimeError("Start this service via ersa-piper.socket")
    path = Path(__file__).parent / "voices/en_US-lessac-medium.onnx"
    voice = PiperVoice.load(str(path))
    with socket.socket(fileno=3) as listener:
        listener.settimeout(300)
        while True:
            try:
                connection, _ = listener.accept()
            except socket.timeout:
                return
            with connection:
                connection.settimeout(10)
                try:
                    with connection.makefile("rb") as source:
                        data = source.read(MAX_TEXT + 8)
                    config = SPEECH
                    if data.startswith(b"\0"):
                        rate, data = data[1:].split(b"\n", 1)
                        speed = max(-100, min(100, int(rate)))
                        config = SynthesisConfig(
                            sentence_silence=0.18, length_scale=2 ** (-speed / 100)
                        )
                    if not data or len(data) > MAX_TEXT:
                        continue
                    audio = io.BytesIO()
                    with wave.open(audio, "wb") as wav:
                        voice.synthesize_wav(data.decode("utf-8"), wav, syn_config=config)
                    connection.sendall(audio.getbuffer())
                except (OSError, ValueError, RuntimeError, TypeError, wave.Error) as error:
                    print(f"Speech request failed: {type(error).__name__}", file=sys.stderr)


if __name__ == "__main__":
    serve()
