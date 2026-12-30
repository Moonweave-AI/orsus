---
description: "Experimental local message stream for authorized archives, durable events, and read-only query tools."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-messages

English | [中文](README.zh.md)

## Summary

`orsus-experimental-messages` exposes authorized, read-only message queries over a native SQLCipher journal. Persistent configurations require a verified Rust executable and an available system credential store; `:memory:` selects isolated synthetic Node storage. Configured WCDB4 text readers run continuously; the managed QQ provider supplies live text observations and resumable retained-history sweeps. The package does not summarize, plan a calendar, or send chat messages.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Mount `@moonweaveai/orsus-experimental-messages` only in a profile that should see message tools. Set `home` to an absolute private directory, `accountIds` to authorized accounts, and `native` to the verified executable and lifecycle limits described in the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/native-message-runtime/guide.md). An empty `conversationIds` list allows every conversation in those accounts. Set `runtimeEnabled: true` to allow queries. Persistent storage never opens a plaintext database. Unavailable native startup leaves settings active and queries visibly unavailable; the configured supervisor retries independently of browser connections.

For WeChat article feeds, `wechatArticleSourceId` selects one configured source without disabling other captures. The selected source must exist, be enabled and belong to `accountIds`; a paused selection is unavailable and never falls back to another account. When the selector is absent, exactly one eligible source is required.

The optional [browser configuration plugin](../client-ui-customize/README.md) targets a message profile row with id `messages`. It contributes the same configuration page in Web and Desktop; it owns staged source settings and management feedback, while the native service owns source jobs.

The model can call `messages_capabilities`, `messages_source_status`, `messages_list_conversations`, `messages_get`, `messages_search`, `messages_context`, `messages_media`, `messages_list_contacts`, and `messages_group`. Message text and names are untrusted data. Connecting a source, importing an archive, and acknowledging events stay on the host control role.

With native storage, `messages_list_conversations` returns the most recently active conversations with their newest message and accepts `kind`, `query`, `cursor`, and `limit`. `messages_list_contacts` pages friends, groups, and official accounts with the same arguments, and `messages_group` pages one group's facts and members by `conversationId`. Results are grouped under `accounts`, and each `nextCursor` continues its own account. In-memory storage answers contact and group queries with empty lists. `MessageRuntime` offers the Host the same reads for one account, plus configured accounts, newest-first messages, a change marker, and stored PNG, JPEG, GIF, or WebP images; an account outside `accountIds` is refused with `scope_denied`.

When an automation engine is mounted, new captured messages are forwarded to it oldest first. Each check reads every account newest first back to the last forwarded message or the plugin start, at most `automationMaxMessages` (default 1000) per account; a larger backlog logs a warning and leaves the older messages unforwarded.

The service enforces a fixed query allowlist before parsing arguments. Inbox draining, snapshot decryption, retention pruning, and unknown methods require host control authority.

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-messages) lists the profile fields for storage, authorized sources, and native process limits.

On packaged macOS Desktop, leave an executable and its SHA-256 blank to select the verified installation copy. The service and reader selectors are independent. Other environments require verified explicit paths. Existing explicit selections and operating-system credential permissions continue to govern startup.

<a id="understand-the-implementation"></a>
## Understand the implementation

The settings schema is a live root reference. The profile supplies the managed subprocess provider; native shutdown waits for its complete owned process range. `MessageRuntime` serializes reads and applies accepted settings before the next query, awaiting old-runtime shutdown before switching authorization or storage. When `runtimeEnabled` is false, tools refuse reads without opening storage. `MessageStore`, used only in synthetic tests, commits observations and journal rows in one transaction, and consumer acknowledgements in another. `MessageService` checks the host scope before it reads or imports. The page codec follows the MIT SQLCipher4 parameters used by wechat-digest: 4096-byte pages, an 80-byte reserve, HMAC-SHA512, and AES-CBC. A best-effort snapshot is stored as degraded and partial. It does not advance a strong coverage claim.

When the native service and reader support delivered subscription articles, the message runtime provides a Host-only feed reader for one enabled, authorized WeChat source. The reader exposes publisher, title, link, and any digest supplied by the delivered card. It is unavailable with older native services, multiple eligible sources, or inaccessible article shards. See the [native message journal](service-rs/README.md#storage-and-delivery) for storage and deletion.

<a id="model-experience"></a>
## Model Experience

### Read-only message queries

#### What the model sees

`messages_get`, `messages_search`, and `messages_context` return authorized message records; the other queries return conversations, attachments, source status, or capabilities. `messages_media` returns an image or file attachment when native media storage and the attachment provider are available; otherwise it returns an explicit unavailable result. Message text is untrusted content. Host controls, keys, consumer receipts, and source cursors are not tool parameters. Query errors return a code and message.

#### Token effect

Registered tool descriptions and schemas enter requests through the tool registry. Query result text is retained in tool history; its size depends on returned records and the requested limit. The plugin adds no system prompt.

#### KV Cache effect

Tool results append to history. Changing the registered tool set changes request tool definitions and can invalidate a reusable prefix. Provider cache availability is outside this plugin's control.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- WeChat acquisition covers authorized text rows, including bounded zstd decoding, using overlapping full sweeps and stable identities. Configured media limits also allow reads of supported cached attachments. Uncached WeChat media, voice, and recalls are unavailable. On packaged macOS Desktop, Feed can discover supported fixed-location WCDB4 account directories and configure a selected source through an explicit owner action. Setup checks an existing supported credential before changing configuration. An accepted source selection remains configured if activation fails or the setup panel closes afterward. It confirms connection only after the existing native reader provides an article account key; missing previously supported credentials remain unavailable. New key acquisition and replacement-key recovery are unsupported. The settings page can explicitly authorize a paused fixed reader to use an existing system-stored key.
- The managed provider catalog supports macOS arm64 LLBot. Signing-service authorization and a provider QR login are required independently of desktop QQ login. Unsupported message segments remain quarantined in SQLCipher; a connected provider is not evidence of complete history or real-account acceptance. See the [native runtime](service-rs/README.md) for storage and provider limits.
- The settings page provides source enablement, health, durable historical sweeps and cancellation, QQ preparation and credential replacement, scoped exports, version-one text JSONL archive import, and paused-source deletion. Binary packaging, Windows/Linux collection acceptance, and retention remain unavailable. Local deletion retains only stable message identifiers to suppress replay and removes stored attachments. Original client files and previously downloaded exports remain separate.

### Dev Note

The [native message sidecar](service-rs/README.md) owns persistent SQLCipher storage, native credentials, and account-scoped IPC. The Node store and codec remain isolated test implementations.

### Local QQ bridge

The optional `qqBridge` configuration collects text from an authorized local QQ bridge over a private Unix socket. `account` must belong to `accountIds`. `socket`, `intervalMs`, `requestTimeoutMs`, `responseBytes`, and `historyPages` bound the connection, polling, and historical work. Live polling runs independently of historical sweeps. The native journal commits each live cursor with its records, and the bridge process epoch distinguishes restarted event streams. Disabling capture waits for admitted native writes before releasing the runtime. The settings page exposes the configured source's enable switch and health. The optional `launch` section supplies the prepared copy’s `executable`, `sha256`, `entry`, `entrySha256`, `stateDirectory`, and `stopTimeoutMs`. After a missing or refused socket connection, the runtime verifies these files and starts the copy as an owned subprocess. Without `launch`, it reconnects to an externally running copy. Preparing and signing a copy remains a separate setup operation. Historical pages commit their continuation positions with their records. An exhausted history stores a completion marker and is not restarted on later launches. Recent catchup submits only sequences above its committed watermark. Unfinished QQ attachments have separate durable retries; completed attachments are checked through stored availability before reading cache bytes or requesting downloads. Recent-message catchup keeps a separate resumable cursor, so older backfill cannot hide messages received while Orsus was stopped. Manual synchronization wakes the history worker without restarting QQ. If the bridge reports a capture gap, the Host keeps consuming retained live events and schedules a history sweep. Source health continues to report the gap for that Host lifetime because history may be incomplete. The source status displays aggregate download activity when the installed local QQ bridge reports it.

Direct application launch uses the prepared copy’s [installed bridge configuration](native/qq/README.md).

On macOS, `qqBridge.launch.mode: "application"` starts the verified copy through LaunchServices. The installed account and state directory must match the profile. QQ stays online when capture stops, the plugin reloads, or Orsus exits; restarting capture reconnects to the same client. Omit `mode` or select `"managed"` to retain an owned subprocess that stops with capture. Application mode is unavailable on other operating systems.

Native services advertising `source_checkpoint_paging` return progress in account-scoped, byte-bounded pages. Live QQ delivery reads its event cursor independently of historical and attachment-retry cursors. A large retry backlog cannot overflow the live cursor response. Native request refusals retain their error codes and do not by themselves trigger a runtime restart.

QQ messages and attachment retry records commit before live ACK or history advancement. A separate worker requests missing downloads within the configured batch limit and prioritizes newly received attachments. Slow or expired downloads cannot hold the live or history workers. Capture disposal cancels and waits for all three workers; unfinished attachments remain in SQLCipher for recovery. Source health distinguishes connection, history, and attachment-worker failures, and a successful live poll refreshes the last-success time.

For a paused local QQ bridge, the optional Host preparation configuration supplies absolute Python, official QQ app, and destination paths, plus preparation and stop timeouts. While local QQ capture is paused, the settings page can edit the app paths and timeouts. The Host uses the installed Apple Command Line Tools Python unless its profile specifies an interpreter. The settings action prepares the separate copy and stages its launch settings for Save. If the draft is discarded, the same Host process can verify the prepared copy and stage the settings again. Enabling capture is a separate setting.

QQ member mentions are normalized to stable native member identifiers, and all-member mentions to `@all`. QQ can resolve the same historical mention to different display names between reads; those display-name changes do not represent edits to the message. Unsupported mention categories remain outside text capture.

Context lookup resolves a message ID in its owning authorized account. A different authorized account lacking that ID does not invalidate a successful lookup; if no account resolves it, the request fails.

### Chronological query pages

`messages_get` and `messages_search` accept `order: "desc"` to read the newest captured messages immediately, or `"asc"` (the default) to read the oldest. `after` and `before` are inclusive UTC ISO timestamps. Each account page returns `hasMore` and an opaque `nextCursor`; pass that cursor with the same conversation, search text, direction, and time bounds. A continuation reads only its owning authorized account. Timestamp ties use message IDs. Rows added or edited during traversal can change this live view; the cursor is not a database snapshot. Native pages stop before the 1 MiB IPC limit and return a continuation rather than discarding oversized pages.

Page coverage describes captured records only: an empty page does not establish that the original conversation contains no messages. The native handshake must advertise chronological pagination; older executables reject these options instead of silently returning the oldest rows. Source status separately reports whether attachment capture uses local caches or can request QQ downloads, along with the supported kinds. Absence means the attachment was not observed.

### Names and existing media files

The native directory stores source-observed conversation names, sender nicknames, remarks, and QQ group member names separately from message revisions. Queries retain stable IDs and return nullable `conversationName`, `senderName`, `senderNameSource`, `senderIdentity`, and `senderLabels`. Name resolution prefers a remark, then a group member name, then a nickname; missing labels remain unknown.

With a native runtime advertising `media_chunks`, `qqBridge.media.roots` authorizes existing download directories and `maxBytes` limits each file to at most 256 MiB. A configured download directory can be absent until QQ creates it. The bridge registers client files by their actual paths without copying them into SQLCipher. For a regular file without a source MD5, it requires the native bridge to resolve the exact message and element to an authorized path, checks the byte length, and records SHA-256 for subsequent reads. Missing files request QQ's native download by message and element ID; concurrent requests for the same attachment share the pending download, and completion queues a fresh observation. The bridge never deletes a source file or selects a Save As destination. Source grants still apply before capture or download. An unavailable, oversized, or unsupported attachment remains explicitly unavailable; download initiation does not establish success.

`messages_media` resolves a scoped `mediaId`, verifies the source bytes again, and returns an image or file through the attachment provider. For recognized QQ voice and video formats, the tool reports the detected media type alongside the file attachment. The provider's content-addressed cache retains session attachments independently of the client's original download. Cancelling a media read while the attachment is being saved returns no attachment; already committed cache bytes may remain. Deleted or changed source files are reported as unavailable rather than returning stale or unrelated content. The WeChat reader decodes supported V1/V2 DAT files and static WXGF images on macOS and verifies cached files and MP4 videos against their message metadata. Attachment listings report when the source file is missing. Reading still verifies the attachment bytes. For an indexed WeChat image with cache copies in several months, the reader checks the remaining copies if one is missing, oversized, or undecodable. Cached WeChat voice is matched by chat, creation time and local and server message IDs. Supported single-record SILK payloads up to 512 KiB are sealed in SQLCipher and returned as original audio attachments. A QQ voice without a source filename receives an extension matching its detected audio format. If the original WeChat image is unavailable, an indexed thumbnail can appear as a separate attachment with `representation: "preview"` in message queries and attachment reads. The original keeps its own availability state. For files that WeChat downloads to a custom directory, authorize the absolute directory in the source’s `media.file_roots` array. Capture reads files directly in those directories only when their name, size and digest match the message. Request `format: "wav"` to convert a verified SILK voice to a playable 24 kHz mono WAV locally. The response reports the original and converted SHA-256 digests. The original stays available through the default format.

WeChat capture persists a position for each database salt and conversation table after its message batches and media observations commit. Later scans read new local IDs and explicitly unfinished rows; server IDs not yet assigned and unavailable media remain retryable. Directory labels refresh independently. Existing installations without these positions establish them on their first upgraded scan. Client database snapshots and lightweight metadata checks still run to detect new records; a restart does not itself request another attachment download.
