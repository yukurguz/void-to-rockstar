"""Pack the standalone SMK Trainer plug-in and the complete SMK-37 kit into dist/.

Usage:  python -B release.py <version>      e.g.  python -B release.py 0.14.0
"""

import re
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT / "trainer"))

import build  # noqa: E402  (trainer/build.py)

# Only these files and the two device outputs are public. Local libraries,
# MIDI files and interpreter caches can live alongside the sources.
TRAINER_FILES = (
    "INSTALL.md", "INSTALL.en.md", "THIRD_PARTY_NOTICES.md", "LICENSE.md", "COMMERCIAL.md",
    "trainer/import_compositions.py",
)
KIT_EXTRAS = {
    "SMK37 Remote Script/SMK37/__init__.py": "ableton/SMK37/__init__.py",
    "SMK37 Remote Script/SMK37/SMK37.py": "ableton/SMK37/SMK37.py",
    "Bluetooth Bridge/smk37-bridge.ico": "bridge/smk37-bridge.ico",
    "Bluetooth Bridge/start-bridge.cmd": "bridge/start-bridge.cmd",
    "Bluetooth Bridge/start-bridge.ps1": "bridge/start-bridge.ps1",
    "SMK-37-Bluetooth-MIDI.md": "SMK-37-Bluetooth-MIDI.md",
    "SMK-37-Bluetooth-MIDI.en.md": "SMK-37-Bluetooth-MIDI.en.md",
}


def trainer_version():
    """The number the trainer shows on its panel."""
    source = (ROOT / "trainer" / "smk_trainer.js").read_text(encoding="utf-8")
    found = re.search(r'^var VERSION = "([^"]+)";', source, re.MULTILINE)
    return found.group(1) if found else None


def write_archive(archive, files):
    """Make ZIP bytes independent of checkout timestamps, modes and core.autocrlf."""
    with zipfile.ZipFile(archive, "w") as packed:
        for name, path in sorted(files.items()):
            data = path.read_bytes()
            if path.suffix in (".md", ".py", ".cmd", ".ps1", ".js"):
                data = data.replace(b"\r\n", b"\n")
                if path.suffix in (".cmd", ".ps1", ".js"):
                    data = data.replace(b"\n", b"\r\n")
            info = zipfile.ZipInfo(name)  # Fixed ZIP epoch, no local timestamps.
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            packed.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(archive) as packed:
        bad = packed.testzip()
        if bad is not None:
            raise zipfile.BadZipFile(f"{archive.name}: CRC check failed for {bad}")
        print(archive.name, archive.stat().st_size, "bytes")
        for info in packed.infolist():
            print("%9d  %s" % (info.file_size, info.filename))


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    version = sys.argv[1]
    shown = trainer_version()
    if shown != version:
        sys.exit("The trainer calls itself %s, not %s: set VERSION in trainer/smk_trainer.js first." % (shown, version))
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dist) as temp:
        staging = Path(temp)
        device, script = build.build(staging / "SMK Trainer")
        trainer = {name: ROOT / name for name in TRAINER_FILES}
        trainer["SMK Trainer/SMK Trainer.amxd"] = device
        trainer["SMK Trainer/smk_trainer.js"] = script
        kit = trainer.copy()
        kit.update({name: ROOT / source for name, source in KIT_EXTRAS.items()})

        plugin_zip = staging / f"smk-trainer-{version}.zip"
        kit_zip = staging / f"smk37-kit-{version}.zip"
        write_archive(plugin_zip, trainer)
        write_archive(kit_zip, kit)
        # Keep the previous release intact if either build or CRC check fails.
        for archive in (plugin_zip, kit_zip):
            archive.replace(dist / archive.name)


if __name__ == "__main__":
    main()
