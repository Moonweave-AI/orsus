---
description: "Intervention policy for resident agents: the notify tool, a deliver, digest or drop decision from value, urgency, confidence and interruption cost, a daily budget per human, and thresholds that learn from feedback."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-intervention

English | [中文](README.zh.md)

## Summary

A resident that speaks only when it matters needs a rule for what matters. The `notify` tool takes a message with its value, urgency and confidence. The policy subtracts the cost of interrupting the human now. A message with a positive margin and room in the human's daily budget reaches the inbox, and an urgent one may also reach chat channels. Anything else waits for a digest or is dropped. Ratings move the threshold of that resident and agenda class by a bounded step. Choose it when residents send proactive messages and the human should not be flooded.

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

Choose this package to give residents one tool for messages nobody asked for, instead of posting each finding to the inbox. Load it after `@moonweaveai/cantilune-experimental-resident`, `@moonweaveai/cantilune-experimental-human-inbox` and `@moonweaveai/cantilune-storage-domain`. Mount `@moonweaveai/cantilune-experimental-channels` before it when `channelThreads` is not empty, and `@moonweaveai/cantilune-experimental-autonomy` to classify the tool's calls. It reads the owner of a resident from the first human in the charter's `escalation` list.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-intervention'
  config:
    dailyInterruptions: 6
    digestTimes: ['08:00', '18:00']
    timeZone: 'Europe/Berlin'
```

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-intervention) lists every accepted field, and an unknown key fails at load. The relations between fields are checked at load too: a canonical IANA `timeZone`, at least one distinct `digestTimes` entry, ordered thresholds, ordered channel urgencies, and a mounted channels service when `channelThreads` is set.

| Field | Default | Meaning |
|---|---|---|
| `dailyInterruptions` | `6` | Most immediate messages one human receives per local day. |
| `digestTimes` | `['08:00', '18:00']` | Local times at which held messages are posted as one brief per resident. |
| `timeZone` | `UTC` | IANA zone of quiet hours, digest times and the day boundary. |
| `quietHours` | `22:00` to `07:00` | Windows in which an immediate message costs `quietCost`. |
| `baseThreshold`, `thresholdMin`, `thresholdMax`, `thresholdStep` | `0`, `0`, `0.5`, `0.05` | Starting threshold, its bounds, and the largest change from one rating. |
| `quietCost`, `focusCost`, `sentCost`, `rejectCost` | `0.4`, `0.3`, `0.04`, `0.3` | Cost weights; `sentCost` applies per message already delivered today. |
| `acceptancePrior`, `acceptancePriorWeight` | `0.5`, `4` | Acceptance belief before any rating, counted as this many ratings. |
| `digestMinSignal` | `0.05` | Smallest `value * urgency * confidence` worth a digest entry. |
| `channelThreads`, `channelMinUrgency`, `quietOverrideUrgency` | none, `0.8`, `0.95` | Channel threads for urgent messages and the urgency that reaches them, in quiet hours the second figure. |
| `digestMaxEntries`, `retentionDays` | `30`, `30` | Entries per brief and days that stored notifications are kept. |
| `titleMaxChars`, `bodyMaxChars`, `evidenceMaxItems`, `evidenceMaxChars` | `120`, `2000`, `8`, `300` | Limits of a notification. |

### Context sources

Hosts and other plugins add facts about a human with `ctx.intervention.registerContext`: quiet hours, calendar focus blocks, presence, and boundaries from the user model. The policy asks the source registered last first. See the [subsystem page](../../../docs/subsystems/intervention.md#context-sources).

### Recording feedback

`ctx.intervention.feedback(notificationId, verdict)` records a rating and returns the changed threshold. Surfaces call it when a human accepts, dismisses, snoozes or marks a message not useful.

<a id="understand-the-implementation"></a>
## Understand the implementation

`notify` runs these steps one call at a time, so the daily budget cannot be spent twice:

1. **Validation.** Title, body, the three signals, evidence and deadline are checked against the configured limits.
2. **Situation.** The policy reads the local time, quiet windows, focus block, presence, boundaries, and the interruptions already delivered to the human today.
3. **Score.** `value * urgency * confidence` minus the cost terms is compared with the threshold of the resident and agenda class.
4. **Outcome.** A positive margin with budget left is posted to the inbox, then sent to channel threads when the routing rule allows it. Otherwise the message is stored for the next digest or dropped, with the reason recorded.
5. **Digest.** A timer per digest time posts one `brief` item for each human and resident, then arms the next time.

The pure decision functions are also exported as the `policy` and `config` subpaths, so an evaluation (the bench proactive suites) can run the policy on labelled situations without mounting the plugin.

The `intervention_feedback` storage domain (version 1) holds the `thresholds` and `notifications` tables. The agenda class of a notification comes from `registerClassResolver`, and is `other` without one.

<a id="further-exploration"></a>
## Further Exploration

- [Intervention subsystem](../../../docs/subsystems/intervention.md) describes the decision, cost terms, routing, digest, records and error codes.
- [Heartbeat](../heartbeat/README.md) defines the agenda classes the thresholds learn per class.
- [Human inbox](../human-inbox/README.md) receives immediate messages and briefs.
- [Channels](../channels/README.md) sends urgent messages to chat threads.

<a id="model-experience"></a>
## Model Experience

### notify

#### What the model sees

One tool, `notify`, with `title`, `body`, `value`, `urgency`, `confidence`, optional `evidence` and `deadline`, and `audience` (`owner` or a member's principal id). The description says that the policy may hold or drop a message and that the numbers should be honest. The result is one JSON line with the outcome (`delivered`, `digest` or `dropped`), the reason, the score, the threshold, the routes, and for a held message the digest time. Nothing is added to the system prompt.

#### Token effect

The tool definition adds a fixed amount to every request of a resident that has it. A call adds its arguments and a result of about 60 tokens.

#### KV Cache effect

The tool list is part of the request prefix. Mounting the plugin changes that prefix once; later requests keep it stable. No earlier message is modified.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Boundaries come only from the user model.** The package registers no boundary source itself. With `@moonweaveai/cantilune-experimental-user-model` loaded, stated boundaries reach the policy through `registerContext` at cost 1, which always holds a message for the digest; without it the policy sees no boundaries.
- **No focus or presence source ships.** Calendar focus blocks come from the mail and calendar connectors (S5-6) and presence from the client; until they register sources the policy sees no focus block and presence `unknown`, which counts as away for channel routing.
- **No surface sends ratings yet.** `feedback` is a service method; no inbox action or client component calls it, so thresholds stay at `baseThreshold` until one does.
- **The heartbeat does not name its agenda class.** Notifications use class `other` unless a host registers a class resolver, so per-class learning starts only then.
- **One time zone for all humans.** Quiet hours, digest times and the day boundary use `timeZone`; a context source can replace quiet hours per human but not the zone.
- **Digest entries are not individually rated.** A rating applies to a notification id; the brief item lists entries as text.
- **Channel delivery is best effort.** A channel that refuses or fails is logged, the inbox delivery stands, and the route is not recorded.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
