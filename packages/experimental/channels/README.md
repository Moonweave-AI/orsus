---
description: "External chat channels for resident agents: signed Telegram and email messages become untrusted duty events, and outbound text follows owner and approval rules."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-channels

English | [中文](README.zh.md)

## Summary

Provides `ctx.channels`, the registry of channel adapters that connect a resident to outside chat platforms. An adapter verifies the platform's signature, maps the sender to a stored principal (`owner`, `member`, `contact`, or `unknown`), and passes the message to duty admission as a CloudEvent with the `channel` source kind, which duty always treats as untrusted. Outbound text to the verified owner goes out as a routine reply; any other text goes through the approval service with the exact text shown and is sent only after a one-time grant. The package ships two adapters, a Telegram Bot API webhook and an email poller over a typed mail transport. Both are off unless configured.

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

Choose this package when a resident should receive messages from, and answer to, people outside the workspace on Telegram or by email. It requires the `storageDomain`, `duties`, `approval`, and `credentials` services, and the Telegram route additionally needs the `webServer` service. Mount `@moonweaveai/dsh-experimental-duty` and `@moonweaveai/dsh-host-webserver` first.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-channels'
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
| `adapters.email.enabled` | `false` | Starts the email adapter and its poll loop. |
| `adapters.email.address` | required when enabled | Mailbox address; replies are sent from it. |
| `adapters.email.imap`, `adapters.email.smtp` | required when enabled | `{ host, port, secure, user, passwordCredential }`; `secure` defaults to `true`, and `passwordCredential` is a credential reference. |
| `adapters.email.principals` | none | Same as Telegram, with lowercase mail addresses as `externalId`. |
| `adapters.email.pollSeconds` | `60` | Seconds between polls. |
| `adapters.email.fetchLimit` | `20` | Largest number of messages per poll. |
| `adapters.email.requireDkim` | `true` | Refuses a message without a passing DKIM result. |

Defaults are applied only by `resolveChannelsConfig`. Unknown keys, missing required fields on an enabled adapter, malformed credential references or paths, non-numeric Telegram owner ids, non-lowercase mail owners, duplicate principals, and an `apiBaseUrl` that is neither `https` nor loopback `http` fail at load. Enabling email without a mail transport also fails at load.

### Providing the mail transport

The email adapter speaks to a typed `MailTransport` (`fetchNew` and `send`) that the host supplies through `createChannelsPlugin({ clock, httpClient, mailTransport })`. The package ships no IMAP or SMTP client; the transport receives the resolved account, including the password read from `ctx.credentials` for that call, and must not log it.

```ts
import type { MailTransport } from '@moonweaveai/dsh-experimental-channels'

declare const transport: MailTransport
```

### Sending from a tool or controller

```ts
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Context } from '@moonweaveai/cordis'
import type { ChannelThreadId } from '@moonweaveai/dsh-experimental-channels'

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

**Teardown.** The service, the poll timer, in-flight sends, and the Telegram route are effects of the plugin. HMR disposal unregisters the adapters, aborts in-flight work, waits for it, removes the route, and releases both storage domains. Audit logs name the adapter and thread, never tokens or message text.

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
- **Two adapters.** Telegram and email only; other platforms register through `registerAdapter`.
- **Private chats and plain text only.** Group chats, edited messages, attachments, and HTML mail bodies are dropped.
- **No retry queue.** A failed outbound send is reported to the caller and is not queued.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
