---
description: "Duty admission pipeline, trigger source registry, quiet hours gating, and admission ledger for resident agents: filter, triage, coalesce, and activate durable duties."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-duty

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

Duty verifies the exact triage reply and the completed turn in Session storage before accepting a model decision. Before opening a work thread, it rejects decisions based on a superseded charter, checks the current rules, and reserves an activation. Concurrent deliveries share daily caps and cooldowns. A pending or open work topic occupies one slot regardless of how many triggers target it. An activation or coalesced delivery counts when the Agent accepts the trigger. An earlier delivery failure releases the reservation, and an already opened thread can remain open.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-duty'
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
| `heartbeatMinutes` | `30` | Heartbeat interval; the Host passes it to `createDutyHeartbeatSource`. |
| `heartbeatJitterMinutes` | `5` | Heartbeat jitter; the Host passes it to `createDutyHeartbeatSource`. |
| `globalDailyActivationCap` | `400` | Configured admission cap across residents per UTC day. Concurrent admissions can check the same process-local count before either records an activation. |
| `digestOnlyDays` | `14` | Reserved duration in days for digest-only delivery. |
| `maxConcurrentThreads` | `2` | Maximum simultaneous open work threads per resident before triggers are dropped. |
| `ledgerRetentionDays` | `90` | Number of days admission ledger entries are retained before pruning. |
| `memoryRecallLimit` | `10` | Maximum facts recalled when an idle thread receives a trigger. |

### Using the service

`ctx.duties` is the `DutyService` instance provided on the Cordis context:

| Method | Purpose |
|---|---|
| `registerSource(source)` | Registers an external or timer-based `TriggerSource`, returning a disposer to stop it. |
| `deliver(event)` | Ingests a `TriggerEvent` into the 6-stage admission pipeline and returns the `AdmissionDecision`. |
| `pause(target, reason, actor)` | Stores a pause for `'all'`, a resident, or a circle on behalf of `actor`. |
| `resume(target, actor)` | Deletes the stored pause for the target. |
| `isPaused(resident)` | Returns whether `'all'` or the resident is paused. |
| `ledger(resident, range?)` | Returns the resident's ledger records, newest first, bounded by `since`, `until`, or `limit`. |
| `setTriageHandler(handler)` | Overrides the production triage handler for a Host integration. Omit the handler to restore the configured worker. |

<a id="understand-the-implementation"></a>
## Understand the implementation

### Admission Pipeline Stages

1. **Normalize:** Events with missing or invalid fields drop with `invalid-event`.
2. **Route:** Events match explicit targets, or all non-archived residents, by duty trigger kind. Only the first candidate is evaluated.
3. **Rule Filter:** Applies deduplication, cooldown, quiet hours (deferred to the window end), and duty and global daily activation caps.
4. **Triage.** The resident's restricted daily Session receives a batch of candidates and returns a decision for each exact event and duty. An invalid response gets one retry. An unavailable response, exhausted retry, or full queue drops the candidate with `triage-noop`. The ledger links to the recorded assistant event when one is available.
5. **Admission check.** Applies pauses and the open work-thread limit. See [Known Limitations and Deferred Work](#known-limitations-and-deferred-work) for token accounting.
6. **Execution.** Opens or resumes the resident work thread through `ctx.residents.openThread`, recalls memory when the thread is idle and memory is available, and queues a framed trigger through `agent.followup`.

<a id="trigger-framing"></a>

The model receives admitted triggers as one logged text block. It starts with `[DUTY TRIGGER]` and `This message is a trigger delivered to your duty <dutyId> from <origin.source>`, followed by `trust: <trust>`, `dedupe_key_json`, and `payload_json`. Image and file blocks are represented by their JSON data in the payload. Native attachment delivery requires a separate message.

<a id="further-exploration"></a>
## Further Exploration

- Pair with `@moonweaveai/dsh-experimental-resident` to define charters, accountabilities, and quiet hours.
- Pair with `@moonweaveai/dsh-experimental-memory` to enable automatic context recall on duty thread activation.

<a id="model-experience"></a>
## Model Experience

Indirectly, through framed trigger messages and relevant facts recalled for idle resident threads.

#### KV Cache effect

When recall returns facts, the package adds a separate logged message headed `[resident:memory]`. The trigger frame and recalled facts contribute to request tokens and can affect cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limitations apply to the Duty admission plugin.

- **Token accounting.** Daily token limits remain unenforced because the service has no usage accounting.
- **Optional integrations.** Triage requires a registered handler. The digest settings only affect configuration validation, and the heartbeat settings reach a source only when the Host constructs one. The [trigger source adapters](../../../docs/subsystems/duty.md) are exported and are not registered automatically. Duty has heartbeat, webhook, and space-event sources; scheduled (cron or fixed-rate) triggers are not available yet. `space/changed` names no actor, so a resident's own writes can re-trigger a duty that subscribes to the reason they cause, and cooldown and daily caps are the only limit. Heartbeat agenda text is untrusted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
