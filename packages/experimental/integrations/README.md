---
description: "Connected apps for members and agents: a reviewed catalogue, accounts with secrets in the credential store, per-operation rules, approval of exact content, receipts, chosen parts and window choices, and change events."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-integrations

English | [中文](README.zh.md)

## Summary

A member connects an account of an outside product once, and agents use it through two tools without ever seeing the secret. Reads run, every change asks a person with its exact content unless the member chose otherwise, and each change leaves a receipt. Apps are registered by other plugins. When a display name does not identify the OAuth grant, the app returns `renewal: 'separate'` to create a fresh connection with its own rules.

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

Choose this package when members and their agents should work in self-hosted or own-account products, such as a forge, a chat server, or a file share. Add an app plugin that calls `ctx.integrations.registerApp`; without one the package offers only the catalogue.

### Minimal configuration

The plugin needs `storageDomain`, `credentials`, `spaceRegistry`, `tools`, and `agents`. Approval, settings, the web server, the workspace domain, taint, autonomy, duties, and the schedule dispatcher are used when present.

```yaml
- name: '@moonweaveai/orsus-experimental-integrations'
  config:
    freeOnly: true
```

| Field | Default | Meaning |
|---|---|---|
| `freeOnly` | `true` | Refuses apps whose calls can produce a bill. Members change it on the settings of Apps. |
| `pollSeconds` | `300` | Seconds between two questions for changes; also a member setting. |
| `receiptDays`, `receiptCount` | `90`, `5000` | Age and number limits of receipts; the days are a member setting. |
| `requestTimeoutMs`, `maxBodyBytes` | `30000`, `5000000` | Deadline and largest answer of one request to a server. |
| `maxRetries`, `maxWaitMs` | `2`, `20000` | Repeats of a read that a server asked to slow down. |
| `maxItems` | `100` | Most items one list operation returns. |
| `deliveryDays`, `deliveryCount` | `14`, `5000` | Memory of changes for de-duplication. |
| `maxDeliveryBytes`, `deliveryAttempts` | `1000000`, `8` | Largest delivery and most offers to a failing listener. |
| `retrySeconds`, `maxBackoffSeconds`, `startDelayMs` | `30`, `3600`, `2000` | Pauses after failures and before the first offer after start. |
| `signInTtlMs`, `refreshBeforeMs` | `600000`, `60000` | Life of a started sign-in and early token renewal. |
| `findOperations`, `resultChars`, `approvalChars` | `12`, `20000`, `20000` | Bounds of the tool answers and of content a person is asked to approve. |

### Who may use what

A connection of access `member` serves its owner and the agents that work for the owner; access `space` serves the members and agents of its Space. Guests use and connect nothing. The owner and Space managers change a connection; only the owner shares it or changes its account. An agent acts for the member who started its Session, a resident without such a record for the one owner of its Space; when that is unknown, no account is offered.

A member can limit a connection to chosen parts, such as repositories, when the app's `presentation.scope` names them. A member who may steer a Session or agent can also choose which connections that window uses. Both limit agents and automations, not the member's own page.

Under a choice of parts, a call that names a chosen part in the app's scope input is answered with what lies in that part; rows that state another part are still removed. A read that names none keeps only rows that state a chosen part, and a change that names none is refused. Names are compared exactly. An operation whose query or address the caller writes (`unscoped`) is refused, and an operation whose input does not settle where its record lies asks the server first (`locate`).

Set `requireApproval: true` on an operation to require confirmation of each call and its exact input. A saved `allow` then behaves as `ask`, and `block` still prevents execution. A rule update that tries to allow this operation fails without saving any part of the update. Automatic page reads cannot approve it.

A connection view reports `lastUsedAt` and the agents that used it.

<a id="understand-the-implementation"></a>
## Understand the implementation

The stream `integrations/changes` yields a directory revision when it opens and after each change of a connection, a registered app, or the settings, so a client keeps a `directory` answer until the revision moves.

HTTP 403 with `X-RateLimit-Remaining: 0` or a valid `Retry-After` reports a rate limit. Other 403 responses report denied access. The HTTP client never retries a 403 automatically.

The Host imports the same `IntegrationError` constructor as the `/errors` and `/http` exports. The bundle keeps that module external so app failures retain their status and outcome when the Host handles them.

**State.** The storage domain `integration` holds connections, receipts, feed cursors, deliveries, and window choices. No row holds a secret. Secrets are the grant record `integrations/<connection>` of `ctx.credentials`, which the local provider keeps apart for each signed-in account.

**Secrets and resident agents.** The package checks the access rules above and then reads a secret as the Host, outside the resident's credential grant. The secret goes into the request; results, errors, previews, and receipts have sign-in values removed.

**Calls.** `prepare` validates the input and returns the preview and a digest over connection, operation, and input. `call` refuses a blocked operation, another digest, and an "ask" rule without approval. A change stores a `running` receipt before the request leaves and ends as `done`, `failed`, or `unknown`. A repeated idempotency key sends nothing. At start every `running` receipt becomes `unknown`.

**Changes.** While a connection is watched, the schedule dispatcher asks the app for changes; a server can also post signed deliveries to `/api/integrations/events/<connection>`. Changes are stored before a listener runs, so each is offered once it is accepted, also after a restart. Every change of a polled answer is taken; while a connection has no room for more, its position stays and the next question asks for them again. `maxEventsPerDelivery` limits only a posted delivery. OAuth sign-ins return to `/api/integrations/oauth-callback`.

A sign-in method may use `watchOnConnect` to save a requested watch with the new connection. Rechecks and renewals preserve the member's choice. Apps may use `events.observe` to request a read between scheduled polls. Each watched connection shares one observer. Changes during a read trigger one follow-up read. Stopping the watch, disconnecting, changing accounts or unloading the app releases the observer. Scheduled polls continue if observation fails.

**Remote and pages.** The `integrations` namespace serves the Plugins pages, and the workspace domain kind `connection` announces changes to them.

<a id="model-experience"></a>
## Model Experience

### Lookup tool

#### What the model sees

`connector_find` takes an optional `query` and `app`. It returns the accounts the Session may use with their status and chosen parts, and at most `findOperations` matching operations with their input schema and whether they need approval. Without an account it names the page where a member connects one.

#### Token effect

The two tool descriptions cost a fixed amount per request and name no app. An answer is bounded by `resultChars`.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

### Call tool

#### What the model sees

`connector_call` takes `connection`, `operation`, and `input`, and returns the data of the app, with a receipt id for a change. A rule of "ask", or a change in a Session that read untrusted content, waits for a person who sees the preview and the exact input. A refusal names the next step. Both tools' results are labelled untrusted.

#### Token effect

Each call appends its arguments and one result bounded by `resultChars`.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Chosen parts and direct contexts** — `open` gives requests that cannot be limited to chosen parts, so it refuses an agent actor while parts are chosen.
- **Reads across an account** — with chosen parts, a read that names no part is answered only when its rows say which part they belong to.
- **Reachable addresses** — deliveries and OAuth sign-ins need the Host's web address to be reachable from the server or browser concerned.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
