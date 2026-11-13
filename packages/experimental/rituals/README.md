---
description: "Ritual templates and scheduling: stand-up, weekly and monthly review, sprint, war room, and retrospective."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-rituals

English | [中文](README.zh.md)

## Summary

`ctx.rituals` stores ritual definitions, runs each one on its schedule, and delivers every phase of a run: residents receive a `routine` trigger through `ctx.duties`, humans receive an item in `ctx.humanInbox`. Seven kinds ship with templates: daily stand-up, weekly review, monthly objectives review, sprint planning, sprint review, war room (incident), and retrospective. Choose it when a circle's work needs a recurring, recorded meeting that residents attend without a person starting it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose it when residents of one circle need a stand-up, a review, or a retrospective at a fixed time, or when a human starts a war room that pulls residents in at once. Other packages call the service. This package registers no model tools.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-rituals'
  config:
    ownerPrincipal: owner
    defaultTimeZone: Asia/Shanghai
```

The plugin needs `storageDomain`, `humanInbox`, `duties`, `org`, and `residents`. A resident receives a ritual only when one of its duties has a `routine` trigger whose `config` is empty or `{ source: 'rituals' }`; otherwise admission drops the delivery with `no-route` and the owner gets an alert.

| Field | Default | Meaning |
|---|---|---|
| `ownerPrincipal` | required | Human principal who receives an alert when a phase could not reach a member. |
| `defaultTimeZone` | `UTC` | IANA zone of the template schedules. An invalid zone fails at load. |
| `standupLines` | 3 | Lines each stand-up participant writes. |
| `facilitatorDelayMinutes` | 30 | Minutes from the occurrence to the facilitator phase, from 0 to 1440. |
| `sprintWeeks` | 2 | Weeks between sprint planning, sprint review, and retrospective occurrences. |
| `standupTime` | `09:30` | Local `HH:mm` of the stand-up on Monday to Friday. |
| `weeklyReviewTime` | `16:00` | Local time of the Friday weekly review. |
| `monthlyObjectivesTime` | `10:00` | Local time of the review on the first day of each month. |
| `sprintPlanningTime` | `10:00` | Local time of sprint planning on the first Monday of a sprint. |
| `sprintReviewTime` | `15:00` | Local time of sprint review on the last Friday of a sprint. |
| `retroTime` | `16:00` | Local time of the retrospective on the last Friday of a sprint. |
| `catchUpMinutes` | 60 | On start, an occurrence this recent that has no run still runs. |
| `maxParticipants` | 24 | Most participants one ritual may have. |

### Using the service

`defineFromTemplate(kind, { circleId })` stores a ritual from the kind's template. Participants default to the current assignees of the circle's roles, and the facilitator to `ctx.org.coordinatorOf`. `define` stores a fully specified ritual. Both validate the schedule, the page template, and every member, and compute the first occurrence before writing. A schedule calculation failure leaves no definition stored.

The service is an in-process capability for trusted Host plugins. `define`, `defineFromTemplate`, `setEnabled`, `remove`, and `registerActionSink` accept no actor and check no caller identity. Callers own authorization before exposing these operations to users.

| Member | Purpose |
|---|---|
| `templates` / `template` | Read the default schedule, page, and phases of each kind. Sprint schedules anchor at the date of the call. |
| `define` / `defineFromTemplate` / `ritual` / `rituals` | Store and read ritual definitions. |
| `setEnabled` / `remove` / `nextOccurrence` | Pause scheduling, delete a ritual and its parked decisions and close its open runs, or read the next scheduled instant. |
| `start(id, reason)` | Open a run now. This is how a war room starts, and it works for any kind. |
| `run` / `runs` | Read one run or a ritual's runs, oldest first. |
| `parkDecision` / `logDecision` | Hold an `org` decision for the next review, or record a decision taken in a run. |
| `recordItem` / `closeRun` | Route a blocker or retrospective action item through the action sink, or close a run. |
| `registerPreRead` / `registerActionSink` | Let other packages add pre-read sections and turn items into tasks or charter proposals. |

Schedules are `weekly` (ISO weekdays), `every-weeks` (one weekday, counted from the week of `anchorDate`), `monthly` (day 1 to 28), or `manual`. `every-weeks` accepts `intervalWeeks` from 1 to 52 and never runs before its anchor date, including a future anchor. Times are `HH:mm` in an explicit IANA zone. A time inside a daylight-saving gap runs at the next valid instant, and an ambiguous time uses the earlier one.

Page templates may use `{{date}}`, `{{ritual}}`, `{{circle}}`, `{{lines}}`, `{{participants}}`, and `{{facilitator}}`. An unknown placeholder fails at `define`.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Phases

Each kind has two phases. The offset is from the occurrence.

| Kind | Participants | Facilitator |
|---|---|---|
| `standup` | at 0: write the configured number of lines | after the delay: collect blockers into tasks |
| `weekly-review` | after the delay: react to the pre-read | at 0: compile the pre-read and the decision log |
| `monthly-objectives` | after the delay: react to the pre-read | at 0: compile the pre-read |
| `sprint-planning` | at 0: write capacity and commitments | after the delay: write goal and backlog |
| `sprint-review` | at 0: report delivered and undelivered work | after the delay: summarize and list follow-ups |
| `incident` | at 0: join and write what is known | at 0: open the page, assign roles, post the first update |
| `retro` | at 0: write notes under the MAST headings | after the delay: record action items as tasks or charter proposals |

The weekly and monthly pre-read lists the ritual's parked decisions that `ctx.org` has not accepted or rejected, then one section per registered provider. A provider that throws appears as an `unavailable` line, and the failure is logged. Pre-read text is fenced as `untrusted-data`: newlines are flattened, backticks escaped, each title or data line is capped at 512 characters, and each section at 4096 characters including heading and list markers. Humans receive the pre-read as an inbox `brief`; stand-up and other human items are `reminder`, and war room items are `alert`.

### Storage

The `ritual` domain holds three tables: `rituals`, `runs`, and `parked`. A run is keyed by ritual id and scheduled instant, so a restart or repeated timer cannot run an occurrence twice. A run keeps its rendered page, the progress of each phase with per-member outcomes, its decision log, and its items. A run is `open` while a phase is pending, `delivered` after the last phase, and `closed` after `closeRun` or when its ritual is removed.

### Delivery and failure

Resident deliveries go through `ctx.duties.deliver` as a `TriggerEvent` of kind `routine`, trust `internal`, origin source `rituals`, aimed at one resident, with a dedupe key from the run, phase, and resident. An admission that activates or coalesces counts as delivered; `deferred` is recorded, the phase is marked delivered, and that delivery is never retried; `dropped` and a thrown error are recorded and alert `ownerPrincipal` through the inbox. One failing member never stops the others. An alert that cannot be posted is logged.

On start the engine runs occurrences missed within `catchUpMinutes` that fall on or after the ritual's creation, resumes open runs (a phase that is already due is delivered, a later one is timed), and arms every enabled ritual. Recovery reports a failed ritual or open run and continues with the others; the failed record stays stored for repair or the next restart. A failed re-arm is logged and leaves that ritual unscheduled until restart or re-enabling. A clock jump over several occurrences runs only the next pending occurrence; remaining missed occurrences wait for restart catch-up. Timers longer than the clock's maximum delay are re-armed in chunks. Writes run one at a time, and a phase delivery holds the queue while admission runs.

### Retrospective items

`recordItem` needs a registered action sink. A retrospective item needs a MAST category: `specification`, `inter-agent-misalignment`, or `verification`. Only a retrospective item may be a `charter-proposal`. The sink creates the task or proposal and returns a reference; the item is stored on the run only after the sink succeeds.

<a id="further-exploration"></a>
## Further Exploration

- [`duty`](../duty/README.md) admits the `routine` trigger and decides whether a resident acts on it.
- [`human-inbox`](../human-inbox/README.md) receives the human items and owner alerts.
- [`org`](../org/README.md) supplies circle members, coordinators, and the decisions parked for reviews.

<a id="model-experience"></a>
## Model Experience

### Ritual triggers

#### What the model sees

This package adds no tool declaration and no Session event. A resident that is admitted receives one `user/message` of source kind `duty-trigger` per phase. It names the ritual, the occurrence, the phase, the instruction, the rendered page and, for weekly and monthly reviews, the pre-read labelled as data rather than instructions.

#### Token effect

A stand-up with N residents adds N participant messages and one facilitator message per day, each a few hundred tokens. A review adds the pre-read to two messages.

#### KV Cache effect

Each message is appended to the resident thread of the ritual's `topicHint`, so earlier messages keep their cache prefix. The occurrence date makes the message text differ each day.

## Known Limitations and Deferred Work

- The package renders the page text and tells residents to write into it. It does not create or read a Space page, so the stand-up lines and decision log live wherever the resident writes them.
- Nothing registers an action sink or a pre-read provider yet. Items cannot be recorded, and the weekly pre-read holds only parked decisions, until key results, signals, and a task source provide them.
- A war room delivers once at start. Periodic status updates are not scheduled.
- There is no holiday calendar. A stand-up runs on every weekday of its schedule.
- A stop between delivery and the phase write can produce a duplicate human inbox post after restart. Resident deliveries use `dedupeKey`, so duty admission drops the second within its cooldown window.
- `start` fails when two starts of one ritual share the same millisecond.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
