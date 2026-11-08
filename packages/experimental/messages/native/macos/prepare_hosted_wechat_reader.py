"""Prepare a hash-pinned launcher for an existing authorized Apple Python host."""

import argparse
import hashlib
import os
from pathlib import Path
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    host = args.host.resolve(strict=True)
    library = args.library.resolve(strict=True)
    output = args.output.absolute()
    if not host.is_file() or any(char.isspace() for char in str(host)):
        parser.error("The Apple Python executable needs a path without whitespace.")
    subprocess.run(
        ["/usr/bin/codesign", "--verify", "--strict", "-R", "=anchor apple", str(host)],
        check=True,
    )
    if not library.is_file() or not library.suffix == ".dylib":
        parser.error("Supply the compiled hosted reader library.")
    digest = hashlib.sha256(library.read_bytes()).hexdigest()
    script = f"""#!{host} -IS
import ctypes
import hashlib
from pathlib import Path
import sys

if len(sys.argv) != 3 or sys.argv[1] != "--stream":
    raise SystemExit("invalid_arguments")

library = Path({str(library)!r})
if hashlib.sha256(library.read_bytes()).hexdigest() != {digest!r}:
    raise SystemExit("reader_library_hash_mismatch")

scan = ctypes.CDLL(str(library)).cantilune_wechat_stream
scan.argtypes = [ctypes.c_char_p, ctypes.c_size_t]
scan.restype = ctypes.c_int
config = sys.argv[2].encode("utf-8")
raise SystemExit(scan(config, len(config)))
"""
    with os.fdopen(os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o700), "w", encoding="utf-8") as handle:
        handle.write(script)
    print(hashlib.sha256(script.encode("utf-8")).hexdigest())


if __name__ == "__main__":
    main()
