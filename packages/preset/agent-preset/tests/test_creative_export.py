"""Creative export argument and artifact checks with no desktop applications required."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "skills/creative-export/scripts/export.py"
SPEC = importlib.util.spec_from_file_location("creative_export", SCRIPT)
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class CreativeExport(unittest.TestCase):
    def test_arguments(self):
        cases = [
            ("blender", ".blend", ".png", "--disable-autoexec"),
            ("kicad", ".kicad_sch", ".pdf", "sch"),
            ("krita", ".kra", ".png", "--export-filename"),
            ("libreoffice", ".odt", ".pdf", "--headless"),
            ("inkscape", ".svg", ".pdf", "--export-filename="),
            ("freecad", ".step", ".stl", "solid.exportStl"),
        ]
        for app, suffix, extension, flag in cases:
            with self.subTest(app=app):
                source = Path.cwd() / ("draft 'A' & 1" + suffix)
                args, output, console = runner.command(app, source, Path.cwd() / ("target" + extension))
                self.assertEqual(output.suffix, extension)
                if console:
                    compile(console, "<console>", "exec")
                    self.assertIn(flag, console.decode())
                    self.assertIn(ascii(str(source)), console.decode())
                else:
                    self.assertIn(str(source), args)
                    self.assertTrue(any(arg.startswith(flag) for arg in args))

    def test_refuse_wrong_application_or_format(self):
        with self.assertRaises(ValueError):
            runner.installed("kicad", "/bin/sh")
        with self.assertRaises(ValueError):
            runner.export("kicad", SCRIPT, "preview.pdf")

    def test_publish_only_valid_output_and_never_replace(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(runner, "installed", return_value="/usr/bin/inkscape"), \
                patch.object(runner.subprocess, "run") as run:
            source = Path(folder) / "sample.svg"
            source.write_text("<svg/>")
            target = Path(folder) / "sample.pdf"
            def write(payload):
                def fake(args, **kwargs):
                    self.assertNotIn("shell", kwargs)
                    Path(args[-1].split("=", 1)[1]).write_bytes(payload)
                    return runner.subprocess.CompletedProcess(args, 0)
                return fake
            run.side_effect = write(b"not a real pdf document")
            with self.assertRaises(ValueError):
                runner.export("inkscape", source, target)
            self.assertFalse(target.exists())
            run.side_effect = write(b"%PDF-1.7\nexample\n%%EOF")
            runner.export("inkscape", source, target)
            with self.assertRaises(FileExistsError):
                runner.export("inkscape", source, target)
            self.assertEqual(run.call_count, 2)
            self.assertEqual(source.read_text(), "<svg/>")
            self.assertEqual(len(list(Path(folder).iterdir())), 2)


if __name__ == "__main__":
    unittest.main()
