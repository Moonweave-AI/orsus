---
kind: upgrade-guide
description: Message storage generation 5 cannot be opened by older native message runtimes.
---

# Message directory storage

English | [中文](guide.zh.md)

## Change

The experimental message runtime upgrades its SQLCipher journal to generation 5 when opening existing storage. Conversation-scoped contact labels and scoped attachment descriptors occupy separate tables; message identities and revision history are preserved. Older native runtimes refuse generation 5. Query results include nullable conversation and sender names, with explicit sender-name sources. Missing labels do not establish an anonymous sender. Message results also include `attachments`; media-only records have empty text and `contentType: "media"`. Media reads return canonical attachment results rather than a text-only unavailable response. Existing client downloads are referenced by path and revalidated on read; deleting those files makes their references unavailable.

## Migration

1. Stop message capture and retain an encrypted backup before opening existing storage with the new native runtime.
2. Install the matching native service and reader, update their executable digests in the message plugin settings, and complete system credential authorization if requested.
3. Enable capture and synchronize history to populate source-observed labels. Verify that message queries contain names where the source provides them and retain stable IDs when names are unavailable.
4. Keep the upgraded runtime with its database. Do not open the upgraded store with an older executable; restoring an older backup discards later captures and must be an explicit recovery operation.
