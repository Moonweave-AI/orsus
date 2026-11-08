---
kind: reference
title: macOS WeChat authorization helpers
description: Explicit debugger authorization and read-only WCDB text acquisition.
---

# macOS WeChat authorization helpers

English | [中文](README.zh.md)

The authorization helper attaches LLDB to a user-authorized WeChat process, waits for a 32-byte PBKDF passphrase during login, authenticates derived keys against database page HMACs, and stores successful keys in the current user's Keychain. It prints counts and failure codes only. It does not modify application signatures or automate login. The debugger belongs to this invocation; cleanup never terminates other debuggers.

Run `python3 authorize_wechat.py --root <absolute-db_storage> --pid <authorized-debug-process> --timeout <seconds>` after explicit debugger authorization. Re-login through the client while capture waits. A timeout is a failure, not an empty inbox. A successful capture prints `authorized_database_salts=<count>`; no plaintext key file is created.

The Rust `wechat-scan` worker reads existing credentials without interactive Keychain access and opens isolated copies of source databases and their WAL files. The [native runtime](../../service-rs/README.md) owns continuous capture, history jobs, destination storage, and scan failure handling. Key acquisition is separate from recurring collection; an unavailable credential does not start this debugger helper automatically.

The native credential service is `Cantilune.Messages.WeChat`; entry accounts combine SHA-256 of the canonical source root and the database salt. Changing the root requires fresh authorization. Source reads never rekey or checkpoint the original database. Credentials from a different application may require an operating system Keychain prompt.

When the Keychain already trusts an Apple Python host for the required source entries, the Rust scanner can run in that process. Build the library from the native crate with `cargo rustc --locked --lib --features wechat-hosted-reader --crate-type cdylib`. Run `prepare_hosted_wechat_reader.py --host <absolute-python-executable> --library <absolute-dylib> --output <private-launcher-path>` to generate a launcher and its SHA-256. Configure the launcher and digest as the source reader. Keep the launcher and library in private directories. The launcher verifies the library digest, runs one noninteractive scan, and publishes the normal framed stream. The process reads source credentials directly from Keychain.

Keep an unmodified, signature-verified application backup before preparing a separate debug copy. Quit the debug copy and launch the original to return to the signed application. System developer debugging is a separate permission; it can be disabled with `DevToolsSecurity -disable` using administrator authorization.

Synthetic tests run with `python3 -m unittest discover -s packages/experimental/messages/native/macos -p 'test_*.py'` from the repository root. They verify page authentication before credential storage and refusal of wrong keys or corrupted pages; they do not establish real client acquisition.
