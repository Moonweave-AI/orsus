---
description: "External chat channels for resident agents: signed Telegram, email, WeCom WeChat, WeChat Official Account, WeChat Customer Service, QQ, Slack, and Discord messages become untrusted duty events, and outbound text follows owner and approval rules."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-channels

English | [中文](README.zh.md)

## Summary

Provides `ctx.channels`, the registry of adapters connecting a resident to outside chat platforms. An adapter verifies the platform signature, maps the sender to a stored principal (`owner`, `member`, `contact`, or `unknown`), and passes the message to duty admission as an untrusted CloudEvent with the `channel` source kind. Replies to the verified owner are routine; any other text is sent only after a one-time approval of its exact wording. Eight adapters ship, all off unless configured: a Telegram Bot API webhook, an email poller, and signed webhooks for WeCom WeChat, WeChat Official Account, WeChat Customer Service, QQ bot, Slack, and Discord. Personal WeChat remains `PLATFORM_RESTRICTED` and is never emulated or substituted.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when a resident should receive messages from, and answer to, people outside the workspace on Telegram, by email, or through WeCom WeChat, QQ, Slack, or Discord. It requires the `storageDomain`, `duties`, `approval`, and `credentials` services, and every webhook route additionally needs the `webServer` service. Mount `@moonweaveai/orsus-experimental-duty` and `@moonweaveai/orsus-host-webserver` first.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-channels'
  config:
    adapters:
      telegram:
        enabled: true
        path: /channels/telegram
        botTokenCredential: telegram-bot-token
        secretTokenCredential: telegram-webhook-secret
        principals:
          - { externalId: '123456789', role: owner }
```

| Field | Default | Meaning |
|---|---|---|
| `maxMessageBytes` | `65536` | Largest serialized event data in UTF-8 bytes; a larger inbound message is refused with `CHANNEL_MESSAGE_REJECTED`. It is also the longest email reply. |
| `adapters.telegram.enabled` | `false` | Starts the Telegram adapter and its webhook route. |
| `adapters.telegram.path` | required when enabled | Exact absolute path of the webhook route on the web server. |
| `adapters.telegram.botTokenCredential` | required when enabled | Credential reference holding the bot token. The token is read per call and never stored in configuration. |
| `adapters.telegram.secretTokenCredential` | required when enabled | Credential reference holding the webhook secret token that Telegram echoes in the `X-Telegram-Bot-Api-Secret-Token` header. |
| `adapters.telegram.principals` | none | Senders with a standing above `unknown`: a list of `{ externalId, role }` with a numeric Telegram user id. Nobody is the owner unless listed here. |
| `adapters.telegram.apiBaseUrl` | `https://api.telegram.org` | Bot API base URL: `https`, or `http` on a loopback host. |
| `adapters.telegram.maxBodyBytes` | `262144` | Largest accepted webhook body. |
| `adapters.telegram.requestTimeoutMs` | `15000` | Milliseconds before a Bot API request is aborted. |
| `adapters.wecomWechat.enabled` | `false` | Starts the WeCom WeChat adapter and its callback route. |
| `adapters.wecomWechat.path` | required when enabled | Exact absolute path of the callback route; every enabled webhook adapter needs its own path. |
| `adapters.wecomWechat.corpIdCredential`, `agentIdCredential`, `secretCredential`, `tokenCredential`, `encodingAesKeyCredential` | required when enabled | Credential references for the corp id, the numeric agent id, the app secret, the callback Token, and the callback EncodingAESKey. |
| `adapters.wecomWechat.principals` | none | WeCom user ids with the role `owner` or `member`. Only listed members are admitted; any other sender is dropped. |
| `adapters.wechatOfficialAccount.enabled` | `false` | Starts the WeChat Official Account adapter and its callback route (`GET` SHA-1 verification, `POST` XML with `encrypt_type=aes` required by default and DTD/ENTITY rejected). |
| `adapters.wechatOfficialAccount.path`, `appIdCredential`, `appSecretCredential`, `tokenCredential`, `encodingAesKeyCredential` | required when enabled (`encodingAesKeyCredential` required when `requireEncrypted` is `true`) | Callback path and credential references; `requireEncrypted` defaults to `true`. |
| `adapters.wechatOfficialAccount.principals` | none | `{ externalId, role }` entries with Official Account OpenIDs. |
| `adapters.wechatCustomerService.enabled` | `false` | Starts the WeChat Customer Service (Kf) adapter and its `kf_msg_or_event` callback route with durable `sync_msg` cursors. |
| `adapters.wechatCustomerService.path`, `corpIdCredential`, `secretCredential`, `tokenCredential`, `encodingAesKeyCredential` | required when enabled | Callback path and credential references; optional `openKfid`, `syncPageLimit` (`100`), and `maxSyncPages` (`20`). |
| `adapters.wechatCustomerService.principals` | none | `{ externalId, role }` entries with customer `external_userid` values. |
| `adapters.qq.enabled` | `false` | Starts the QQ bot adapter and its callback route. |
| `adapters.qq.path`, `appIdCredential`, `appSecretCredential` | required when enabled | Callback path and the credential references for the bot app id and the bot secret, which derives the signing keys. |
| `adapters.qq.principals` | none | `{ externalId, role }` entries with QQ user openids. |
| `adapters.qq.tokenUrl` | `https://bots.qq.com/app/getAppAccessToken` | URL that issues access tokens. |
| `adapters.slack.enabled` | `false` | Starts the Slack adapter and its events route. |
| `adapters.slack.path`, `botTokenCredential`, `signingSecretCredential` | required when enabled | Events path and the credential references for the bot token and the signing secret. |
| `adapters.slack.principals` | none | `{ externalId, role }` entries with Slack member ids. |
| `adapters.discord.enabled` | `false` | Starts the Discord adapter and its interactions route. |
| `adapters.discord.path`, `botTokenCredential`, `publicKeyCredential` | required when enabled | Interactions path and the credential references for the bot token and the application public key (64 hex characters). |
| `adapters.discord.principals` | none | `{ externalId, role }` entries with Discord user ids. |
| `adapters.discord.acknowledgementText` | `Received.` | Private reply that the interaction answer shows to the user who ran the command. |
| `adapters.<platform>.apiBaseUrl` | `https://qyapi.weixin.qq.com`, `https://api.sgroup.qq.com`, `https://slack.com`, `https://discord.com/api/v10` | Platform API base URL for `wecomWechat`, `qq`, `slack`, and `discord`: `https`, or `http` on a loopback host. |
| `adapters.<platform>.maxBodyBytes`, `requestTimeoutMs` | `262144`, `15000` | Largest accepted callback body, and milliseconds before a platform API request is aborted. |
| `adapters.<platform>.replayWindowSeconds` | `300` | Largest accepted difference in seconds between a signed timestamp and the clock. |
| `adapters.email.enabled` | `false` | Starts the email adapter and its poll loop. |
| `adapters.email.address` | required when enabled | Mailbox address; replies are sent from it. |
| `adapters.email.imap`, `adapters.email.smtp` | required when enabled | `{ host, port, secure, user, passwordCredential }`; `secure` defaults to `true`, and `passwordCredential` is a credential reference. |
| `adapters.email.principals` | none | Same as Telegram, with lowercase mail addresses as `externalId`. |
| `adapters.email.pollSeconds` | `60` | Seconds between polls. |
| `adapters.email.fetchLimit` | `20` | Largest number of messages per poll. |
| `adapters.email.requireDkim` | `true` | Refuses a message without a passing DKIM result. |

Defaults are applied only by `resolveChannelsConfig`. Unknown keys, missing required fields on an enabled adapter, malformed credential references or paths, non-numeric Telegram owner ids, malformed WeCom, QQ, Slack, or Discord sender ids, a WeCom principal that is neither owner nor member, non-lowercase mail owners, duplicate principals, two adapters on one path, and an API URL that is neither `https` nor loopback `http` fail at load. Enabling email without a mail transport also fails at load.

### Providing the mail transport

The email adapter speaks to a typed `MailTransport` (`fetchNew` and `send`) that the host supplies through `createChannelsPlugin({ clock, httpClient, mailTransport })`. The package ships no IMAP or SMTP client; the transport receives the resolved account, including the password read from `ctx.credentials` for that call, and must not log it.

```ts
import type { MailTransport } from '@moonweaveai/orsus-experimental-channels'

declare const transport: MailTransport
```

### Sending from a tool or controller

```ts
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Context } from '@moonweaveai/cordis'
import type { ChannelThreadId } from '@moonweaveai/orsus-experimental-channels'

declare const ctx: Context
declare const agent: Agent, threadId: ChannelThreadId

const result = await ctx.channels.send({ threadId, text: 'Done: the report is attached.', agent })
// result.status is 'sent' (route 'routine' or 'approved') or 'denied' with the approval outcome.
```

An owner thread sends immediately and needs no `agent`. Every other thread requires an `agent` in an open turn; without one, or when approval is unavailable, `send` throws `CHANNEL_APPROVAL_REQUIRED` and sends nothing.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Storage.** Two storage domains hold state. `channel_identity` (`identities`) stores one record per adapter and sender with its role, display name, and first and last seen times. `channel_thread` (`threads`, `cursors`) stores one record per conversation, with its counterpart, last inbound message id, and the email poll cursor. The ids are the branded `ExternalPrincipalId` and `ChannelThreadId`.

**Principals.** Configuration seeds roles at start. `owner` comes only from configuration; `assignRole` changes a sender between `member`, `contact`, and `unknown` and refuses to change an existing owner with `CHANNEL_ROLE_FORBIDDEN`. An unlisted sender is recorded as `unknown`.

**Inbound.** `ingest` records the sender and thread, builds a CloudEvent through the duty parser's `channel` method with the role in the event data, and calls `ctx.duties.deliver`. Duty admission labels every `channel` event untrusted, including one from the owner; the owner role is a label in the event data and attaches no `principal` to the trigger.

**Outbound.** `send` sends a reply to the verified owner as `routine`. For every other counterpart it calls `ctx.approval.request` with capability `external-send`, the thread, and the exact text, and calls the adapter only after `allowed-once`. A rejected, cancelled, or unavailable outcome returns `denied` or throws `CHANNEL_APPROVAL_REQUIRED` without contacting the platform. Empty text, or text longer than the adapter's `maxTextLength` (4096 for Telegram), is refused with `CHANNEL_MESSAGE_INVALID` before approval is asked.

**Telegram.** The webhook route compares the secret-token header against the stored secret in constant time, over SHA-256 digests, before it reads the body, and refuses a mismatch with 401. Only private, non-bot, text, non-edited messages are admitted; other updates get 200 and are dropped. A message admission rejects gets 200 and is logged, so Telegram does not retry it; other failures get 503 and Telegram retries. Outbound `sendMessage` goes through the injected HTTP client; the bot token is in the request URL, so a transport error drops its cause before it reaches a log or the model.

**Email.** The poll loop runs on the injected clock and fetches up to `fetchLimit` messages after the persisted cursor. A message without a passing DKIM result is refused when `requireDkim` is set, and the cursor still advances so the same message is not fetched again. Replies reuse the thread subject and `inReplyTo`.

**WeCom WeChat.** A self-built app callback on one route. `GET` is the URL verification: it checks `msg_signature` (SHA-1 over the sorted Token, timestamp, nonce, and `echostr`) and the replay window, decrypts `echostr`, checks that the receive id equals the corp id, and answers the plain text. `POST` rejects DTD/ENTITY declarations (`400`), reads only the `Encrypt` field, checks `msg_signature` over it, then the replay window, and only then decrypts (AES-256-CBC, key from the EncodingAESKey, PKCS#7 padding to 32 bytes) and checks the receive id. Text messages for the configured agent from a listed member are admitted; everything else, including any external contact, gets an empty 200. Replies use the app message API: each send fetches an access token from the corp id and app secret, then posts a text to the member (at most 682 characters, which fits the 2048-byte limit). The app secret and the access token travel in request URLs, so transport errors drop their cause.

**WeChat Official Account.** `GET` verifies SHA-1 `signature` (`token`, `timestamp`, `nonce`) and echoes `echostr`. `POST` rejects DTD/ENTITY declarations, verifies `signature` plus `msg_signature` and AES-256-CBC decryption with `receiveId === appId` (plaintext rejected while `requireEncrypted` is `true`), updates durable 48h/5-msg or 1m/3-msg reply windows, enqueues text messages into the bounded async queue, and responds HTTP `200` `'success'`. Outbound `custom/send` uses a single-flight access-token cache, refreshes once on `40001`/`40014`/`42001`, retries `429`/`45009`/`45011`/`-1` with backoff, and refuses expired/exhausted windows (plus `45015`/`45047`). `buildWechatOaPassiveReplyXml` formats optional encrypted passive XML replies.

**WeChat Customer Service (Kf).** Uses WeCom Kf APIs on its own route, separate from self-built apps. `GET` decrypts `echostr`; `POST` verifies `msg_signature`, replay window, `corpId`, and DTD/ENTITY rejection, then responds HTTP `200` immediately while triggering a coalesced serialized `sync_msg` loop that persists `next_cursor` in `channel_thread.cursors` strictly after page enqueue succeeds. Outbound `send_msg` enforces the 48h/5-msg window and maps `95001`/`95002`/`95010`/`95011`; `sendMsgOnEvent` sends single-use 20s welcome replies outside quota, and `recallMsg` enforces the 2-minute recall window while preserving quota.

**QQ bot.** An official QQ Bot webhook. The bot secret, repeated to 32 bytes, is the ed25519 seed. Events need a valid `X-Signature-Ed25519` over the timestamp header plus the raw body and a timestamp inside the replay window. The `op` 13 validation challenge is answered with a signature over `event_ts` and `plain_token`; because that is a signature over caller-chosen text, the challenge is accepted only for a URL-safe `plain_token` and a decimal `event_ts` inside the replay window, so the text can never be a signed event. `C2C_MESSAGE_CREATE` private messages are admitted. Replies are passive: each send fetches an access token, then answers the received message id with an increasing `msg_seq`.

**Slack.** An Events API route. The request needs `X-Slack-Signature` equal to `v0=` plus the HMAC-SHA256 of `v0:{timestamp}:{body}` under the signing secret and a timestamp inside the replay window; the check runs before the body is parsed. `url_verification` answers its challenge. Direct messages (`im`) from people, without a subtype or bot id, are admitted. Replies use `chat.postMessage` with the bot token as a bearer header.

**Discord.** An interactions endpoint. The request needs an ed25519 `X-Signature-Ed25519` over `X-Signature-Timestamp` plus the raw body, verified with the application public key, and a timestamp inside the replay window; failures answer 401 as Discord requires. PING answers PONG. A slash-command invocation with a string option is admitted as a message from the invoking user and acknowledged with a private reply. Replies open a direct-message channel with the user through the bot REST API and post there, so a reply never appears in a shared channel, and `allowed_mentions` is empty.

**Teardown.** The service, the poll timer, in-flight sends, and the webhook routes are effects of the plugin. HMR disposal unregisters the adapters, aborts in-flight work, waits for it, removes the route, and releases both storage domains. Audit logs name the adapter and thread, never tokens or message text.

### Live WeCom reply test

Whether a reply typed in personal WeChat reaches the app callback has not been tested against a real tenant. A WeCom admin can run the test with the procedure below. The offline suites cover signatures, decryption, replay windows, sender mapping, admission, and approval for all four chat adapters against loopback servers with generated keys, plus a local run that plays the WeCom server end to end; no test calls a real platform.

1. Save five credentials in the configuration UI or in `.env`, under the exact names the configuration below references: the corp id (`wecom-corp-id`), the numeric agent id (`wecom-agent-id`), the app secret (`wecom-secret`), the callback Token (`wecom-token`), and the callback EncodingAESKey (`wecom-encoding-aes-key`). The adapter reads them only through `ctx.credentials`.
2. Enable the adapter in `cordis.yml`; the Host then serves the callback at `/channels/wecom`, and `principals` lists the WeCom user ids that may write to the app.

```yaml
- name: '@moonweaveai/orsus-experimental-channels'
  config:
    adapters:
      wecomWechat:
        enabled: true
        path: /channels/wecom
        corpIdCredential: wecom-corp-id
        agentIdCredential: wecom-agent-id
        secretCredential: wecom-secret
        tokenCredential: wecom-token
        encodingAesKeyCredential: wecom-encoding-aes-key
        principals:
          - { externalId: zhangsan, role: owner }
```

3. Call `checkWecomReadiness(config, credentials)` with the resolved adapter settings. It reports missing credential names and malformed formats (Token of 3 to 32 letters and digits, EncodingAESKey of 43 base64 characters that decode to 32 bytes, numeric agent id) and never returns a value.
4. In the WeCom admin console, create a self-built app, copy its corp id, agent id, and secret, and open its Receive Messages settings to set the callback URL (`https://<public host>/channels/wecom`), the Token, and the EncodingAESKey. WeCom sends the verification request when you save; the adapter answers it only when the Token and key match.
5. Make the callback URL reachable over HTTPS from the public internet. For replies, check whether the app requires a trusted domain or a trusted IP entry for the Host's outbound address; the admin must confirm this in the app settings.
6. In the WeChat plugin settings of the WeCom tenant, enable the option that lets members receive and reply to chat messages in the WeChat plugin, and make sure the listed members are in the app's visible range.
7. Send a message to the app from the member's WeChat, then check that the resident received an untrusted event; ask the resident to reply and confirm the text arrives in WeChat; finally type a reply in WeChat and check whether a callback arrives. Record the outcome (received or not, with the date) under Known Limitations in this README.

<a id="further-exploration"></a>
## Further Exploration

- [Channels subsystem](../../../docs/subsystems/channels.md): records, error codes, and the trust and approval rules.
- [Duty package](../duty/README.md): admission, the `channel` trigger source, and trust labels.
- [Approval subsystem](../../../docs/subsystems/approval.md): the `external-send` request this package raises.

<a id="model-experience"></a>
## Model Experience

### Inbound channel messages

#### What the model sees

The package registers no prompt text or tool schemas. A channel message reaches the resident through duty as an untrusted message with the `duty-trigger` source that carries the adapter id, the sender's role, and the text; the Session logs it as a `user/message`, like any duty message.

#### Token effect

Each admitted message adds its own text and a short envelope to the resident thread. A dropped or refused message adds nothing.

#### KV Cache effect

A message appends to the end of the resident thread, so the existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No bundled mail client.** The email adapter consumes a `MailTransport` that the host supplies; an IMAP and SMTP implementation needs a new dependency and is deferred. Enabling email without a transport fails at load.
- **The owner label does not raise trust.** Duty labels every `channel` event untrusted. Raising an owner message above untrusted needs the duty owner verification and an interface change in `duty`.
- **No model-facing send tool.** `ctx.channels.send` is a service method; a tool that lets a resident draft a reply is a follow-up.
- **WeCom reaches members only, and the reply path is untested.** Delivery of a reply typed in personal WeChat through the WeChat plugin to the app callback is untested against a real tenant; the runbook above is the procedure to test it. Only listed members are admitted, and unofficial WeChat protocols are not used.
- **Platform scope.** Discord admits slash-command text, not free direct messages, because the interactions endpoint carries no message events. QQ replies are passive: they answer a received message id and expire with it. Slack admits direct messages only. Other platforms register through `registerAdapter`.
- **No access-token cache on WeCom/QQ.** WeCom and QQ send fetch a fresh access token per message; Official Account and Customer Service use single-flight cached tokens.
- **Private chats and plain text only.** Group chats, edited messages, attachments, and HTML mail bodies are dropped.
- **No retry queue.** A failed outbound send is reported to the caller and is not queued.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
