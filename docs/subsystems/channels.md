# External chat channels

English | [中文](channels.zh.md)

The channels subsystem (`ctx.channels`, provided by [`@moonweaveai/cantilune-experimental-channels`](../../packages/experimental/channels/README.md)) connects residents to outside chat platforms. A `ChannelAdapter` is the platform side of one conversation channel: it verifies the platform's signature, hands the service a platform-neutral `InboundChannelMessage`, and sends text that the service has already approved. The service maps each sender to a principal, turns the message into a [duty](duty.md) trigger event, and decides whether an outbound text is a routine reply or needs approval. The package ships Telegram, email, WeCom WeChat, QQ bot, Slack, and Discord adapters; every adapter is off unless its configuration enables it.

<a id="records-and-storage-domains"></a>
## Records and storage domains

Two storage domains hold state, both version 1.

| Domain | Table | Key | Purpose |
|---|---|---|---|
| `channel_identity` | `identities` | `ExternalPrincipalId` | `ChannelIdentityRecord`: adapter name, platform sender id, display name, role, and creation and update times. |
| `channel_thread` | `threads` | `ChannelThreadId` | `ChannelThreadRecord`: adapter name, platform conversation id, counterpart `principal`, topic, last inbound message id, and activity times. |
| `channel_thread` | `cursors` | adapter name | `ChannelCursorRecord`: the opaque position that the email transport last returned, so a restart resumes after the last fetched message. |

`ExternalPrincipalId` and `ChannelThreadId` are [branded ids](core.md#branded-ids) derived from the adapter name and the platform id, so one platform sender has one identity per adapter.

## Principals and trust

A sender has one of four roles.

| Role | Assigned by | Meaning |
|---|---|---|
| `owner` | configuration only (`principals`) | The verified person the resident answers routinely. `assignRole` never creates, changes, or removes it. |
| `member` | `assignRole` or configuration | A known workspace member reached through the channel. |
| `contact` | `assignRole` or configuration | A known outside contact. |
| `unknown` | default | A sender nobody has classified. |

Duty labels every `channel` event `untrusted`, whatever the role. The role travels as a label in the event data; the service attaches no `principal` to the trigger, so a message from the owner is not trusted above any other channel message until a duty owner verification exists.

<a id="inbound-path"></a>
## Inbound path

1. The adapter authenticates the platform request (a constant-time secret-token comparison for Telegram, a DKIM result for email, a message signature and replay window for WeCom, QQ, Slack, and Discord) before it acts on the body.
2. `ingest(adapter, message)` records the sender identity and the thread, then builds a CloudEvent through the duty parser's `channel` method with the sender role in the event data.
3. `ctx.duties.deliver` admits, dedupes, or drops the event and returns an `AdmissionDecision`, which `ingest` returns with the thread id and role.

A message that the CloudEvents parser refuses, for example because it exceeds `maxMessageBytes`, fails with `CHANNEL_MESSAGE_REJECTED` and leaves no event. Ingest after disposal fails with `CHANNEL_CLOSED`.

<a id="outbound-path"></a>
## Outbound path

`send({ threadId, text, agent?, signal? })` resolves the thread's counterpart and applies one rule.

| Counterpart | Route | Behavior |
|---|---|---|
| Verified owner | `routine` | The adapter sends at once; no `agent` is needed. |
| Anyone else | `approved` | The service calls `ctx.approval.request` with capability `external-send`, tool name `channel_send`, the thread, and the exact text; the adapter is called only after `allowed-once`. |

A `rejected` or `cancelled` outcome returns `{ status: 'denied', outcome }`. An `unavailable` outcome, or a non-owner send without an `agent` in an open turn, throws `CHANNEL_APPROVAL_REQUIRED`. Nothing reaches the platform before approval. Empty text, or text longer than the adapter's `maxTextLength`, fails with `CHANNEL_MESSAGE_INVALID` before approval is requested.

<a id="adapters"></a>
## Adapters

**Telegram.** A Bot API webhook mounted on `ctx.webServer` at the configured exact path. The route accepts POST only, compares the `X-Telegram-Bot-Api-Secret-Token` header with the stored secret in constant time over SHA-256 digests, and refuses a mismatch with 401 before it reads the body. Bodies above `maxBodyBytes` get 413. Only private, non-bot, text, non-edited messages are admitted; other updates get 200 and are dropped. A message that admission rejects gets 200 so Telegram does not retry it, and any other failure gets 503. Outbound text goes through `sendMessage` on the injected HTTP client with `redirect: 'error'`; the bot token appears in that URL, so the adapter drops the cause of a transport error.

**Email.** A poll loop on the injected clock calls `MailTransport.fetchNew` with the persisted cursor and `fetchLimit`. A message without a passing DKIM result is refused when `requireDkim` is set. The cursor advances past every fetched message, including a refused one. Replies use `MailTransport.send` with `Re:` plus the thread topic and the last inbound message id. IMAP and SMTP passwords are resolved through `ctx.credentials` for each call and handed to the transport; configuration holds only credential references.

**WeCom WeChat.** The callback of a WeCom self-built app on one route; every credential is a reference resolved per request. `GET` is the URL verification and answers the decrypted `echostr`. `POST` reads only the `Encrypt` element, checks `msg_signature` (SHA-1 over the sorted Token, timestamp, nonce, and encrypted text) in constant time, then the replay window, and only then decrypts with AES-256-CBC (IV from the first 16 key bytes, PKCS#7 padding to 32 bytes, layout `random(16) | length(4) | message | receive id`) and requires the receive id to equal the corp id. The XML reader expands no entity. Only text messages for the configured agent from a sender listed in `principals` (role `owner` or `member`) are admitted; every other message, including an external contact, gets an empty 200. A send fetches an access token from `gettoken` with the corp id and app secret, then posts a text to `message/send` for that member; the limit is 682 characters so the 2048-byte API limit always holds.

**QQ bot.** The QQ Bot open platform webhook. The bot secret repeated to 32 bytes is the ed25519 seed for both signing and verification. An event needs a valid `X-Signature-Ed25519` over the timestamp header plus the raw body and a timestamp inside `replayWindowSeconds`. The `op` 13 validation challenge is a signature over `event_ts` plus `plain_token`, which would sign caller-chosen text; it is therefore answered only for a URL-safe `plain_token` and a decimal `event_ts` inside the window, so the signed text can never contain the `{` of a valid event body. `C2C_MESSAGE_CREATE` messages are admitted and every event is acknowledged with `{"op":12,"d":0}`. Replies are passive: an access token is requested for each send and the message answers the thread's last inbound id with an increasing `msg_seq`; a thread without an inbound id cannot be answered.

**Slack.** An Events API route. The adapter requires one `X-Slack-Signature` and one `X-Slack-Request-Timestamp`, checks the timestamp against the replay window, reads the bounded body, and compares `v0=` plus the HMAC-SHA256 of `v0:{timestamp}:{body}` under the signing secret in constant time before it parses. `url_verification` answers `{ "challenge": ... }`. Direct messages (`channel_type` `im`) from a person, without a subtype or bot id, are admitted with the member id as the sender and the channel id as the conversation. Replies call `chat.postMessage` with `Authorization: Bearer`.

**Discord.** The interactions endpoint. The adapter requires one `X-Signature-Ed25519` and one `X-Signature-Timestamp`, checks the window, and verifies the signature over the timestamp plus the raw body with the application public key before it parses; any failure answers 401. PING answers `{ "type": 1 }`. An application command that carries a string option is admitted as a message from the invoking user (the member user in a server, the user in a direct message) and acknowledged with an ephemeral message holding `acknowledgementText`; the conversation is the user id and the time is read from the interaction snowflake. Replies open a direct-message channel through `POST /users/@me/channels` and post the text there with no mentions allowed, so a reply never lands in a shared channel.

## Credentials and audit

Bot tokens, webhook secrets, signing secrets, public keys, the WeCom corp id, agent id, app secret, Token and EncodingAESKey, and mail passwords exist only in `ctx.credentials`. Configuration holds reference names that validation checks at load. Errors and log lines name the adapter, thread, and error code; they carry no token, header value, URL with a token, or message text beyond what the Session already records.

## Lifecycle

`registerAdapter(adapter)` returns the disposer that removes the registration; a second adapter with the same name fails with `CHANNEL_ADAPTER_DUPLICATE`. The plugin registers its adapters, the poll loop, the webhook routes, and the service through effects. Disposal aborts in-flight sends, waits for them, stops the poll timer, removes the routes, and releases both storage domains.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxMessageBytes` | `65536` | Largest serialized event data in UTF-8 bytes; also the longest email reply. |
| `adapters.telegram.enabled` | `false` | Starts the Telegram adapter. |
| `adapters.telegram.path`, `botTokenCredential`, `secretTokenCredential` | required when enabled | Webhook path and the credential references for the bot token and the secret token. |
| `adapters.telegram.principals` | none | `{ externalId, role }` entries with numeric Telegram user ids. |
| `adapters.telegram.apiBaseUrl` | `https://api.telegram.org` | `https`, or `http` on a loopback host. |
| `adapters.telegram.maxBodyBytes` | `262144` | Largest accepted webhook body. |
| `adapters.telegram.requestTimeoutMs` | `15000` | Bot API request timeout. |
| `adapters.wecomWechat.enabled` | `false` | Starts the WeCom WeChat adapter. |
| `adapters.wecomWechat.path`, `corpIdCredential`, `agentIdCredential`, `secretCredential`, `tokenCredential`, `encodingAesKeyCredential` | required when enabled | Callback path and the credential references; each enabled webhook adapter needs its own path. |
| `adapters.wecomWechat.principals` | none | `{ externalId, role }` entries with WeCom user ids and the role `owner` or `member`; only these senders are admitted. |
| `adapters.qq.enabled` | `false` | Starts the QQ bot adapter. |
| `adapters.qq.path`, `appIdCredential`, `appSecretCredential` | required when enabled | Callback path and the credential references for the app id and the bot secret. |
| `adapters.qq.principals`, `tokenUrl` | none, `https://bots.qq.com/app/getAppAccessToken` | Entries with QQ user openids, and the URL that issues access tokens. |
| `adapters.slack.enabled` | `false` | Starts the Slack adapter. |
| `adapters.slack.path`, `botTokenCredential`, `signingSecretCredential` | required when enabled | Events path and the credential references for the bot token and the signing secret. |
| `adapters.slack.principals` | none | `{ externalId, role }` entries with Slack member ids. |
| `adapters.discord.enabled` | `false` | Starts the Discord adapter. |
| `adapters.discord.path`, `botTokenCredential`, `publicKeyCredential` | required when enabled | Interactions path and the credential references for the bot token and the application public key. |
| `adapters.discord.principals`, `acknowledgementText` | none, `Received.` | Entries with Discord user ids, and the private acknowledgement of a command. |
| `adapters.<platform>.apiBaseUrl` | `https://qyapi.weixin.qq.com`, `https://api.sgroup.qq.com`, `https://slack.com`, `https://discord.com/api/v10` | Platform API base URL for `wecomWechat`, `qq`, `slack`, and `discord`: `https`, or `http` on a loopback host. |
| `adapters.<platform>.maxBodyBytes`, `requestTimeoutMs`, `replayWindowSeconds` | `262144`, `15000`, `300` | Largest accepted callback body, milliseconds before an API request is aborted, and the largest accepted difference in seconds between a signed timestamp and the clock. |
| `adapters.email.enabled` | `false` | Starts the email adapter; requires a `mailTransport` plugin option. |
| `adapters.email.address`, `imap`, `smtp` | required when enabled | Mailbox and the two servers with their password credential references; `secure` defaults to `true`. |
| `adapters.email.principals` | none | `{ externalId, role }` entries with lowercase mail addresses. |
| `adapters.email.pollSeconds` | `60` | Seconds between polls. |
| `adapters.email.fetchLimit` | `20` | Messages per poll. |
| `adapters.email.requireDkim` | `true` | Refuses a message without a passing DKIM result. |

Defaults exist only in `resolveChannelsConfig`. Invalid configuration fails at load.

## Error codes

| Code | Raised when |
|---|---|
| `CHANNEL_ADAPTER_UNKNOWN` | No adapter is registered under the name. |
| `CHANNEL_ADAPTER_DUPLICATE` | An adapter is already registered under the name. |
| `CHANNEL_ADAPTER_INVALID` | An adapter name or limit is invalid. |
| `CHANNEL_MESSAGE_INVALID` | An inbound message or outbound text is empty, too long, or malformed. |
| `CHANNEL_MESSAGE_REJECTED` | The CloudEvents parser refused the message. |
| `CHANNEL_THREAD_NOT_FOUND` | No thread has the id. |
| `CHANNEL_APPROVAL_REQUIRED` | A send to a non-owner has no Agent to ask, or approval is unavailable. |
| `CHANNEL_ROLE_FORBIDDEN` | A role change would create or alter an owner. |
| `CHANNEL_CREDENTIAL_UNAVAILABLE` | A referenced credential resolves to nothing. |
| `CHANNEL_SEND_FAILED` | The platform refused or did not answer an approved send. |
| `CHANNEL_CLOSED` | The operation arrived after the service disposed. |

## Known Limitations and Deferred Work

- **No bundled mail client.** The host supplies the `MailTransport`; an IMAP and SMTP implementation needs a new dependency.
- **The owner label does not raise trust.** Raising an owner message above `untrusted` needs the duty owner verification.
- **No model-facing send tool.** `send` is a service method.
- **Private chats and plain text only.** Group chats, edits, attachments, and HTML mail bodies are dropped.
- **WeCom reaches members only; the reply path is unconfirmed.** Delivery of a reply typed in personal WeChat through the WeChat plugin to the callback is untested against a real tenant; the channels README holds the runbook.
- **Platform scope.** Discord admits slash-command text because the interactions endpoint carries no message events; QQ replies are passive and expire with the inbound message id; Slack admits direct messages only.
- **No access-token cache.** WeCom and QQ fetch a fresh access token for each send.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxchannels--channelservice"></a>

### `ctx.channels` — `ChannelService`

The `ctx.channels` service.

```ts cordis-catalog
/**
 * Register an adapter as an effect.
 * @param adapter - adapter instance; its `id` must be unused.
 * @returns an idempotent disposer that removes the adapter if it is still current.
 * @throws ChannelError with `CHANNEL_ADAPTER_INVALID` or `CHANNEL_ADAPTER_DUPLICATE`.
 */
registerAdapter(adapter: ChannelAdapter): () => void

/**
 * Admit one verified inbound message: record the sender and thread, label the message with the sender's standing,
 * normalize it into a CloudEvents trigger, and pass it to duty admission. A message from any sender is
 * `untrusted` at admission; the standing travels in the event data.
 * @param adapter - registered adapter instance that verified the message.
 * @param message - the verified message.
 * @returns the thread, the sender's standing, and the admission decision.
 * @throws ChannelError with `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`, `CHANNEL_MESSAGE_REJECTED`, or `CHANNEL_CLOSED`.
 */
ingest(adapter: string, message: InboundChannelMessage): Promise<ChannelIngestResult>

/**
 * Send a text on a thread. A reply to the verified owner is routine and leaves at once. Any other send is an
 * `external-send`: the approval service shows the exact text and nothing leaves unless it returns `allowed-once`.
 * @param request - thread, text, and the Agent that asks for approval.
 * @returns `sent` with the platform id, or `denied` with the approval outcome.
 * @throws ChannelError with `CHANNEL_THREAD_NOT_FOUND`, `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`,
 * `CHANNEL_APPROVAL_REQUIRED`, `CHANNEL_SEND_FAILED`, or `CHANNEL_CLOSED`.
 */
send(request: ChannelSendRequest): Promise<ChannelSendResult>

/**
 * Change the standing of a sender.
 * @param adapter - adapter instance.
 * @param externalId - platform sender id.
 * @param role - new standing; never `owner`.
 * @returns the stored identity.
 * @throws ChannelError with `CHANNEL_ROLE_FORBIDDEN` when the sender is the owner, `CHANNEL_ADAPTER_UNKNOWN`, or `CHANNEL_CLOSED`.
 */
assignRole(adapter: string, externalId: string, role: AssignableRole): Promise<ChannelIdentityRecord>

/**
 * Read one sender.
 * @param id - sender id.
 * @returns the identity, or `undefined` when the sender never wrote.
 */
identity(id: ExternalPrincipalId): ChannelIdentityRecord | undefined

/**
 * List senders.
 * @param adapter - restricts the list to one adapter instance.
 * @returns identities in storage order.
 */
identities(adapter?: string): readonly ChannelIdentityRecord[]

/**
 * Read one thread.
 * @param id - thread id.
 * @returns the thread, or `undefined` when unknown.
 */
thread(id: ChannelThreadId): ChannelThreadRecord | undefined

/**
 * List threads.
 * @param adapter - restricts the list to one adapter instance.
 * @returns threads in storage order.
 */
threads(adapter?: string): readonly ChannelThreadRecord[]

/**
 * List registered adapters.
 * @returns the instance names.
 */
listAdapters(): readonly string[]
```

Types: [AssignableRole](channels.md#records-and-storage-domains) · [ChannelAdapter](channels.md#adapters) · [ChannelIdentityRecord](channels.md#records-and-storage-domains) · [ChannelIngestResult](channels.md#inbound-path) · [ChannelSendRequest](channels.md#outbound-path) · [ChannelSendResult](channels.md#outbound-path) · [ChannelThreadId](channels.md#records-and-storage-domains) · [ChannelThreadRecord](channels.md#records-and-storage-domains) · [ExternalPrincipalId](channels.md#records-and-storage-domains) · [InboundChannelMessage](channels.md#inbound-path)

Source: [`packages/experimental/channels/src/types.ts`](../../packages/experimental/channels/src/types.ts)
<!-- END GENERATED cordis-surface -->
