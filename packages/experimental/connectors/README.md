---
description: "Mail and calendar connectors for Gmail and Google Calendar, Microsoft Graph, and IMAP/SMTP with CalDAV: duty events from provider pushes, search, read, draft, and approval-gated send and calendar changes."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-connectors

English | [中文](README.zh.md)

## Summary

Resident agents can follow a person's mail and calendar without holding the account. Each connected account turns provider changes into untrusted duty events and gives the model tools to search, read, and draft. Sending mail, creating an event, and answering an invitation wait for a person to approve the exact content. Every connector is disabled until it is configured.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when a resident should react to new mail or calendar changes and prepare replies, or when a model should look things up in a mailbox or calendar. It never sends or answers on its own: a person approves each send, event creation, and invitation answer.

### Minimal configuration

The root plugin owns the `connector_cursor` storage domain, the `connectors` service, the tools, and an optional push listener. Each provider is a separate plugin. All of them read OAuth tokens and app passwords from `ctx.credentials` by name.

```yaml
- name: '@moonweaveai/dsh-experimental-connectors'
  config:
    listener: true
    listenPort: 8788
- name: '@moonweaveai/dsh-experimental-connectors/google'
  config:
    enabled: true
    instance: work-google
    accessTokenCredential: GOOGLE_ACCESS_TOKEN
    emailAddress: me@example.com
    pubsubTopic: projects/demo/topics/gmail
    pubsubAudience: https://push.example.com/connectors/work-google
    pubsubServiceAccount: push@demo.iam.gserviceaccount.com
    calendarAddress: https://push.example.com/connectors/work-google
    calendarTokenCredential: GOOGLE_CHANNEL_TOKEN
```

| Field of the root plugin | Default | Meaning |
|---|---|---|
| `listener` | `false` | Binds the push listener. Without it, accounts that need pushes only catch up at start and on renewal. |
| `listenHost`, `listenPort` | `127.0.0.1`, `0` | Bind address and port; the listener serves `POST /connectors/<instance>`. |
| `maxPushBodyBytes`, `pushTimeoutMs` | `1048576`, `10000` | Largest push body, answered with 413 beyond it, and the read deadline. |
| `residents` | empty | Residents that receive every connector event; empty leaves routing to duty triggers. |
| `proposalTtlSeconds`, `maxProposals` | `3600`, `50` | How long and how many event proposals wait for `connector_create_event`. |
| `maxBodyChars`, `maxSearchResults` | `20000`, `25` | Bounds on text and results returned to the model. |
| `httpTimeoutMs`, `maxResponseBytes` | `15000`, `4194304` | Deadline and size cap of one provider call. |
| `maxDataBytes` | `65536` | Largest serialized event data accepted by duty admission. |

Every provider plugin accepts `enabled` (default `false`), `instance`, `renewBeforeSeconds`, `retrySeconds`, `resyncLimit`, and `maxPagesPerSync`. A misconfigured enabled provider fails when the configuration loads and registers nothing.

### Providers

| Module | Inbound changes | Renewal and recovery |
|---|---|---|
| `google` | Gmail `users.watch` to a Pub/Sub push; Calendar channels. | Gmail history sync from the stored history id; a 404 means the id expired and runs a bounded resync. Calendar sync tokens recover from 410 the same way. Watches renew before expiry. |
| `microsoft` | Graph change notifications for mail and calendar. | The validation-token handshake, `clientState` check, subscription renewal, delta links, and a bounded resync on 410. |
| `imap-caldav` | IMAP IDLE and CalDAV polling with sync tokens. | UID cursors per `UIDVALIDITY`; a changed validity or an invalid sync token runs a bounded resync. IDLE restarts before the server drops it. |

The IMAP, SMTP, and CalDAV protocols sit behind the typed `ImapCaldavTransports` interface, provided as `ctx.imapCaldavTransports`. A provider package implements it; this package ships none.

### Tools

| Tool | Approval | Purpose |
|---|---|---|
| `connector_search` | none | Search mail or events. |
| `connector_read` | none | Read one message or event. |
| `connector_draft` | none | Store a draft at the provider. Nothing is sent. |
| `connector_propose_event` | none | Hold an event proposal without creating it. |
| `connector_send` | `external-send`, exact content shown | Send a stored draft. |
| `connector_create_event` | `external-send`, exact content shown | Create the event of a proposal and invite its attendees. |
| `connector_respond_event` | `external-send`, exact content shown | Accept, decline, or tentatively accept an invitation. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**Events.** An account calls `host.emit`, which builds a CloudEvents 1.0 envelope with `createCloudEventParser(...).connector` and delivers it through `ctx.duties.deliver`. The source is `cantilune:connector/<instance>` and the trust is untrusted. A delivery failure leaves the stored cursor unchanged, so the next push repeats the change.

**Push authentication.** Google mail pushes carry an OIDC token that the account verifies against Google's signing keys: RS256 signature, issuer, audience, the push service account's verified email, and expiry. Calendar pushes carry the channel id and token chosen at registration. Microsoft notifications must carry the subscription id and `clientState` stored for the account. Any other push is refused with 401 and nothing is fetched.

**Approval.** The `tools/pre-execute` gate reads the draft, proposal, or event, shows its exact recipients, subject, and body, or its title, times, and attendees, and records a digest for the call. The tool body reads the content again and refuses when the digest differs or no approval was recorded. With no approval service, the gate denies.

**Cursors.** `connector_cursor` stores one record per account and scope: the provider cursor, the watch id and expiry, and the count, time, and reason of bounded resyncs. Records survive restarts; an account catches up from them when it starts.

**Secrets.** Credentials are read per call and never stored in records, events, audit text, or errors. Error text names the provider operation and status only.

<a id="model-experience"></a>
## Model Experience

### Search and read tools

#### What the model sees

`connector_search` takes `account`, `kind` (`mail` or `event`), `query`, and an optional `limit`, and returns one line per result with its id, title, detail, and time. `connector_read` takes an id and returns the sender or organizer, time, recipients, location, and body bounded by `maxBodyChars`. Both results begin with a label that says the content is untrusted provider data.

#### Token effect

The tool descriptions cost a fixed amount per request while the plugin is mounted. A search adds at most `maxSearchResults` short lines, and a read adds one bounded body, which stays in history until compaction.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

### Draft and proposal tools

#### What the model sees

`connector_draft` returns the stored `draftId`, recipients, and subject with a note that nothing was sent. `connector_propose_event` returns a `proposalId`, its title and times, and the time the proposal expires, with a note that nothing was created. Neither asks the person anything.

#### Token effect

A fixed description cost while mounted; each call appends its arguments and one short result.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

### Approval-gated tools

#### What the model sees

`connector_send`, `connector_create_event`, and `connector_respond_event` run only after a person approves the content shown. The person sees the recipients, subject, and body, or the title, times, and attendees, or the invitation answer with the event. After approval the result is one confirmation line. A denial, a draft or event that changed after approval, or a missing approval service reaches the model as the tool error and sends nothing.

#### Token effect

A fixed description cost while mounted; each call appends its arguments and one short result or error.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No bundled IMAP, SMTP, or CalDAV client** — `imap-caldav` runs against `ctx.imapCaldavTransports`; a provider package that wraps a maintained client is deferred.
- **Pre-issued credentials** — OAuth access tokens are read from `ctx.credentials`; this package does not run an OAuth flow or refresh tokens.
- **Public push endpoint is deployment work** — Gmail and Graph pushes need a public HTTPS route to the listener and, for Gmail, a Pub/Sub topic and subscription.
- **Plain-text drafts** — drafts carry text only; attachments are not read or sent.
- **Invitation answers use `external-send`** — the autonomy matrix has no separate calendar-answer class.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
