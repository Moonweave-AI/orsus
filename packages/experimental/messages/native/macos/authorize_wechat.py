"""Authorized macOS WeChat passphrase capture; secrets stay in memory and Keychain.

Requires explicit permission to re-sign WeChat and attach its debugger. This helper
never changes signatures, logs a key, writes plaintext keys, or terminates unrelated
processes. The caller owns application preparation and login interaction.
"""
import argparse
import ctypes
from contextlib import contextmanager
import hashlib
import hmac
import pathlib
import queue
import re
import struct
import subprocess
import threading
import time
import tempfile
import signal


def save_secret(account, secret):
    """Save bytes in the current user's native Keychain without argv or files."""
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    sec = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    ptr = ctypes.c_void_p
    cf.CFStringCreateWithCString.argtypes = [ptr, ctypes.c_char_p, ctypes.c_uint32]
    cf.CFStringCreateWithCString.restype = ptr
    cf.CFDataCreate.argtypes = [ptr, ctypes.c_char_p, ctypes.c_long]
    cf.CFDataCreate.restype = ptr
    cf.CFDictionaryCreate.argtypes = [ptr, ptr, ptr, ctypes.c_long, ptr, ptr]
    cf.CFDictionaryCreate.restype = ptr
    cf.CFRelease.argtypes = [ptr]
    sec.SecItemAdd.argtypes = [ptr, ptr]
    sec.SecItemAdd.restype = ctypes.c_int32
    sec.SecItemUpdate.argtypes = [ptr, ptr]
    sec.SecItemUpdate.restype = ctypes.c_int32
    constant = lambda name: ptr.in_dll(sec, name).value
    owned = []
    def string(value):
        result = cf.CFStringCreateWithCString(None, value.encode(), 0x08000100)
        owned.append(result)
        return result
    def dictionary(items):
        keys = (ptr * len(items))(*(k for k, _ in items))
        values = (ptr * len(items))(*(v for _, v in items))
        result = cf.CFDictionaryCreate(None, keys, values, len(items), None, None)
        owned.append(result)
        return result
    try:
        data = cf.CFDataCreate(None, secret, len(secret))
        owned.append(data)
        identity = [(constant('kSecClass'), constant('kSecClassGenericPassword')),
                    (constant('kSecAttrService'), string('Cantilune.Messages.WeChat')),
                    (constant('kSecAttrAccount'), string(account))]
        result = sec.SecItemAdd(dictionary(identity + [(constant('kSecValueData'), data)]), None)
        if result == -25299:
            result = sec.SecItemUpdate(dictionary(identity), dictionary([(constant('kSecValueData'), data)]))
        if result != 0:
            raise RuntimeError('credential_unavailable')
    finally:
        for item in reversed(owned):
            cf.CFRelease(item)


def verify(passphrase, root):
    """Derive and authenticate each per-database key before storing it."""
    identity = hashlib.sha256(str(root.resolve()).encode()).hexdigest()
    keys = {}
    for path in sorted(root.rglob('*.db')):
        with path.open('rb') as source:
            page = source.read(4096)
        if len(page) != 4096 or page.startswith(b'SQLite format 3\0'):
            continue
        salt = page[:16]
        if salt in keys:
            continue
        enc = hashlib.pbkdf2_hmac('sha512', passphrase, salt, 256000, 32)
        mac = hashlib.pbkdf2_hmac('sha512', enc, bytes(b ^ 0x3a for b in salt), 2, 32)
        if hmac.compare_digest(hmac.new(mac, page[16:4032] + struct.pack('<I', 1), hashlib.sha512).digest(), page[-64:]):
            keys[salt] = enc
    if not keys:
        raise RuntimeError('key_mismatch')
    for salt, enc in keys.items():
        save_secret(identity + ':' + salt.hex(), enc)
    print('authorized_database_salts=' + str(len(keys)), flush=True)


@contextmanager
def capture(pid, executable, timeout, root, terminate_launched=False):
    """Accept only a candidate authenticating a real page; detach the owned debugger on exit."""
    import platform
    pw, size = ('x1', 'x2') if platform.machine() == 'arm64' else ('rsi', 'rdx')
    pages = []
    for path in sorted((root / 'message').glob('message_*.db')):
        with path.open('rb') as source:
            page = source.read(4096)
        if len(page) == 4096:
            pages.append(page)
            break
    if not pages:
        raise RuntimeError('invalid_arguments')
    def valid(candidate):
        page = pages[0]
        salt = page[:16]
        enc = hashlib.pbkdf2_hmac('sha512', candidate, salt, 256000, 32)
        mac = hashlib.pbkdf2_hmac('sha512', enc, bytes(b ^ 0x3a for b in salt), 2, 32)
        return hmac.compare_digest(hmac.new(mac, page[16:4032] + struct.pack('<I', 1), hashlib.sha512).digest(), page[-64:])
    callback = ('import lldb\n'
                'def candidate(frame, location, context):\n'
                f'    address = frame.FindRegister("{pw}").GetValueAsUnsigned()\n'
                '    error = lldb.SBError()\n'
                '    value = frame.GetThread().GetProcess().ReadMemory(address, 32, error)\n'
                '    if error.Success() and len(value) == 32:\n'
                '        print("CANTILUNE_CANDIDATE:" + value.hex(), flush=True)\n'
                '    return False\n')
    with tempfile.TemporaryDirectory(prefix='cantilune-wechat-debug-') as temporary:
        module = pathlib.Path(temporary) / 'cantilune_capture.py'
        module.write_text(callback)
        setup = f'target create "{executable}"' if executable else f'process attach -p {pid}'
        script = (f'{setup}\ncommand script import "{module}"\n'
                  f'breakpoint set -n CCKeyDerivationPBKDF -c "${size} == 32"\n'
                  'breakpoint command add -F cantilune_capture.candidate 1\n' +
                  ('run\n' if executable else 'process continue\n'))
        child = subprocess.Popen(['/usr/bin/xcrun', 'lldb', '--no-lldbinit'], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        lines = queue.Queue()
        def read():
            for line in child.stdout:
                lines.put(line)
            lines.put(None)
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        try:
            child.stdin.write(script)
            child.stdin.flush()
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                try:
                    line = lines.get(timeout=min(1, max(.01, deadline - time.monotonic())))
                except queue.Empty:
                    continue
                if line is None:
                    break
                match = re.search(r'CANTILUNE_CANDIDATE:([0-9a-f]{64})', line)
                if match:
                    candidate = bytes.fromhex(match[1])
                    if valid(candidate):
                        yield candidate
                        return
            raise RuntimeError('authorization_timeout_or_debugger_denied')
        finally:
            if child.poll() is None:
                try:
                    child.send_signal(signal.SIGINT)
                    command = 'process kill' if terminate_launched else 'process detach --keep-stopped false'
                    child.stdin.write(command + '\nquit\n')
                    child.stdin.flush()
                    child.wait(timeout=5)
                except (BrokenPipeError, subprocess.TimeoutExpired):
                    child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            child.stdin.close()
            reader.join(timeout=5)
            child.stdout.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=pathlib.Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--pid', type=int)
    mode.add_argument('--executable', type=pathlib.Path)
    parser.add_argument('--timeout', type=int, required=True)
    parser.add_argument('--terminate-launched-target', action='store_true')
    args = parser.parse_args()
    if not args.root.is_absolute() or not args.root.is_dir() or (args.pid is not None and args.pid < 1) or args.timeout < 1:
        raise RuntimeError('invalid_arguments')
    print('waiting_for_authorized_wechat_login', flush=True)
    if args.executable is not None and (not args.executable.is_absolute() or not args.executable.is_file()):
        raise RuntimeError('invalid_arguments')
    if args.terminate_launched_target and args.executable is None:
        raise RuntimeError('invalid_arguments')
    with capture(args.pid, args.executable, args.timeout, args.root, args.terminate_launched_target) as passphrase:
        verify(passphrase, args.root)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        allowed = {'invalid_arguments', 'credential_unavailable', 'key_mismatch', 'authorization_timeout_or_debugger_denied'}
        code = str(error) if isinstance(error, RuntimeError) and str(error) in allowed else type(error).__name__
        print('wechat_authorization_failed:' + code, flush=True)
        raise SystemExit(1)
