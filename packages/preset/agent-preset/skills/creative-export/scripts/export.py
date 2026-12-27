"""Export one explicitly selected creative file with an installed desktop application."""
import argparse
import json
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tempfile


# CLI names, optional macOS bundle path, source formats, target formats.
TOOLS = {
    "blender": (("blender",), "Blender.app/Contents/MacOS/Blender", (".blend",), (".png",)),
    "freecad": (("FreeCADCmd", "freecadcmd"), "FreeCAD.app/Contents/MacOS/FreeCADCmd", (".step", ".stp"), (".stl",)),
    "kicad": (("kicad-cli",), "KiCad/KiCad.app/Contents/MacOS/kicad-cli", (".kicad_sch",), (".pdf",)),
    "libreoffice": (("soffice", "libreoffice"), "LibreOffice.app/Contents/MacOS/soffice",
                    (".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"), (".pdf",)),
    "krita": (("krita",), "krita.app/Contents/MacOS/krita", (".kra",), (".png",)),
    "inkscape": (("inkscape",), "Inkscape.app/Contents/MacOS/inkscape", (".svg",), (".png", ".pdf")),
}


def installed(app, override=None):
    """Resolve a declared executable without running it or searching the working directory."""
    names, mac, _, _ = TOOLS[app]
    if override:
        path = Path(override)
        if not path.is_absolute() or path.name.lower().removesuffix(".exe") not in [n.lower() for n in names]:
            raise ValueError("expected an absolute path to the selected application")
        candidates = [path]
    else:
        candidates = [Path("/Applications", mac)] if sys.platform == "darwin" else []
        for entry in os.get_exec_path():
            folder = Path(entry)
            if folder.is_absolute() and folder.resolve() != Path.cwd():
                candidates.extend(folder / (name + (".exe" if os.name == "nt" else "")) for name in names)
    return next((path for path in candidates if path.is_file() and os.access(path, os.X_OK)), None)


def command(app, source, output):
    """Build fixed arguments, expected artifact and optional console input for one conversion."""
    if app == "blender":
        args = ["--background", "--factory-startup", "--disable-autoexec", str(source),
                "--render-output", str(output.parent / "frame-####"), "--render-format", "PNG", "--render-frame", "1"]
        return args, output.parent / "frame-0001.png", None
    if app == "freecad":
        script = ("import Part\nsolid = Part.Shape()\nsolid.read(" + ascii(str(source)) + ")\n"
                  "solid.exportStl(" + ascii(str(output)) + ")\n")
        return [], output, script.encode("ascii")
    if app == "kicad":
        args = ["sch", "export", "pdf", "--output", str(output), str(source)]
    elif app == "libreoffice":
        args = ["-env:UserInstallation=" + (output.parent / "profile").as_uri(),
                "--headless", "--convert-to", "pdf", "--outdir", str(output.parent), str(source)]
        output = output.parent / (source.stem + ".pdf")
    elif app == "krita":
        args = [str(source), "--export", "--export-filename", str(output)]
    elif app == "inkscape":
        args = [str(source), "--export-filename=" + str(output)]
    else:
        raise ValueError("unknown export application")
    return args, output, None


def verify(path):
    """Check basic output signatures and reject links, empty files and zero-triangle binary meshes."""
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size < 16:
        raise ValueError("application produced no usable file")
    with path.open("rb") as stream:
        header = stream.read(96)
    if path.suffix == ".pdf":
        valid = header.startswith(b"%PDF-")
    elif path.suffix == ".png":
        valid = header.startswith(b"\x89PNG\r\n\x1a\n") and header[12:16] == b"IHDR"
    else:
        valid = (header.lstrip().startswith(b"solid") and b"facet" in header) or (
            len(header) >= 84 and info.st_size > 84 and info.st_size == 84 + 50 * struct.unpack("<I", header[80:84])[0])
    if not valid:
        raise ValueError("unexpected export format")


def export(app, source, destination, override=None):
    """Stage beside the destination and publish with exclusive creation after validation."""
    source = Path(source).resolve(strict=True)
    destination = Path(destination).absolute()
    _, _, inputs, outputs = TOOLS[app]
    if not source.is_file() or source.suffix.lower() not in inputs or destination.suffix.lower() not in outputs:
        raise ValueError("unsupported input or output type")
    if os.path.lexists(destination):
        raise FileExistsError("choose a new destination")
    executable = installed(app, override)
    if executable is None:
        raise FileNotFoundError("install or select " + app + " in the current computer")
    with tempfile.TemporaryDirectory(prefix=".orsus-export-", dir=destination.parent) as folder:
        stage = Path(folder)
        args, artifact, console = command(app, source, stage / ("export" + destination.suffix.lower()))
        result = subprocess.run([str(executable), *args], input=console or b"", cwd=stage,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300, check=False)
        if result.returncode:
            raise ValueError(f"{app} exited with code {result.returncode}. Check the file and application requirements.")
        verify(artifact)
        os.link(artifact, destination)
    return {"application": app, "output": str(destination), "bytes": destination.stat().st_size}


def main():
    """List without launching any tool or export one user-requested file."""
    parser = argparse.ArgumentParser(allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--list", action="store_true")
    mode.add_argument("--export", nargs=3, metavar=("APP", "INPUT", "OUTPUT"))
    parser.add_argument("--tool-path")
    args = parser.parse_args()
    if args.list:
        if args.tool_path:
            parser.error("--tool-path requires --export")
        result = {app: installed(app) for app in TOOLS}
    else:
        if args.export[0] not in TOOLS:
            parser.error("choose an application from --list")
        result = export(*args.export, args.tool_path)
    print(json.dumps(result, default=str))


if __name__ == "__main__":
    try:
        main()
    except subprocess.TimeoutExpired:
        sys.exit("Application timed out. Check for prompts or missing dependencies.")
    except (OSError, ValueError) as error:
        sys.exit(str(error))
