"""Synthetic QQ installation publication/reuse checks; never open a real QQ app or account."""
import hashlib
import importlib.util
import json
from pathlib import Path
import plistlib
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("qq_prepare_fixture", Path(__file__).with_name("prepare_macos.py"))
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class QQPreparationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="qq-install-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.source = self.root / "Official.app"
        self.output = self.root / "Bridge.app"
        self.state = self.root / "state"
        resources = self.source / "Contents/Resources/app"
        resources.mkdir(parents=True)
        binary = self.source / prepare.EXECUTABLE_PATH
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b"synthetic QQ executable")
        (self.source / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": prepare.QQ_BUNDLE,
            "CFBundleShortVersionString": prepare.SUPPORTED_BUILD[0],
            "CFBundleVersion": prepare.SUPPORTED_BUILD[1], "CFBundleExecutable": "QQ"}))
        (self.source / prepare.PACKAGE_PATH).write_text(json.dumps({"main": prepare.APP_ENTRY}) + "\n")
        self.archive = resources / "application.asar"
        self.archive.write_bytes(b"synthetic signed QQ resource archive")
        self.calls = []

    def run_platform_tool(self, *args):
        self.calls.append(args)
        if args[0] == "/usr/bin/ditto":
            shutil.copytree(args[1], args[2])

    def install(self):
        with patch.object(prepare.platform, "system", return_value="Darwin"), \
                patch.object(prepare.platform, "machine", return_value="arm64"), \
                patch.object(prepare, "run", side_effect=self.run_platform_tool):
            return prepare.prepare(self.source, self.output, self.state, "123", 1000)

    def test_generated_entry_keeps_existing_installed_bytes(self):
        helper = Path(prepare.__file__).with_name("entry.cjs").read_bytes()
        launcher = b"require('./application.asar/app_launcher/index.js');\n"
        self.assertNotIn(launcher, helper)
        self.assertEqual(prepare.bridge_entry(), helper + launcher)

    def test_install_and_reuse_verify_complete_generated_entry(self):
        original_archive = self.archive.read_bytes()
        settings = self.install()
        entry = self.output / prepare.ENTRY_PATH
        self.assertEqual(entry.read_bytes(), prepare.bridge_entry())
        self.assertEqual(settings["entrySha256"], hashlib.sha256(entry.read_bytes()).hexdigest())
        self.assertEqual((self.output / prepare.ARCHIVE_PATH).read_bytes(), original_archive)
        self.assertEqual(json.loads((self.output / prepare.PACKAGE_PATH).read_text())["main"], "./" + prepare.BRIDGE_ENTRY)
        pinned = (settings["sha256"], settings["entrySha256"])
        with patch.object(prepare, "run", side_effect=self.run_platform_tool):
            self.assertEqual(prepare.reuse(self.output, self.state, "123", 1000, pinned), settings)
            self.assertEqual(prepare.reuse(self.output, self.state, "123", 1000, pinned), settings)
            entry.write_bytes(entry.read_bytes() + b"// changed\n")
            with self.assertRaisesRegex(ValueError, "pinned installation"):
                prepare.reuse(self.output, self.state, "123", 1000, pinned)
        self.assertEqual(self.archive.read_bytes(), original_archive)

    def test_missing_original_archive_leaves_no_prepared_copy(self):
        self.archive.unlink()
        with self.assertRaisesRegex(ValueError, "Unexpected QQ bundle layout"):
            self.install()
        self.assertFalse(self.output.exists())
        self.assertFalse(self.state.exists())

    def test_failed_signature_verification_leaves_no_partial_destination(self):
        def fail_signing(*args):
            if args[0] == "/usr/bin/codesign" and "--sign" in args:
                raise RuntimeError("synthetic signing failure")
            self.run_platform_tool(*args)
        with patch.object(prepare.platform, "system", return_value="Darwin"), \
                patch.object(prepare.platform, "machine", return_value="arm64"), \
                patch.object(prepare, "run", side_effect=fail_signing):
            with self.assertRaisesRegex(RuntimeError, "synthetic signing failure"):
                prepare.prepare(self.source, self.output, self.state, "123", 1000)
        self.assertFalse(self.output.exists())
        self.assertFalse(list(self.root.glob(".cantilune-qq-*")))
        self.assertEqual(self.archive.read_bytes(), b"synthetic signed QQ resource archive")


if __name__ == "__main__":
    unittest.main()
