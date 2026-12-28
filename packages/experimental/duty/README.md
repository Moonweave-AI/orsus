---
description: "Duty admission pipeline, trigger source registry, quiet hours gating, and admission ledger for resident agents: filter, triage, coalesce, and activate durable duties."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-duty

English | [中文](README.zh.md)

## Summary

Resident agents can respond to events from registered sources. Duty admission routes each event to the first matching duty, applies cooldowns, quiet hours, and activation caps, and opens or reuses the work thread. The ledger records the decisions that the service returns.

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

Choose this package to control when resident agents respond to incoming events. Quiet hours defer delivery. The service drops duplicate events within the duty cooldown, and queues admitted triggers on an already running thread.

Duty verifies the exact triage reply and the completed turn in Session storage before accepting a model decision. Triage accepts only its unchanged candidate and the loop’s canonical marker for clearing a retained runtime-context snapshot. Host admission vetoes still apply. Before opening a work thread, it rejects decisions based on a superseded charter, checks the current rules, and reserves an activation. Concurrent deliveries share daily caps and cooldowns. A pending or open work topic occupies one slot regardless of how many triggers target it. An activation or coalesced delivery counts when the Agent accepts the trigger. An earlier delivery failure releases the reservation, and an already opened thread can remain open.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-duty'
  config:
    triageModel: 'anthropic/claude-3-5-haiku-20241022'
    globalDailyActivationCap: 400
    maxConcurrentThreads: 2
    ledgerRetentionDays: 90
```

| Field | Default | Meaning |
|---|---|---|
| `triageModel` | *required* | Model route resolved at load. A bare model uses the default provider at startup. |
| `triageBatchSize` | `5` | Maximum candidates in one resident's triage turn. |
| `triagePendingLimit` | `100` | Maximum queued and active candidates across all residents. |
| `heartbeatMinutes` | `30` | Heartbeat interval; the Host passes it to `createDutyHeartbeatSource`. The [heartbeat](../heartbeat/README.md) plugin has its own `Config`. |
| `heartbeatJitterMinutes` | `5` | Heartbeat jitter; the Host passes it to `createDutyHeartbeatSource`. |
| `directMessagesPerDay` | `200` | Maximum [direct messages](#direct-message-route) one resident takes per UTC day. |
| `automationRunsPerDay` | `1440` | Maximum runs one resident takes per UTC day from automations that name it and match none of its charter duties. |
| `globalDailyActivationCap` | `2000` | Configured admission cap across residents, duties, and direct messages per UTC day. Concurrent admissions can check the same process-local count before either records an activation. |
| `digestOnlyDays` | `14` | Days after creation during which a resident sends no immediate item except an approval. Pass it through `interruptionConfigForDuty`; no admission stage reads it. |
| `maxConcurrentThreads` | `2` | Maximum work threads one resident works on at the same time before triggers for another thread are dropped. An open thread whose Agent is idle takes no place. |
| `ledgerRetentionDays` | `90` | Number of days admission ledger entries are retained before pruning. |
| `memoryRecallLimit` | `10` | Maximum facts recalled when an idle thread receives a trigger. |
| `memoryRecallBudgetMs` | `15000` | Time recall may delay a turn. After it the recall is aborted and the turn starts without recalled memory. |

### Using the service

`ctx.duties` is the `DutyService` instance provided on the Cordis context:

| Method | Purpose |
|---|---|
| `registerSource(source)` | Registers an external or timer-based `TriggerSource`, returning a disposer to stop it. |
| `deliver(event, options?)` | Runs admission. Omit options for Duty-owned quiet-hours timers; `{ deferredRedelivery: 'caller' }` returns the deferral without a timer, leaving retry and recovery to the caller. An aborted `signal`, here or on a direct message, queues nothing and drops the event with `lifecycle`. |
| `deliverDirectMessage(message)` | Admits and queues a person's message through the [direct-message route](#direct-message-route). |
| `pause(target, reason, actor)` | Stores a pause for `'all'`, a resident, or a circle on behalf of `actor`. A pause that covers a resident also makes `ctx.residents.openThread` and daily triage reject that resident with `ResidentAdmissionDenied` until it is resumed; open turns continue. From the start of Duty loading until the stored pauses are read, those calls reject every resident. Before the Duty plugin starts loading, no pause check is registered. |
| `resume(target, actor)` | Deletes the stored pause for the target. |
| `isPaused(resident)` | Returns whether `'all'` or the resident is paused. |
| `ledger(resident, range?)` | Returns the resident's duty ledger records, newest first, bounded by `since`, `until`, or `limit`. `directMessages: true` also returns direct-message records. |
| `usageSince(resident, since)` | Returns the recorded turn usage of the resident's work threads whose latest sample is at or after `since`. `costUsd` is absent when the provider reported no fee. |
| `setTriageHandler(handler)` | Overrides the production triage handler for a Host integration. Omit the handler to restore the configured worker. |
| `registerLifecycleAdmission(check)` | Registers a check that can refuse every delivery before routing (`denyAll`) and refuse one selected resident before the rule filter (`deny`). A refusal returns `dropped` with reason `lifecycle` and records it in the ledger. The first denial wins and an empty reason is still a denial. Returns a function that removes the check; it throws `DutyError` with `DUTY_CLOSED` after the service disposes. This is not a per-delivery hook. |
| `beforeDelivery(hook)` | Registers a hook that runs after admission checks pass and before the trigger is delivered. Returns a disposer. Hooks for one resident and duty finish one delivery before the next hook starts. After the hooks return, pause, token budget, concurrency, quiet hours, dedupe, cooldown, activation caps, and the presence of the resident and duty are checked again. A charter revision change by itself does not drop the trigger. A hook may set `trigger.experiment`; the queued message source keeps that identity. A rejection drops the event with `admission-hook` and does not open a thread. A failed recheck drops or defers the event and does not open a thread. The same checks run once more after the thread is open and memory is recalled, immediately before the trigger is queued; a trigger that fails that last check is dropped or deferred and is not queued. |

The duty plugin owns a Host `ScheduleDispatchService` child when no `scheduleDispatch` service is available, registers all non-archived residents' schedule triggers, and refreshes them on `residents.onChange`. A schedule config declares exactly one of `cron` or positive integer `everyMinutes`, plus nonnegative integer `jitterMinutes` (default 0). Cron accepts `timeZone` (default UTC). Invalid schedules reject plugin startup; an invalid amendment disarms dispatch and reports an error until corrected. Unloading duty unsubscribes, stops dispatch, and drains accepted delivery before closing admission storage.

`registerDutySchedules(duties, host, { owner, entries, onError, flush })` is the underlying adapter. `host` wraps the Host service's `register` and supplies the `ScheduleId` and `ScheduleDispatchOwnerId` constructors as `ruleId` and `owner`. Each occurrence becomes an `internal` `schedule` event with a stable `dedupeKey` per duty trigger and nominal occurrence; its rule reference routes it only to the declaring duty. Restart delivers only the latest eligible missed occurrence per trigger. A thrown delivery awaits `onError`, then raises `DutyScheduleDeliveryError`; a failed sink is retained with the admission failure. The Host persists failure metadata, reports the error, and keeps the occurrence pending until refresh or restart. A crash between admission and timing acknowledgement can repeat an occurrence. Quiet-hours deferral returns a durable `retryAt` to Host without creating a Duty timer; Host retains the same nominal occurrence across restarts. Only activated, coalesced, and terminal dropped outcomes settle it. The adapter retains each admitted decision until `flush(sessionId, eventId, signal)` succeeds, so a failed flush retries persistence without reapplying dedupe, cooldown, or daily caps. The plugin calls `sessions.flush(session)` immediately after admission; false or rejection leaves the occurrence pending. Dispatch waits for admission, flush, and error reporting are abortable when the registration unloads. Host pins the nominal occurrence durably before delivery, so restart redelivers it even if newer occurrences are due. A crash before cursor persistence can repeat the trigger. Settlement does not wait for the agent loop to log the queued message.

<a id="direct-message-route"></a>
### Direct-message route

`deliverDirectMessage` is how a person's message reaches a resident that they address directly. It needs no stored duty. The request is a `DirectMessage`, not a `TriggerEvent`: trigger sources and webhooks cannot express it, `deliver` never selects it, and its `sender` type admits only a person. The caller authenticates that person and supplies the exact user message to queue on topic `chat:<conversationId>`.

| Check | Direct-message route |
|---|---|
| Shutdown, resident state, workforce admission (`registerLifecycleAdmission`), resident pause, deployment pause, thread freeze, thread binding | Same as duties. |
| Open work-thread limit and the daily token check | Same as duties. |
| Autonomy | No trigger limits are installed. The turn is unverified input, so the autonomy service applies its untrusted-input and persistent caps. |
| Repeats | One message id reaches one resident once per process. |
| Rate | `directMessagesPerDay` per resident, and each message counts toward `globalDailyActivationCap`. |
| Duty cooldown, duty daily cap, triage, `beforeDelivery` hooks | Not applied. They belong to a duty, and a person addressed the resident. No experiment version is assigned. |
| Quiet hours | The decision is `deferred` with the end time. Nothing is queued and no timer retries it; the caller tells the sender to send again. |

The repeat window and the `directMessagesPerDay` count are held per process: a restart clears both, so one message id can be accepted again and the day's count starts at zero.

The checks run before the thread opens and again after memory recall, immediately before the message is queued. Each decision is written to the ledger with `route: 'direct-message'` and no duty id. `ledger` leaves these records out unless the range sets `directMessages`, so duty reports and trials count duties only. The version 3 store opens version 1 and version 2 stores and keeps their rows. Before queueing, the route rewrites the `trust` of a `chat` source from owner standing it checks itself, so the caller's stamp is not relied on.

<a id="automation-route"></a>
### Automation route

An `automation` event that names exactly one resident and states its ceilings (`limits`) needs no charter duty: a person authorized the rule. When no charter duty of that resident accepts the event, admission uses the built-in duty `builtin:automation`. All runs of one rule share the work thread `automation:<rule id>`. The rule's autonomy ceiling, quiet hours, pause, budget, `beforeDelivery` hooks, the thread limit, `automationRunsPerDay` and `globalDailyActivationCap` still apply. Triage is skipped, because the rule already chose the resident and wrote the instruction.

<a id="interruption-score-and-briefs"></a>
### Interruption score and briefs

Duty also exports the check that decides whether an item from a resident reaches a human at once. `new InterruptionGate({ clock, domain, config, settings, residentCreatedAt, post })` wraps posting. `domain` is the opened `interruptionDomainSpec` domain (`duty_interruption`). `interruptionConfigForDuty(dutyConfig)` supplies `config`, so the plugin's `digestOnlyDays` is the value the check reads. `createdAtFromResidents` reads each resident's `createdAt`.

- **Score.** `submit(item, signal)` computes `value * urgency * confidence - cost` for each recipient. The resident declares `value`, `urgency`, and `confidence` in `[0, 1]`. A non-exempt item from a known resident without those fields, or with a field outside `[0, 1]`, throws `InterruptionError` with `INTERRUPTION_SIGNAL_INVALID`, including during the digest-only window. The cost is `offHoursCost` outside the human's working hours plus `sentCost` per item already sent to that human on the local day. Scores at or above the human's threshold are posted at once; the rest are buffered for the human's brief.
- **Exemptions.** Only an item from a human, or an `approval`, is sent at once and without a signal. Every other resident item, including one labeled `brief`, requires a signal. A resident younger than `digestOnlyDays` does not send those items immediately, so a new identity's own items wait for the digest during its first two weeks by default. An unknown resident fails with `INTERRUPTION_RESIDENT_UNKNOWN` before the signal is checked.
- **Per-human settings.** `settings.overrides(human)` may override `timeZone`, `digestTime`, `workHoursStart`, `workHoursEnd`, `offHoursCost`, and `sentCost`. With no settings source, every human uses the defaults. Invalid overrides throw `INTERRUPTION_CONFIG_INVALID`.
- **Learning.** `recordFeedback({ item, human, verdict })` stores `useful`, `not-useful`, or `too-frequent`. `recordRating` stores a message-feedback `positive` or `negative` rating as `useful` or `not-useful` for an inbox item; the message id is not an inbox item id, and `too-frequent` has no message-feedback rating. Once `feedbackIntervalDays` have passed since a human's last step, the next `submit`, `learn(human)`, or brief `runNow` moves that human's threshold by at most `thresholdStep`, scaled by the balance of verdicts, within `thresholdMin` and `thresholdMax`, and deletes the used verdicts. Overlapping steps for one human apply once.
- **Brief.** `createBriefRoutine({ clock, gate, config, post, humans, author, onError })` is the built-in brief duty. The Host starts one schedule per human. At `digestTime` it applies a due learning step and posts one `brief` through its own `post`, not through `evaluate`, listing up to `briefMaxEntries` held items by score. It posts before clearing that human's listed entries, so a crash repeats a brief and never loses an entry. A day with nothing held posts nothing and still records the day. A brief time that passed without a brief fires once on `start`. A later `start` cancels the previous timers before arming the new schedule.

| Field | Default | Meaning |
|---|---|---|
| `baseThreshold` | `0.25` | Threshold a human starts with. |
| `thresholdMin`, `thresholdMax` | `0.05`, `0.8` | Bounds of the learned threshold. |
| `thresholdStep` | `0.05` | Largest threshold change per learning step. |
| `feedbackIntervalDays` | `7` | Days between learning steps per human. |
| `timeZone` | `UTC` | Default IANA zone. |
| `digestTime` | `09:00` | Default local brief time. |
| `workHoursStart`, `workHoursEnd` | `9`, `18` | Default working hours. |
| `offHoursCost`, `sentCost` | `0.3`, `0.04` | Default costs. |
| `briefMaxEntries`, `briefExcerptChars` | `30`, `160` | Brief size limits. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**CloudEvents.** `createCloudEventParser({ maxDataBytes })` normalizes webhook deliveries, channel messages, connector pushes, feed items, and page changes into one CloudEvents 1.0 envelope and the `untrusted` `TriggerEvent` that carries it. Its `webhook`, `channel`, `connector`, `feed`, and `page` methods are the entry points that source adapters call; `parse(raw, binding)` validates a received envelope. The envelope has `source` (`orsus:<kind>/<instance>`), `type`, `subject`, `time` (UTC RFC 3339), `data`, a `trust` label, and two extensions: `dedupkey`, the JSON of `[type, source, id]`, and `clusterkey`, a hash of the canonical `subject` (URL fragments, tracking parameters, and parameter order are removed) that groups events about one thing across sources. The trigger event's `dedupeKey` is the `dedupkey`, and its payload is the serialized envelope. The `trust` label comes from the source kind and a claim in a received envelope can only lower it; claimed `dedupkey` and `clusterkey` are recomputed. A malformed envelope, an extension name that is not lowercase alphanumeric, `data_base64`, a non-JSON `data`, a source other than the bound instance, or `data` over `maxDataBytes` throws `CloudEventError` with a stable `code`; its message names attributes and never producer values.

**Feed and page sources.** `createDutyFeedSource` polls per-resident feed subscriptions through an injected `FeedReader` (`createDutySubscriptionReader` in `@moonweaveai/orsus-feed-collector` is the implementation), embeds new items with an injected `embed` function, and admits one `untrusted` event per cluster of items about one event, citing every source that joined before `settleSeconds`. Later items join the open cluster without a new event, and a cluster closes after `windowSeconds`. `createDutyPageWatchSource` fetches pages without feeds through an injected `fetchPage` that must run in the resident's life environment, and admits an event for each change in the normalized text. Settings go through `resolveFeedSourceConfig` and `resolvePageWatchConfig`, which fill the defaults and throw `TypeError` for bad values. See the [trigger source adapters](../../../docs/subsystems/duty.md).

### Admission Pipeline Stages

1. **Normalize:** Events with missing or invalid fields drop with `invalid-event`.
2. **Route:** Events match explicit targets, or all non-archived residents, by duty trigger kind. Only the first candidate is evaluated. `targetDutyId` requires exactly one explicit resident in `targets` and restricts admission to that duty. A missing or nonmatching duty returns `no-route`; there is no fallback to another duty.
3. **Rule Filter:** Applies deduplication, cooldown, quiet hours (deferred to the window end), and duty and global daily activation caps.
4. **Triage.** The resident's restricted daily Session receives a batch of candidates and returns a decision for each exact event and duty. An invalid response gets one retry. A `heartbeat` event skips this stage (stage `skip`), because its producer already decided the agenda. An unavailable response, exhausted retry, or full queue drops the candidate with `triage-noop`. The ledger links to the recorded assistant event when one is available.
5. **Admission check.** Applies pauses, the charter `dailyTokenLimit`, and the open work-thread limit. See [Usage recording](#usage-recording).
6. **Execution.** Opens or resumes the resident work thread through `ctx.residents.openThread`, recalls memory when the thread is idle and memory is available (never for a `heartbeat` event, whose payload carries its own context), and queues a framed trigger through `agent.followup`. Registered `beforeDelivery` hooks run after the admission check and before `openThread`. Hooks for the same resident and duty finish one delivery before the next hook starts. After they return, one delivery check reads the post-hook charter and withholds the trigger when the resident or duty is gone or a pause, budget, concurrency, quiet-hours, dedupe, cooldown, or cap rule fails. A charter revision change by hooks does not withhold it. A hook may set `trigger.experiment`; the queued `duty-trigger` source keeps that identity, and `resident:identity` renders it for that message. A hook rejection drops the event with `admission-hook`, writes that drop, and does not open a thread. A failed check writes its own drop or deferral and does not open a thread. The same check runs once more after `openThread` and memory recall, immediately before the recalled memory or the trigger is queued. That last check also rechecks the charter revision and thread freeze and installs the trigger limits; a trigger that fails it writes its own drop or deferral and nothing is queued.

<a id="usage-recording"></a>

**Usage recording.** The plugin records the usage that `assistant/message` and `assistant/attempt` events report in a work thread and its descendant Sessions. Each turn is stored on the ledger row that already holds it, otherwise on the newest activated or coalesced row of that thread. Tokens are input, output, cache-read, and cache-write tokens, counted on the UTC day of the latest sample. `cost` sums only fees that providers report. The daily token limit is checked at admission, so a running turn can pass it. A failed usage write is logged, and the limit and the spending rate miss that turn.

<a id="trigger-framing"></a>

The model receives admitted duty triggers as one logged text block; the direct-message route queues the caller's message unchanged. It starts with `[DUTY TRIGGER]` and `This message is a trigger delivered to your duty <dutyId> from <origin.source>`, followed by `trust: <trust>`, `dedupe_key_json`, and `payload_json`. Admission assigns `<trust>` by event kind and verified identity (`untrusted` for webhook, feed, channel, connector, and page content; at most `internal` for heartbeat, schedule, space-event, and automation; `verified` only for `chat` or `owner` items whose branded `principal` admission verifies as an active owner, and at most `internal` for a `chat` item with a verified non-archived peer `authorResident` and no human `principal`), so a producer's claim can only lower it. Image and file blocks are represented by their JSON data in the payload. Native attachment delivery requires a separate message.

<a id="further-exploration"></a>
## Further Exploration

- Pair with `@moonweaveai/orsus-experimental-resident` to define charters, accountabilities, and quiet hours.
- Pair with `@moonweaveai/orsus-experimental-memory` to enable automatic context recall on duty thread activation.

<a id="model-experience"></a>
## Model Experience

Indirectly, through framed trigger messages, direct messages framed by the caller, and relevant facts recalled for idle resident threads.

#### KV Cache effect

When recall returns facts, the package adds a separate logged message headed `[resident:memory]`. The trigger frame and recalled facts contribute to request tokens and can affect cache reuse. The message has source `memory-recall` with trust `internal`, or `untrusted` when any recalled fact is untrusted, and never counts as owner input. When recall exceeds `memoryRecallBudgetMs`, that message instead says `Memory did not answer within <n> s. This turn starts without recalled memory.`, and the decision carries `withoutMemory`.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limitations apply to the Duty admission plugin.

- **Scheduled trigger loss.** After Session flush succeeds, settlement can advance before the agent loop appends the queued trigger from its in-memory inbox. A crash in this window can lose the trigger; this accepted at-most-once limitation is the same as for Session reminders. Flush acknowledges current Session state, not durable trigger delivery.
- **Usage coverage.** Triage Sessions and threads that no delivery reached have no recorded usage, and usage on a row removed by retention is lost. A trigger whose `limits.budgetCap` is zero is dropped. A positive cap, `limits.autonomyCap`, and `limits.permission` when present (the duty's own level then does not lower the work) are installed through `ctx.autonomy` before follow-up, which counts the tokens the resident's assistant messages report and allows no action once the cap is spent; without that service the trigger is dropped as `autonomy-cap`. A later trigger on the same thread keeps the strictest ceiling, and a trigger that arrives during a live turn keeps its ceilings for the follow-up turn it queues.
- **Optional integrations.** Triage requires a registered handler. `InterruptionGate` and the brief routine are exported libraries: the Host constructs them, passes `digestOnlyDays` through `interruptionConfigForDuty`, and binds `post` to the human inbox. No message-producing tool supplies `value`, `urgency`, and `confidence` yet. A message-feedback rating changes a threshold only when the Host calls `recordRating` with the inbox item id. The heartbeat settings reach a source only when the Host constructs one. Schedule triggers start with the duty plugin; the other [trigger source adapters](../../../docs/subsystems/duty.md) require Host registration. `space/changed` names no actor, so a resident's own writes can re-trigger a duty that subscribes to the reason they cause, and cooldown and daily caps are the only limit. Hosts can opt into `run-work-set-created` for a run’s first work-set revision, `space-deleted` for Space deletion, and `view-deleted` for saved-view deletion. Heartbeat agenda text is untrusted.
- **Feed and page state.** Open clusters, seen items and page baselines are in memory. A restart forgets them: items older than `windowSeconds` are not admitted again, a change made to a page while the Host was stopped is not reported, and no environment fetch service exists yet, so the Host must supply `fetchPage`. Default entity extraction reads only Latin-script capitalized words; supply `entities` for other scripts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
