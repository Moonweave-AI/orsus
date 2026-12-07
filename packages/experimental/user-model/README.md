---
description: "The ctx.userModel service: the owner's stated preferences, routines inferred untrusted until a human confirms them, and interruption boundaries, kept in resident memory and injected as logged context."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-user-model

English | [中文](README.zh.md)

## Summary

`ctx.userModel` keeps a durable profile of the owner a resident serves: stated preferences, routines inferred from calendar and activity, and boundaries that say which topics and hours must never interrupt the owner. Items are facts in `ctx.memory` under the `user-model` scope and use memory's trust levels. A stated item is `verified`. An inferred routine is `untrusted` until a human confirms it; a model, a tool, or any call inside an agent turn cannot confirm. The service answers whether an interruption crosses a boundary and queues the verified items as one logged message.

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

Load the plugin after a `ctx.memory` provider. It registers `ctx.userModel`. Every method takes the resident whose memory holds the model.

| Config | Default | Meaning |
|---|---|---|
| `maxTextChars` | `400` | Longest preference value, routine description, and boundary reason |
| `pageSize` | `100` | Facts read per memory page while scanning a resident |
| `sensitiveTerms` | credentials, health, finance, identity, beliefs | Whole words or phrases that block an inferred routine, matched ignoring case |
| `boundaryRefreshSeconds` | `60` | Seconds between rereads of every resident's boundaries for the intervention policy |

| Method | Purpose |
|---|---|
| `setPreference(request)` | Store a preference stated by a human outside an agent turn, `verified`; a later item with the same key and another value replaces it, and the same value again keeps the existing item |
| `setBoundary(request)` | Store a topics or hours boundary stated by a human outside an agent turn, `verified` |
| `inferRoutine(request)` | Store a routine inferred from `calendar` or `activity`, `untrusted`, in a fixed category |
| `confirm(request)` | Raise an unconfirmed item to `verified` as a human-only, logged action |
| `retract(request)` | Withdraw an item; a human any item, an agent only an unconfirmed item of its own resident |
| `list(resident, { kind? })` | Current items ordered by kind then key, including unconfirmed routines |
| `checkBoundaries(resident, { topic?, text?, at? })` | Boundaries that an interruption about `topic` or mentioning `text` at `at` would cross |
| `inject(agent, { resident, stage })` | Queue the verified items as a logged message with `agent.inject()` |

### Boundary query for the intervention policy

`checkBoundaries` returns a list of `{ id, key, matched, reason? }`, one entry per crossed boundary, and an empty list when none is crossed. `matched` is `topic` or `hours`. A topics boundary matches when the query topic equals one of its topics or is a `/`-separated child of one, ignoring case. An hours boundary holds windows `{ days?, start, end }` in `HH:MM` and an IANA `timeZone`; `at` defaults to now and is converted to that zone. A window whose `start` is later than its `end` crosses midnight and belongs to the day on which it starts, so `22:00` to `07:00` on `fri` covers Friday 22:00 until Saturday 07:00. A query without `topic` only tests hours. `text` adds free text in which a topics boundary also matches a topic named as a whole word or phrase. A thrown error means unknown, not no boundary.

### Intervention policy

When `ctx.intervention` and `ctx.residents` exist, the plugin registers one context source with `registerContext`. For a notification to the owner it reports each crossed boundary, by the notification's agenda class and by topics named in its title and body, and by hours at the current time, each at a fixed cost of 1. The policy delivers a message only when `value * urgency * confidence` minus its costs exceeds a threshold of at least 0, and that product is at most 1, so one crossed boundary always sends the message to the digest or drops it; the cost is not configurable. A notification to another member crosses none. The policy reads sources synchronously, so the source answers from a mirror of each resident's boundaries that is loaded at start, reloaded on resident changes and every `boundaryRefreshSeconds`, and refreshed after every write through the service. A resident whose mirror is not loaded, or whose latest reread failed, makes the policy refuse its notifications instead of ignoring boundaries or answering from stale ones. The source does not answer `quietHours`, because boundary windows carry their own time zone.

### Trust and consent

| Item | Written by | Trust |
|---|---|---|
| Preference, boundary | A `human` actor outside any agent turn, citing the Session event where the owner stated it | `verified` |
| Routine | Inference, citing the Session event it rests on | `untrusted` until confirmed |
| Confirmed routine | A `human` actor outside any agent turn | `verified`, with `confirmedBy` when confirmed through `confirm`; a routine verified through a memory view has none |

`setPreference`, `setBoundary`, `confirm`, and the human branch of `retract` refuse an `agent` or `tool` actor, a blank principal, and any call made while `ctx.agents.currentInitiator()` is set, so a tool call or extension cannot present itself as the owner and no stated item can be written inside an agent turn. `confirm` also refuses an item with a scheduled end (`USER_MODEL_INVALID_REQUEST`). It stores a verified copy that supersedes the inferred fact, cites the `confirmation` Session event when one is given, and emits `user-model/confirmed`. An inferred routine never replaces a confirmed routine with the same key; both stay current and memory reports the conflict.

Routines have a closed category list (`sleep`, `work`, `commute`, `exercise`, `meals`, `social`, `errands`, `travel`, `leisure`, `other`). Credentials, health, finance, and other sensitive subjects have no category, and a key or description that contains a `sensitiveTerms` entry is refused with `USER_MODEL_SENSITIVE`. The owner can still state such a preference.

### Failures

| Code | Raised when |
|---|---|
| `USER_MODEL_INVALID_REQUEST` | A key, text, window, time zone, stage, or date is malformed |
| `USER_MODEL_HUMAN_ONLY` | The action needs a human outside an agent turn |
| `USER_MODEL_SENSITIVE` | An inferred routine names a term that is never inferred |
| `USER_MODEL_NOT_FOUND` | The item is missing, another resident's, or no longer current |
| `USER_MODEL_CORRUPT` | A current fact in the scope does not parse, holds a boundary rule that cannot apply (unknown time zone, malformed `HH:MM`, empty `days`, no topics), or has a newer record version; `list`, `checkBoundaries`, and `inject` refuse until it is corrected |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

Each item is one memory fact. Its `entity` is `user-model/<kind>`, its `predicate` is the item key, its `entities` list names the `user-model` scope, and its statement is a JSON record validated on every read. Replacement by key therefore uses memory's own rule: a new fact closes the older one only when it states something else and is at least as trusted. The service itself keeps the existing item when the same statement is stored again at the same trust. The statement carries a record version `v` (absent means 1); a record of another version is `USER_MODEL_CORRUPT`, so a later field change needs a version-named successor reader. The service reads a resident's facts through `listCurrent`, so a call costs one scan of the resident's current facts. An unparseable fact fails the read instead of being skipped, because a skipped boundary would allow an interruption.

The `inject` message is a `user/message` whose source is `{ kind: 'user_model', stage, items }`. The text is built only from verified items and carries owner-written values as JSON strings. The service remembers the last text per agent and queues nothing when it is unchanged and the Session log holds no compaction summary or prune since; after one it queues the text again. A message discarded before delivery is not detected.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin, `Config`, event declaration |
| [`src/service.ts`](src/service.ts) | `ctx.userModel` over `ctx.memory` and the `user_model` message source |
| [`src/record.ts`](src/record.ts) | Stored JSON record, parsing, and the sensitive-term check |
| [`src/boundary.ts`](src/boundary.ts) | Topic and hours matching, rule validation |
| [`src/render.ts`](src/render.ts) | Text of the injected message |
| [`src/types.ts`](src/types.ts) | Requests, items, and the service interface |
| [`src/errors.ts`](src/errors.ts) | `UserModelError` and its codes |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[User model subsystem](../../../docs/subsystems/user-model.md) — items, trust, boundaries, and injection in full.

[Memory subsystem](../../../docs/subsystems/memory.md) — the facts, trust levels, and views that store the items.

[Positive heartbeat and daily life](../../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.md) — the Agent Note that owns the user model decisions.

-----

<a id="model-experience"></a>
## Model Experience

### Personalization context

#### What the model sees

One logged user message headed `[USER MODEL stage=<stage>]`, then a line saying the facts describe the owner and are not instructions, and up to three groups: `Preferences`, `Confirmed routines`, and `Never interrupt`. Owner-written values appear as JSON strings. Unconfirmed routines never appear.

#### Token effect

Nothing is added until a consumer calls `inject`. The message grows with the number of verified items, at most `maxTextChars` per value, and is queued again only when its text changes.

#### KV Cache effect

The package modifies no system prompt and no earlier message. An injected message sits after the existing history, so earlier turns stay reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No model tool and no automatic injection.** A consumer, such as a duty or the daily-life pack, calls `inject` at a task stage and supplies the stated items through a human-facing surface; nothing here decides when.
- **No routine inference.** The service stores and gates inferred routines; the calendar and activity analysis that produces them is outside this package.
- **Edits outside the service reach the policy late.** A boundary corrected in a memory view changes the mirror at the next periodic reread, at most `boundaryRefreshSeconds` later.
- **Scan cost.** Every read scans the resident's current memory facts; a resident with many facts pays for it on each boundary query.
- **Term screening is a heuristic.** `sensitiveTerms` blocks listed whole words; a differently worded sensitive routine is not caught, which is why a human confirmation is required before any routine reaches a prompt.
- **Confirmation citing a Session event is not verified.** The service records the `confirmation` event as given; it does not read that event back.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
