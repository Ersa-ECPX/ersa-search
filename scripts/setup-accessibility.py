"""Register Ersa as a selectable Speech Dispatcher output for this user."""
import filecmp
import os
from pathlib import Path
import shutil
import subprocess

data = Path(os.getenv("XDG_DATA_HOME", Path.home() / ".local/share")) / "ersa-search"
config = Path(os.getenv("XDG_CONFIG_HOME", Path.home() / ".config")) / "speech-dispatcher"
main = config / "speechd.conf"
module = config / "modules/ersa.conf"
source = Path(__file__).resolve().parent
if not shutil.which("speech-dispatcher") or not shutil.which("pw-play"):
    raise SystemExit("Install Speech Dispatcher and PipeWire tools first.")
service = data / "piper-service.py"
if (not (data / "voices/en_US-lessac-medium.onnx").is_file()
        or not service.is_file()
        or not filecmp.cmp(source / "piper-service.py", service, shallow=False)):
    subprocess.run(["sh", source / "setup-piper.sh"], check=True)
if main.exists() and any(line.strip().startswith('AddModule "ersa"') and
                         '"ersa.conf"' not in line for line in main.read_text().splitlines()):
    raise SystemExit("A different Ersa module is already configured.")
module.parent.mkdir(parents=True, exist_ok=True)
if source != data.resolve():
    shutil.copyfile(source / "ersa-speech.py", data / "ersa-speech.py")
module.write_text(r"""GenericExecuteSynth "printf %s \'$DATA\' | python3 \"${XDG_DATA_HOME:-$HOME/.local/share}/ersa-search/ersa-speech.py\" $RATE $VOLUME"
GenericCmdDependency "python3"
GenericDefaultCharset "utf-8"
GenericRateForceInteger 1
GenericRateMultiply 1
GenericRateAdd 0
GenericVolumeForceInteger 1
GenericVolumeMultiply 0.5
GenericVolumeAdd 50
AddVoice "en" "FEMALE1" "Lessac"
""")
if not main.exists():
    shutil.copyfile("/etc/speech-dispatcher/speechd.conf", main)
line = 'AddModule "ersa" "sd_generic" "ersa.conf"'
# A single explicit AddModule disables Speech Dispatcher's automatic discovery.
# Keep the standard screen reader voice available when starting from defaults.
lines = main.read_text().splitlines()
if not any(item.lstrip().startswith("AddModule ") and item != line for item in lines):
    if shutil.which("espeak-ng"):
        with main.open("a") as stream:
            stream.write('\nAddModule "espeak-ng" "sd_espeak-ng" "espeak-ng.conf"\n')
            if not any(item.lstrip().startswith("DefaultModule ") for item in lines):
                stream.write("DefaultModule espeak-ng\n")
if line not in lines:
    with main.open("a") as stream:
        stream.write(f"\n{line}\n")
# Keep the socket available to screen readers even when Intelligence is off.
subprocess.run(["systemctl", "--user", "enable", "--now", "ersa-piper.socket"], check=True)
(data / "accessibility.enabled").touch()
if subprocess.run(["systemctl", "--user", "is-active", "--quiet", "speech-dispatcher.service"]).returncode == 0:
    subprocess.run(["systemctl", "--user", "reload", "speech-dispatcher.service"], check=True)
