"""Run with python -B -m unittest test_release. Ableton is optional."""

import io
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in (*release.TRAINER_FILES, *release.KIT_EXTRAS.values(),
                     "bridge/song.mid", "ableton/SMK37/__pycache__/local.pyc",
                     "trainer/smk_compositions.json", ".personal-midi/private.midi"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"sample\r\n")
        (self.root / "trainer/smk_trainer.js").write_bytes(b'var VERSION = "1.2.3";\n')
        self.plugin = self.root / "dist/smk-trainer-1.2.3.zip"
        self.kit = self.root / "dist/smk37-kit-1.2.3.zip"

    def build_device(self, dest):
        dest.mkdir()
        device = dest / "SMK Trainer.amxd"
        device.write_bytes(b"\x00\r\n\xff")
        script = dest / "smk_trainer.js"
        script.write_bytes((self.root / "trainer/smk_trainer.js").read_bytes())
        (dest / "smk_compositions.json").write_bytes(b"private")
        return device, script

    def package(self, version="1.2.3"):
        with patch.object(release, "ROOT", self.root), patch.object(release.build, "build", self.build_device), \
                patch.object(sys, "argv", ["release.py", version]), patch.object(sys, "stdout", io.StringIO()):
            release.main()

    def test_public_contents_and_reproducibility(self):
        self.package()
        with zipfile.ZipFile(self.plugin) as plugin, zipfile.ZipFile(self.kit) as kit:
            self.assertCountEqual(plugin.namelist(), [
                "SMK Trainer/SMK Trainer.amxd", "SMK Trainer/smk_trainer.js",
                "trainer/import_compositions.py", "INSTALL.md", "INSTALL.en.md",
                "COMMERCIAL.md", "LICENSE.md", "THIRD_PARTY_NOTICES.md",
            ])
            self.assertCountEqual(kit.namelist(), plugin.namelist() + [
                "SMK37 Remote Script/SMK37/__init__.py", "SMK37 Remote Script/SMK37/SMK37.py",
                "Bluetooth Bridge/smk37-bridge.ico", "Bluetooth Bridge/start-bridge.cmd",
                "Bluetooth Bridge/start-bridge.ps1", "SMK-37-Bluetooth-MIDI.md", "SMK-37-Bluetooth-MIDI.en.md",
            ])
            self.assertEqual(plugin.read("SMK Trainer/SMK Trainer.amxd"), b"\x00\r\n\xff")
            for name in plugin.namelist():
                self.assertEqual(plugin.read(name), kit.read(name))

        before = self.plugin.read_bytes(), self.kit.read_bytes()
        for name in ("INSTALL.md", "bridge/start-bridge.cmd"):
            path = self.root / name
            path.write_bytes(b"sample\n")
            os.utime(path, (1_000_000_000, 1_000_000_000))
        self.package()
        self.assertEqual(before, (self.plugin.read_bytes(), self.kit.read_bytes()))

    def test_no_partial_release(self):
        with self.assertRaises(SystemExit):
            self.package("1.2.4")
        self.assertFalse(self.plugin.parent.exists())
        (self.root / "bridge/start-bridge.cmd").unlink()
        with self.assertRaises(FileNotFoundError):
            self.package()
        self.assertEqual(list(self.plugin.parent.iterdir()), [])
