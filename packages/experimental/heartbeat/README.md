---
description: "Heartbeat v2 for resident agents: a charter heartbeat section, light tick context, silent acknowledgement, deferral while busy, five agenda classes, and an idle budget."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-heartbeat

English | [中文](README.zh.md)

## Summary

A resident wakes on its own schedule, looks at a short agenda, and speaks only when something needs a person. The charter `heartbeat` section sets the interval, jitter, active hours, quiet hours, checklist, and idle budget share. Each tick carries a light context, not the resident's history. A tick that finds nothing ends silently, a tick is skipped while the resident is busy, and idle spend stops at a daily allowance. Choose it when residents should check on commitments, prepare for events, and keep their notes without a human prompt.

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

`runNow(residentId)` looks once outside the interval; duty admission still applies the daily limit and pause. A reply that starts with `NEEDS YOU:` is stored on the tick as `needsPerson` with its `summary` and posted to the Inbox as a question. `dreamerAutoEnabled` (default `true`) controls the unasked Dreamer; the organization profile turns it off.

### When to choose it

Choose this package to give residents a routine that costs little when nothing happens. Load it after `@moonweaveai/orsus-experimental-duty`, `@moonweaveai/orsus-experimental-resident`, and `@moonweaveai/orsus-storage-domain`. It reads memory when `@moonweaveai/orsus-experimental-memory` is mounted. A resident runs ticks only when its charter has a `heartbeat` section and a duty with a `heartbeat` trigger whose topic key template is `{topicHint}`.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-heartbeat'
  config:
    intervalMinutes: 30
    jitterMinutes: 5
    idleBudgetShare: 0.2
    dailyIdleCapUsd: 1
```

The first four fields fill in charter fields that a resident omits; the others apply to every resident. The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-heartbeat) lists every accepted field, and an unknown key fails at load.

| Field | Default | Meaning |
|---|---|---|
| `intervalMinutes` | `30` | Minutes between ticks when the charter section omits `intervalMinutes`. |
| `jitterMinutes` | `5` | Maximum random delay added to each interval; it must stay below the interval. |
| `timeZone` | `UTC` | IANA time zone of active hours, quiet hours, and the day boundary when the charter names none. |
| `idleBudgetShare` | `0.2` | Share of the charter's daily cost and token limits that idle ticks may spend. |
| `dailyIdleCapUsd` | none | Daily idle cap per resident in US dollars; the smaller of it and the charter share applies. |
| `maxAgendaItems` | `12` | Largest number of agenda items in one tick; later classes are cut first. |
| `contextTokenBudget` | `1500` | Estimated tokens of the memory bundle in a tick. |
| `memoryLimit` | `8` | Candidate facts and episodes that the memory compile considers. |
| `notesMaxChars` | `2000` | Longest working-notes excerpt in a tick. |
| `reflectAfter` | `21:00` | Local time after which the daily retrospective item is due. |
| `retentionDays` | `30` | Days that stored tick records are kept. |
| `episodeMaxChars` | `4000` | Longest retrospective stored as a memory episode. |
| `topicHint` | `heartbeat` | Topic hint of tick events; the heartbeat duty's topic key template reads it as `{topicHint}`. |

### The charter section

```yaml
heartbeat:
  intervalMinutes: 30
  jitterMinutes: 5
  timeZone: Asia/Shanghai
  activeHours: { start: '08:00', end: '22:00' }
  quietHours:
    - { start: '12:00', end: '13:00' }
  checklist:
    - Look for urgent mail
    - Check the commitments due today
  idleBudgetShare: 0.2
```

Every field is optional and an empty `heartbeat: {}` turns the routine on with the plugin defaults. Times are `HH:MM`; a window whose start is after its end crosses midnight. The section is a protected charter field: an amendment that changes it needs the owner's approval. A `checklist` holds at most 24 entries of at most 280 characters.

### Adding agenda items

```ts
import type { Context } from '@moonweaveai/cordis'
import '@moonweaveai/orsus-experimental-heartbeat'

declare const ctx: Context

ctx.effect(() => ctx.heartbeat.registerAgenda('check', {
  name: 'inbox',
  collect: async resident => [{ kind: 'mail', summary: '3 unread mails', ref: `inbox:${resident}` }],
}), 'inbox.agenda')
```

The five classes are `check` (commitments and inbox), `prepare` (events that start soon), `maintain` (housekeeping), `learn` (material to read), and `reflect` (the daily retrospective, which the plugin adds itself after `reflectAfter`). `ctx.heartbeat.registerBusyProbe` adds a reason to skip ticks, for example an active takeover. `ctx.heartbeat.ticks(resident)` lists stored ticks and `ctx.heartbeat.idleBudget(resident)` reports the day's allowance and spend.

<a id="understand-the-implementation"></a>
## Understand the implementation

The plugin owns a duty heartbeat source and wraps its hooks. For each beat of an eligible resident, in order:

1. **Windows.** Outside the active hours or inside a quiet window, the tick is deferred until the window changes.
2. **Duty.** A charter without a heartbeat duty records `misconfigured` and logs one warning per revision.
3. **Busy.** The tick is deferred while the resident has an open work thread for another topic, a queued duty for another topic, a heartbeat turn still running, or a registered probe that reports busy. The heartbeat thread itself never counts as busy.
4. **Idle budget.** The allowance is the smaller of the charter's `dailyCostLimitUsd` times the share and `dailyIdleCapUsd`, and `dailyTokenLimit` times the share. Spend is the usage that the duty ledger holds for heartbeat events since local midnight. When a spent amount reaches its allowance, or when no limit bounds the resident at all, the tick is deferred to the next local midnight.
5. **Agenda.** Providers of the five classes run in class order, and the list is cut to `maxAgendaItems`. An empty agenda records a silent tick without opening a thread or calling a model.
6. **Light context.** The tick payload holds the checklist, the agenda, the latest working notes, and memory context compiled from the checklist and agenda. The payload uses provider-rendered context when available. Questions and approvals the agent already put into the Inbox of the people it reports to are listed as open, so it does not ask again; an open question alone starts no tick. The payload holds no charter text and no history; the heartbeat thread has its own Session under one topic. That Session is marked as automation work, titled with the agent’s name, and credited to the person the agent reports to, so it appears in their work list.
7. **Admission.** Duty admits the tick without triage or memory recall, because the code already decided the agenda. Admission can still drop or defer it, and the tick record keeps that reason.
8. **Outcome.** When the turn ends, an answer of exactly `nothing-to-report` is a silent acknowledgement; any other answer is a report that stays in the heartbeat thread, and an aborted turn is `dropped`.

Ticks are stored in the `heartbeat_state` storage domain (version 1; tables `ticks` and `residents`). A tick that ran in a thread also appends an ignorable `heartbeat/tick` event to that Session, so clients can fold runs of silent ticks with `foldHeartbeatTicks`. The seven-day report in `tests/simulation/seven-day-report.txt` shows the counts that the rules produce on a fake clock.

<a id="further-exploration"></a>
## Further Exploration

- [Heartbeat subsystem](../../../docs/subsystems/heartbeat.md) describes the records, outcomes, and error codes.
- [Duty](../duty/README.md) owns admission and the heartbeat source this package configures.
- [Resident](../resident/README.md) owns the charter section.

<a id="model-experience"></a>
## Model Experience

### Heartbeat tick

#### What the model sees

One logged user message in the heartbeat thread, which begins with why the agent looks and when (`Scheduled look, <time>.` or the change that caused it), then the instruction to answer exactly `nothing-to-report` when nothing needs action, the checklist, the agenda grouped by class, the working notes, and memory facts. Agenda summaries, notes, and memory text are labeled as untrusted data. The duty trigger frame is added by duty as for any trigger.

#### Token effect

A tick with an empty agenda costs no tokens. Otherwise a tick adds the payload (checklist, at most `maxAgendaItems` lines, notes up to `notesMaxChars`, memory up to `contextTokenBudget` estimated tokens) and one short reply per tick. Idle spend is bounded by the daily allowance.

#### KV Cache effect

The payload changes at every tick, so only the system prompt and earlier turns of the heartbeat thread are reusable. The package modifies no system prompt and no earlier message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Code-only ticks are not in the Session.** A deferred tick, a misconfigured charter, and an empty agenda are stored in `heartbeat_state` only, because writing them to a thread would start the resident's environment. Only ticks that ran in a thread append `heartbeat/tick`.
- **The heartbeat thread takes a slot.** The thread counts toward the duty `maxConcurrentThreads` limit of the resident while it is open.
- **No takeover signal yet.** The repository has no takeover state to read, so the package offers `registerBusyProbe` and registers none.
- **No conversation view change.** `foldHeartbeatTicks` collapses silent runs, but no client component uses it yet.
- **Duty heartbeat keys.** The duty plugin keys `heartbeatMinutes` and `heartbeatJitterMinutes` do not configure this package; the Host passes values to a source, and this plugin builds its own from its own `Config`.
- **Idle spend is read from the duty ledger.** The ledger records usage after each turn, so a running turn can pass the allowance, and spend of a row removed by ledger retention is not counted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
