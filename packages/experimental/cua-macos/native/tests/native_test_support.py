"""Owned JSONL helper processes shared by opt-in macOS application checks."""
import json
from contextlib import ExitStack
import os
from pathlib import Path
import select
import signal
import subprocess
import time
from typing import Callable

ROOT = Path(__file__).resolve().parents[1]
BINARY = ROOT / ".build" / "release" / "orsus-cua-native"


def run_cleanup(*actions: Callable[[], None]) -> None:
    """Attempt every cleanup in order and preserve chained cleanup failures."""
    with ExitStack() as pending:
        for action in reversed(actions):
            pending.callback(action)


def line(process, timeout=15):
    ready, _, _ = select.select([process.stdout], [], [], timeout)
    if not ready:
        raise TimeoutError("native or fixture response timed out")
    output = process.stdout.readline()
    if not output:
        raise RuntimeError("native or fixture exited unexpectedly")
    return output


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def wait_group_exit(process, timeout=5):
    deadline = time.monotonic() + timeout
    while True:
        process.poll()
        try:
            os.killpg(process.pid, 0)
        except ProcessLookupError:
            process.wait()
            return True
        except PermissionError:
            # macOS can report EPERM for a group with only unreaped zombies.
            # Require independent confirmation before accepting teardown.
            groups = subprocess.check_output(
                ["/bin/ps", "-A", "-o", "pgid=,stat="], text=True, timeout=3
            ).splitlines()
            if process.returncode is not None and groups and not any(
                group == str(process.pid) and not state.startswith("Z")
                for group, state in (row.split() for row in groups if row.strip())
            ):
                return True
            if time.monotonic() >= deadline:
                raise
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.025)


def stop_group(process):
    """Stop a process created with start_new_session and await its whole group."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            process.wait()
            return
        if wait_group_exit(process):
            return
    raise RuntimeError("owned native fixture process group did not exit")


class NativeHelper:
    """One serial helper whose request transcript remains available on failure."""
    def __init__(self, transcript, helper_path=None):
        binary = Path(helper_path).resolve() if helper_path is not None else BINARY
        self.process = subprocess.Popen([str(binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        text=True, start_new_session=True)
        self.sequence = 0
        self.transcript = transcript

    def call(self, method, params, error_code=None):
        self.sequence += 1
        request = {"id": str(self.sequence), "method": method, "params": params}
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        result = json.loads(line(self.process))
        self.transcript.append({"request": request, "response": result})
        assert result["id"] == str(self.sequence)
        if error_code:
            assert result.get("error", {}).get("code") == error_code, result
            return result["error"]
        assert "error" not in result, result
        return result["result"]

    def eof(self):
        self.process.stdin.close()
        self.process.wait(timeout=5)
        assert self.process.returncode == 0

    def stop(self):
        try:
            stop_group(self.process)
        finally:
            self.process.stdin.close()
            self.process.stdout.close()
