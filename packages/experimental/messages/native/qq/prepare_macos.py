"""Prepare a version-pinned local QQ bridge app without changing the source app."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import subprocess
import tempfile


QQ_BUNDLE = "com.tencent.qq"
BRIDGE_BUNDLE = "ai.moonweave.cantilune.qqbridge"
SUPPORTED_BUILD = ("7.0.3", "54395")
APP_ENTRY = "./application.asar/app_launcher/index.js"
BRIDGE_ENTRY = "cantilune-probe.cjs"
PACKAGE_PATH = "Contents/Resources/app/package.json"
ARCHIVE_PATH = "Contents/Resources/app/application.asar"
ENTRY_PATH = f"Contents/Resources/app/{BRIDGE_ENTRY}"
BOOTSTRAP_PATH = "Contents/Resources/app/cantilune-bridge.json"
EXECUTABLE_PATH = "Contents/MacOS/QQ"


def run(*args):
    """Run a platform tool with literal arguments."""
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def digest(path):
    """Hash an installed file without retaining it in memory."""
    result = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(131072), b""):
            result.update(chunk)
    return result.hexdigest()


def bridge_entry():
    """Generate the installed launcher only for the verified original QQ resource archive."""
    return Path(__file__).with_name("entry.cjs").read_bytes() + f"require('{APP_ENTRY}');\n".encode()


def app_file(app, relative):
    """Require an ordinary app file contained in the prepared bundle."""
    path = app / relative
    if not path.is_file() or path.resolve() != path:
        raise ValueError(f"Unexpected QQ bundle layout: {relative}")
    return path


def launch_settings(app, output, state, stop_timeout_ms):
    """Pin the installed executable and bridge entry for managed launch."""
    return {
        "executable": str(output / EXECUTABLE_PATH),
        "sha256": digest(app_file(app, EXECUTABLE_PATH)),
        "entry": str(output / ENTRY_PATH),
        "entrySha256": digest(app_file(app, ENTRY_PATH)),
        "stateDirectory": str(state),
        "stopTimeoutMs": stop_timeout_ms,
    }


def reuse(output, state, account, stop_timeout_ms, expected):
    """Recover settings only for an explicitly pinned, intact installation."""
    if not output.is_dir() or output.resolve() != output or output.stat().st_uid != os.getuid() or output.stat().st_mode & 0o077:
        raise ValueError("The existing app must be private and owned by the current user.")
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(output))
    info = plistlib.loads(app_file(output, "Contents/Info.plist").read_bytes())
    package = json.loads(app_file(output, PACKAGE_PATH).read_text(encoding="utf-8"))
    app_file(output, ARCHIVE_PATH)
    bootstrap = json.loads(app_file(output, BOOTSTRAP_PATH).read_text(encoding="utf-8"))
    settings = launch_settings(output, output, state, stop_timeout_ms)
    if (info.get("CFBundleIdentifier") != BRIDGE_BUNDLE
        or (info.get("CFBundleShortVersionString"), info.get("CFBundleVersion")) != SUPPORTED_BUILD
        or package.get("main") != f"./{BRIDGE_ENTRY}"
        or bootstrap != {"account": account, "stateDirectory": str(state)}
        or tuple(expected) != (settings["sha256"], settings["entrySha256"])
        or settings["entrySha256"] != hashlib.sha256(bridge_entry()).hexdigest()):
        raise ValueError("The existing QQ bridge does not match the pinned installation.")
    return settings


def prepare(source, output, state, account, stop_timeout_ms, expected=None):
    """Verify, prepare and publish a new app copy, then return its launch settings."""
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise ValueError("This bridge build requires macOS arm64.")
    if output.suffix != ".app" or output == source or source in output.parents:
        raise ValueError("Choose a new .app destination.")
    if output.parent.stat().st_uid != os.getuid() or output.parent.stat().st_mode & 0o022:
        raise ValueError("The destination parent must be owned and writable only by the current user.")
    if not account.isascii() or not account.isdecimal():
        raise ValueError("Supply the authorized numeric QQ account.")
    if not 0 < stop_timeout_ms <= 60000:
        raise ValueError("Supply a stop timeout from 1 to 60000 ms.")
    if len(os.fsencode(state / "bridge.sock")) >= 104:
        raise ValueError("Use a shorter state directory for the macOS Unix socket.")
    if state == source or source in state.parents or output == state or output in state.parents:
        raise ValueError("Keep bridge state outside both application bundles.")
    if expected is not None:
        if not state.is_dir() or state.resolve(strict=True) != state or state.stat().st_uid != os.getuid() or state.stat().st_mode & 0o077:
            raise ValueError("The bridge state directory must be private and owned by the current user.")
        return reuse(output, state, account, stop_timeout_ms, expected)
    if os.path.lexists(output):
        raise ValueError("Choose a new .app destination.")
    run(
        "/usr/bin/codesign", "--verify", "--deep", "--strict", "-R",
        '=anchor apple generic and identifier "com.tencent.qq" and certificate leaf[subject.OU] = "FN2V63AD2J"',
        str(source),
    )
    info = plistlib.loads(app_file(source, "Contents/Info.plist").read_bytes())
    if (info.get("CFBundleIdentifier") != QQ_BUNDLE
        or (info.get("CFBundleShortVersionString"), info.get("CFBundleVersion")) != SUPPORTED_BUILD
        or info.get("CFBundleExecutable") != "QQ"):
        raise ValueError("This bridge supports QQ 7.0.3 build 54395.")
    app_file(source, EXECUTABLE_PATH)
    app_file(source, ARCHIVE_PATH)
    package = json.loads(app_file(source, PACKAGE_PATH).read_text(encoding="utf-8"))
    if package.get("main") != APP_ENTRY:
        raise ValueError("Unexpected QQ application entry.")
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state.resolve() != state or state.stat().st_uid != os.getuid() or state.stat().st_mode & 0o077:
        raise ValueError("The bridge state directory must be private and owned by the current user.")
    with tempfile.TemporaryDirectory(prefix=".cantilune-qq-", dir=output.parent) as staging:
        app = Path(staging) / output.name
        run("/usr/bin/ditto", str(source), str(app))
        app.chmod(0o700)
        info["CFBundleIdentifier"] = BRIDGE_BUNDLE
        app_file(app, "Contents/Info.plist").write_bytes(plistlib.dumps(info))
        package["main"] = f"./{BRIDGE_ENTRY}"
        app_file(app, PACKAGE_PATH).write_text(json.dumps(package) + "\n", encoding="utf-8")
        entry = app / ENTRY_PATH
        with entry.open("xb") as file:
            file.write(bridge_entry())
        bootstrap = app / BOOTSTRAP_PATH
        with os.fdopen(os.open(bootstrap, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as file:
            json.dump({"account": account, "stateDirectory": str(state)}, file)
        run("/usr/bin/codesign", "--force", "--deep", "--sign", "-", str(app))
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(app))
        settings = launch_settings(app, output, state, stop_timeout_ms)
        output.mkdir(mode=0o700)
        try:
            os.replace(app, output)
        except OSError:
            output.rmdir()
            raise
        return settings


def main():
    """Validate command-line arguments and print only the prepared launch settings."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--state-directory", type=Path, required=True)
    parser.add_argument("--account", required=True)
    parser.add_argument("--stop-timeout-ms", type=int, required=True)
    parser.add_argument("--reuse-pinned", nargs=2, metavar=("EXECUTABLE_SHA256", "ENTRY_SHA256"))
    args = parser.parse_args()
    output = args.output.absolute()
    if output.parent.resolve() != output.parent:
        parser.error("Supply a destination with an ordinary parent directory.")
    print(json.dumps(prepare(
        args.source.resolve(strict=True), output, args.state_directory.absolute(),
        args.account, args.stop_timeout_ms, args.reuse_pinned,
    )))


if __name__ == "__main__":
    main()
