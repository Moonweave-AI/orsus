"""Offline GUI smoke. Run in a fresh, network-disabled env-gui container under dbus-run-session."""

import os
import runpy
import socket
import subprocess
import tempfile
import time
from pathlib import Path


LAUNCHER = "/usr/local/bin/orsus-web"


def wait_for(check):
    deadline = time.monotonic() + 15
    while not check():
        if time.monotonic() > deadline:
            raise TimeoutError(check)
        time.sleep(0.1)


def xdo(*args):
    return subprocess.run(["xdotool", *args], capture_output=True, text=True, timeout=5)


def windows():
    return xdo("search", "--onlyvisible", "--name", "Orsus Web").stdout.splitlines()


def launch(*args):
    subprocess.run([LAUNCHER, *args], check=True, timeout=15)


def exercise(home, proxy):
    launch("--check")
    module = runpy.run_path(LAUNCHER, run_name="orsus_web")
    valid = module["valid_url"]
    assert valid("https://example.invalid/")
    for invalid in ("file:///tmp/private", "http://example.invalid", "javascript:0",
                    "https://name:pass@example.invalid", "https://example.invalid:99999"):
        assert not valid(invalid)
    context = module["web_context"]()
    manager = context.get_website_data_manager()
    assert manager.is_ephemeral()
    assert manager.get_tls_errors_policy() == module["WebKit2"].TLSErrorsPolicy.FAIL

    browser = subprocess.Popen([LAUNCHER, "--first-run"])
    try:
        wait_for(windows)
        launch("--status")
        shortcut = home / "Desktop" / "orsus-web.desktop"
        assert os.access(shortcut, os.X_OK)
        assert shortcut.read_bytes() == Path("/usr/share/applications/orsus-web.desktop").read_bytes()
        window, = windows()
        assert "830x640" in xdo("getwindowgeometry", window).stdout
        xdo("windowfocus", window, "key", "ctrl+l").check_returncode()
        xdo("type", "example.invalid").check_returncode()
        xdo("key", "Return").check_returncode()
        connection, _ = proxy.accept()
        with connection:
            connection.settimeout(5)
            request = connection.makefile("rb").readline(512)
            assert request.startswith(b"CONNECT example.invalid:443 "), request
            connection.sendall(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        xdo("key", "ctrl+w").check_returncode()
        wait_for(lambda: not windows())
        launch("--status")
        launch()
        wait_for(windows)
        assert browser.poll() is None
    finally:
        browser.terminate()
        browser.wait(timeout=10)


def main():
    if os.getenv("ORSUS_WEB_DISPOSABLE_TEST") != "1":
        raise SystemExit("Use a disposable env-gui container with --network none")
    with tempfile.TemporaryDirectory() as root, socket.socket() as proxy:
        proxy.bind(("127.0.0.1", 0))
        proxy.listen()
        proxy.settimeout(15)
        url = f"http://127.0.0.1:{proxy.getsockname()[1]}"
        os.environ.update(HOME=root, XDG_CACHE_HOME=root + "/cache", XDG_DATA_HOME=root + "/data",
                          XDG_CONFIG_HOME=root + "/config", DISPLAY=":92", https_proxy=url,
                          http_proxy=url, no_proxy="localhost,127.0.0.1")
        display = subprocess.Popen(["Xvfb", ":92", "-screen", "0", "1280x800x24", "-nolisten", "tcp"])
        try:
            wait_for(lambda: xdo("getdisplaygeometry").returncode == 0)
            exercise(Path(root), proxy)
        finally:
            display.terminate()
            display.wait(timeout=10)
    print("Orsus Web offline smoke passed")


if __name__ == "__main__":
    main()
