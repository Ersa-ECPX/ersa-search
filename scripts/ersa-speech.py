"""Speech Dispatcher bridge to the same local Piper voice used by Ersa."""
import os
from pathlib import Path
import socket
import subprocess
import sys


def speak():
    text = sys.stdin.buffer.read()
    if not text.strip():
        return
    rate = max(-100, min(100, int(sys.argv[1])))
    volume = max(0, min(100, int(sys.argv[2])))
    path = Path(os.environ["XDG_RUNTIME_DIR"]) / "ersa-piper.sock"
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(30)
        connection.connect(str(path))
        connection.sendall(f"\0{rate}\n".encode() + text)
        connection.shutdown(socket.SHUT_WR)
        with connection.makefile("rb") as audio:
            wav = audio.read()
    if not wav.startswith(b"RIFF"):
        raise SystemExit("Piper returned no audio")
    subprocess.run(
        ["pw-play", "--media-role=Accessibility", f"--volume={volume / 100}", "-"],
        input=wav, check=True,
    )


if __name__ == "__main__":
    speak()
