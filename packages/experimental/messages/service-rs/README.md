---
kind: reference
title: Native message journal
description: SQLCipher storage, native credentials, and host-owned message IPC.
---

# Native message journal

English | [中文](README.zh.md)

## Summary

The `message-service` sidecar opens SQLCipher storage with a random 256-bit key held in the native credential store. The TS `RustClient` verifies executable bytes and uses the managed subprocess provider for stdio and descendant-aware shutdown. Persistent plugin configurations select this runtime; Node storage is restricted to in-memory tests. The isolated `wechat-scan` worker provides bounded WCDB4 text observations. Persistent source intent and historical jobs drive periodic and one-shot workers; the Host supervisor restores a failed native connection.

## Table of Contents

- [Storage and delivery](#storage-and-delivery)
- [Verification](#verification)
- [Release limitations](#release-limitations)

<a id="storage-and-delivery"></a>
## Storage and delivery

`Store::open_synthetic` explicitly selects plaintext test storage. The executable always uses `credentials::open_store`, which acquires an exclusive store lease, selects macOS Keychain, Windows Credential Manager, or Linux Secret Service, and opens SQLCipher. Missing existing credentials, inaccessible credential stores, wrong keys, and unsupported encryption fail without plaintext fallback. Background executables disable macOS keychain interaction for their process lifetime. Credentials that require a dialog fail closed; background retries cannot request a password. Initial authorization must be performed separately before background capture can resume. Unix storage directories are restricted to mode 0700. Ingestion commits the message, journal revision, and source checkpoint together; native identity includes platform, account, conversation, and native ID.

Run the exact replacement executable with `--check-credentials --home <absolute-home>` to check access to the existing SQLCipher credential while the old process holds the store lease. This check opens only the credential and creates neither a database nor a key. On macOS an explicit one-time `--authorize-credentials` request allows the user to grant that executable access in the system prompt. Re-run the check without this flag before replacement. Ad hoc binaries have version-specific identities, so a later rebuild can require a new grant.

The Host supplies immutable account and conversation grants at process startup. Queries, ingestion, and consumer delivery enforce those grants. Each consumer persists its account and conversation scope; changing process grants refuses old consumer reads and ACKs until a new consumer is opened. Reads scan a bounded global interval and filter it by the persisted scope. Empty filtered deliveries still carry a receipt. Only issued receipts belonging to the same consumer and authorization epoch can advance its ACK. Reads never advance ACK; repeated ACKs survive restarts. Revocation invalidates reads and receipts without deleting history. A consumer must persist inbound events before calling ACK.

IPC uses four-byte big-endian length prefixes around JSON-RPC 2.0. The executable accepts fixed `--home`, `--accounts`, `--conversations`, and `--max-frame` arguments; database keys never enter argv or RPC. Provider authorization uses a write-only Host RPC and native credential storage. It implements a version handshake, account-scoped message reads, ingestion, and consumer operations. Truncated and oversized frames terminate the session. This protocol is independent of MCP.

The `source_checkpoint_page` control method accepts an account, literal source prefix, exclusive `after` source ID, and a row limit from 1 to 1000. Responses stop before the 1 MiB frame limit and return `hasMore` and `nextCursor`; continue with the same account and prefix. WeChat capture loads only its own progress prefix. A single cursor too large for a page is rejected without deleting or advancing it. This method is additive and does not change the message schema or stored checkpoints.

WeChat readers copy each source shard and its WAL into a private temporary directory, reject copies whose source size, modification time, or file identity changes during copying, and open only the copies through SQLite. The live source SHM is neither opened nor copied. Readers include WAL-visible committed rows, decode bounded UTF-8 or zstd text, and commit destination batches before accepting completion. A failed or cancelled sweep retains committed observations and never claims completion. Historical job generations survive restarts and clear only on successful completion or explicit cancellation.

The message database uses schema 7, which adds a copy of each account's WeChat contacts and indexes for conversation, account and media queries. The WeChat reader decodes friends, groups and group members, with the owner, announcement and group nicknames, from the contact database and replaces the stored copy in one step. The `list_contacts`, `get_group`, `recent_conversations` and `get_change_marker` queries read this data within the process grants, and each message carries `fromSelf`.

A source with `watch_interval_ms` (the Host default is 500) is also checked for changed database files between periodic sweeps, so new messages and contact changes are read without waiting for the next sweep. A database without saved access is skipped and counted in the `locked_databases` status field after a complete sweep; a source in which no message database can be opened reports an error and is not reported as empty.

An operating-system permission denial reports `source_access_denied` and leaves the source blocked while periodic checks continue. On macOS, grant Full Disk Access to the Orsus application that launches the reader; access granted to a separate terminal or coding application does not grant Orsus access. This source-directory permission is separate from Keychain credential access.

With media limits configured, the WeChat worker associates full cached images, ordinary files, and MP4 videos with their source messages. The WXGF decoder supports a single static picture in a dominant representation when a smaller alternate representation is present. Files and videos require matching size and MD5 from the message; missing cache data remains unavailable. For a media-enabled shard, the worker emits one recent batch per conversation before scanning older rows. It loads image references once per conversation range when they fit the metadata budget. The journal accepts attachment digests from the pinned scanner after checking the source path. If the client evicts a file between scan and ingest, the message is kept and its attachment remains unavailable. The native media query reads and verifies a source once per contiguous transfer. A new transfer checks the current source again.

The optional WeChat article reader uses the authorized `biz_message_N.db` shards. It extracts articles from delivered `gh_…` publisher cards, starts with one recent batch per publisher, and resumes at a separate checkpoint for each shard and publisher. Host-only queries bind pages and continuations to the account, canonical source root, conversation grants, and any exact publisher selection. Unsupported or unauthorized article shards leave the article feed unavailable while chat capture continues.

The article index and its checkpoints use a separate SQLCipher database with a key derived from the existing protected message key. The article index does not change the message database schema or its journal format. A paused account deletion updates the article index and suppresses replay. An older service also rotates the account's disabled consumer epoch when it deletes local data. On reactivation, an unexpected epoch discards that account's previously indexed articles and preserves the article checkpoints.

The QQ owner installs a pinned LLBot engine, binds login and OneBot services to loopback, stores its signing token in native credentials, and owns the child and both capture threads. Unexpected exits trigger bounded-interval restart. Live envelopes are committed to the SQLCipher inbox before normalization; unsupported segments remain quarantined. Historical sweeps persist backward cursors, observe recent pages each round, and de-duplicate overlap with live events. These sweeps cover only history retained by the provider; recalls, media, and complete-history claims are unavailable.

Exports copy the authorized scope into bounded memory-only snapshots. Cancellation or native exit releases them. Account deletion requires paused source intent and workers, removes only current-grant records, and revokes affected consumers and open export snapshots. Original client databases, downloaded copies, and prior model Session logs are outside that operation. Deletion cascades to stored attachments and retains only message ID hashes to suppress later source replay.

<a id="verification"></a>
## Verification

From this directory, run `cargo test --locked`, `cargo fmt --check`, and `cargo clippy --locked --all-targets -- -D warnings`. Tests verify transactional recovery, encrypted files, wrong-key refusal, credential failure, lease contention, account isolation, and IPC framing. Native credential tests require `ORSUS_TEST_NATIVE_CREDENTIALS=1` and an unlocked native store. The real-process restart test additionally uses the `native-test-fixtures` feature; its ephemeral credential cleanup option is absent from normal builds.

<a id="release-limitations"></a>
## Release limitations

The `provider` module downloads pinned macOS arm64 LLBot and PMHQ artifacts into private staging, checks archive digests, refuses links and escaping paths, bounds extraction, and atomically publishes per-file inventories. Every reuse rechecks file hashes. Installation does not authorize an account. Managed LLBot startup requires a signing-service token and its own QQ QR login; PMHQ is not used by the managed direct-protocol path.

The macOS Desktop packaging command carries both executables and a manifest of their signed bytes. Other installations use explicit executable configuration. Windows directory ACL verification, FTS indexing, consumer retention, and receipt expiry remain absent. Receipt rows are retained indefinitely. The native schema migrates forward and refuses newer generations. Preserve a private backup before upgrading. Cross-platform runtime validation requires a native runner for each operating system.

Windows x64, macOS arm64, and Linux x64 collectors require exact client versions, authorized source fixtures, provider license review, native tests, and signed packaging. Synthetic journal tests cannot establish support for any WeChat or QQ build. No three-platform release or complete implementation is claimed.

## Dev Note

The Rust crate is built separately; its Cordis consumer uses the supported orsus profile launcher. Existing Session formats are unchanged.
