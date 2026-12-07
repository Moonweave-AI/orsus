---
kind: upgrade-guide
description: Persistent message plugin configurations require a verified native SQLCipher executable.
---

# Use the native message runtime

English | [中文](guide.zh.md)

## Change

Persistent configurations of `@moonweaveai/cantilune-experimental-messages` use the Rust SQLCipher process instead of opening Node SQLite. The settings owner stays active while `runtimeEnabled` defaults to false; tools refuse reads until it is enabled. Activated persistent storage requires `native` configuration. Accepted runtime or scope changes replace the old process before another query. `:memory:` remains the explicit synthetic test mode. Existing plaintext `messages.sqlite` files are not automatically read, converted, or deleted.

Native query JSON groups results under `accounts`; returned message IDs are opaque native IDs. Internal `executeQuery` callers await its promise. The synchronous `openService` helper accepts only `:memory:`. Direct `apply` callers pass the live root reference returned by the `Config` schema.

Native stores migrate forward to schema 6, including durable source intent, QQ inbox observations, history cursors, and identifiers for deleted messages. Deleting captured records also removes their stored attachments and prevents the same records from returning through capture or import. This applies to deletions performed after upgrading. Older native executables refuse the upgraded store; retain a private backup before activation.

Packaged macOS Desktop can resolve its verified message service and WeChat reader when both selector fields are blank. Explicit paths and SHA-256 values take precedence. The optional article index uses a separate encrypted database. It leaves the schema-6 message store and its checkpoints readable by a schema-6 service.

## Migration

1. Preserve the existing plaintext database and retain its authorized source exports. Do not rename it to `messages.sqlcipher`.
2. Use the verified Desktop bundle by leaving `native.executable` and `native.sha256` blank, or configure the absolute path and digest of a [verified native service](../../../../packages/experimental/messages/service-rs/README.md). Set positive `native.timeoutMs`, `native.maxInflight`, and `native.stopTimeoutMs` limits. Keep an existing explicit selection while it holds the required system credential access.
3. Set `runtimeEnabled: true` and keep the authorized `accountIds`, `conversationIds`, and private `home` configuration. Unlock the operating system credential store before activating the plugin. The service creates its own encrypted `messages.sqlcipher`; it never falls back to plaintext.
4. Verify that the version handshake and authorized message query succeed. Re-import source data only through an implemented authorized import path; automatic migration of the experimental plaintext database is unavailable.

Upgrade the WeChat reader and native service together: the reader now reports committed per-table progress frames. Keep the same encrypted store and source IDs to retain incremental positions. The first scan of an older store establishes positions; later starts resume them and retry unfinished media separately. Older readers do not implement incremental recovery.
