---
description: "Independent watchdog for resident work: a separate monitor process detects Host outages, stuck turns, repeated tool calls, and runaway spend, and acts only through a restricted control interface."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-watchdog

English | [中文](README.zh.md)

## Summary

The watchdog watches resident work from outside the Host process. A monitor process polls the Host for liveness, running turns, and spend; it cancels stuck or looping turns, pauses over-spending residents, limits autonomy after too many external sends, and records interventions as `watchdog_incident` entries. It receives Session identifiers, timing, and tool digests, never message content or credentials. The Host side, `ctx.watchdog`, offers read-only queries and restricted control operations; `installBusLoopDetector` freezes looping `ctx.agentBus` threads; and environments with runaway CPU or disk, crash loops, or egress floods are suspended through an operation recorded in the human inbox audit stream.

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

### Mount the Host side

Mount the plugin in a Host profile with Connection, Gateway, and SessionQuery. Set `ORSUS_WATCHDOG_TOKEN` to 32 random bytes encoded as lowercase hexadecimal, and set `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT` to the future expiry in Unix milliseconds, within 24 days. Unload the Host watchdog plugin to revoke the current credential immediately. To rotate, start the Host plugin and monitor with a new token and set its expiry on the Host.

```yaml
- name: '@moonweaveai/orsus-experimental-watchdog'
  config:
    externalSendTools: [send_email]
```

| Field | Default | Meaning |
|---|---|---|
| `operators` | `[]` | Explicit authorized human candidates for Host-wide alerts. |
| `alertRetrySeconds` | `60` | Positive integer seconds between pending alert retries. |
| `holdReasonMaxChars` | `500` | Integer from 1 to 2000: the longest reason, in characters, stored as the hold of a suspended environment. The reason is first stored by the audit stream with credential values and Host paths redacted. |
| `externalSendTools` | `[]` | Tool names counted as external sends. |
| `tokenEnv` | `ORSUS_WATCHDOG_TOKEN` | Uppercase `ORSUS_WATCHDOG_` variable holding the credential. Harness subprocesses strip it from the ambient environment. |
| `tokenExpiresAtEnv` | `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT` | Host environment variable that holds the credential expiry. |
| `auditEgressAllows` | `true` | Whether allowed egress requests are written to the human inbox audit stream, so it records every egress decision; set `false` to keep only denials and policy changes, which are always written. |

### Host-side bus loop detector

`installBusLoopDetector(ctx, options)` is exported from the package root. The Host plugin `apply` does not call it: a composition that already provides `ctx.agentBus` installs it from its own plugin, for example `installBusLoopDetector(ctx, { report: failure => ctx.logger.error(failure) })`. It returns `{ dispose, idle }` and disposes with the calling fiber.

On each reply envelope it reads the causal chain (`causedBy`) of that envelope, limited to the last `maxChainEnvelopes` (default 32) inside `windowMinutes` (default 15). Every envelope whose body is at least `minContentLength` characters (default 12) and whose similarity to some other such envelope in the window reaches `similarityThreshold` (default 0.85) counts, whoever sent it and in whatever order. When the count reaches `loopRepeatThreshold` (default 4), the detector calls `ctx.agentBus.freeze` as human principal `watchdog` with reason `bus-loop-repeat`. Alternating senders that vary their wording, and one dissimilar envelope in the middle of a chain, do not reset the count. After a human unfreezes the thread, only envelopes newer than the detector's own freeze count.

| Option | Default | Meaning |
|---|---|---|
| `report` | required | Receives every failure the detector cannot recover from: `{ stage, threadId, error, outcome }`. Route it to a logger or the operator. A throw is written to stderr and the detector continues. |
| `loopRepeatThreshold` | `4` | Similar envelopes that trip the rule. Minimum 2. |
| `windowMinutes` | `15` | Window of envelope `createdAt`. |
| `similarityThreshold` | `0.85` | Inclusive similarity in `(0, 1]`. |
| `minContentLength` | `12` | Trimmed body length below which an envelope is never compared. |
| `maxChainEnvelopes` | `32` | Most recent chain envelopes compared pairwise. |
| `failureBackoffSeconds` | `60` | Envelope-clock seconds before a thread whose check failed is checked again. |
| `maxTrackedThreads` | `1024` | Threads whose backoff and last freeze time are remembered; the oldest is dropped. |
| `contentSimilarity` | token cosine | Custom similarity. A result that is NaN or outside `[0, 1]` fails the check and is reported. |
| `freezeActor` | human `watchdog` | Actor passed to `agentBus.freeze`. |

Failures are visible, not silent. A freeze the bus refuses (for example `freeze-forbidden`) is reported and leaves the thread open; the detector does not repeat the freeze, thread, or read calls for that thread until the backoff passes. The backoff and the post-unfreeze cut-off compare envelope `createdAt` values, so they assume the bus clock does not run backwards. A `watchdog.freezeThread` or `watchdog.notify` rejection after the freeze is reported with the freeze result and the note that the alert state is unknown; the alert is not retried. The detector alerts through `ctx.watchdog.notify` when `ctx.watchdog` exists. The alert title says `frozen` only when the bus freeze succeeded; a thread the bus reports as already frozen or closed gets a different title.

The bus has its own protections: an exact repeated directed edge and an exhausted thread token budget both freeze a thread before this detector sees it. This detector adds a content-similarity signal over whole chains and does not replace either.

### Run the monitor

The monitor is a separate process launched by the [watchdog profile](../watchdog-profile/README.md) with `orsus`. It mounts `@moonweaveai/orsus-experimental-watchdog/monitor`, which injects no Host service.

| Field | Default | Rule |
|---|---|---|
| `hostHeartbeatTimeoutSeconds` | `60` | No Host heartbeat for this long: record a `host-heartbeat-missing` incident once per outage. |
| `stuckTurnMinutes` | `30` | A turn without events for this long is cancelled (`turn-stuck`). |
| `loopRepeatThreshold` | `4` | The same tool with an identical argument digest this many times in one turn cancels the turn (`loop-repeat-threshold`). |
| `breakerWindowMinutes` | `15` | A resident whose recorded cost in the window exceeds `dailyCostLimitUsd * window / 1440` has admissions paused (`spending-rate-breaker`). |
| `externalSendRateLimit` | `5` | External sends in the last minute above this clamp the resident to level 1, or cancel the turn when no resident is known (`external-send-rate`). |
| `checkIntervalSeconds` | `5` | Time between passes. |
| `restartOnHeartbeatTimeout` | `false` | Send the monitor process `SIGTERM` after an outage so its supervisor restarts it. |
| `hostUrl` | `http://127.0.0.1:3080` | Loopback origin of the Host Gateway. |
| `requestTimeoutSeconds` | `10` | Deadline of one Host request. |
| `tokenEnv` | `ORSUS_WATCHDOG_TOKEN` | Uppercase `ORSUS_WATCHDOG_` variable holding the same credential as the Host. |
| `environmentChecks` | `true` | Watch environments for the four rules below; needs a Host with `ctx.environments`. |
| `suspendEnvironments` | `true` | A tripped environment rule suspends the environment; when `false`, or when the Host cannot suspend, it only raises an alert. |
| `environmentWindowMinutes` | `10` | Window of the restart and egress counts, 1–1440. |
| `environmentCpuCores` | `2` | Average cores above which CPU use counts as runaway (`environment-cpu-runaway`). |
| `environmentCpuSustainedSeconds` | `120` | Seconds the CPU rate must stay above the limit before the rule trips. |
| `environmentDiskLimitMiB` | `20480` | Disk in MiB above which the environment trips `environment-disk-runaway`. An unmeasured disk never trips. |
| `environmentCrashLoopRestarts` | `5` | Unexpected instance exits inside the window (at least 2) that trip `environment-crash-loop`. |
| `environmentEgressRequestLimit` | `1000` | Egress requests inside the window that trip `environment-egress-flood`. |
| `environmentEgressDeniedLimit` | `100` | Denied egress requests inside the window that trip the same rule; the monitor refuses to start when it exceeds the request limit. |
| `environmentSuspendCooldownMinutes` | `15` | Minutes the monitor leaves an environment alone after a suspension request, 1–1440. |

### Host service

`ctx.watchdog` exposes restricted `watchdog.*` Remote methods. Existing `freezeThread`, `lowerAutonomy`, and `notify` retain their recorded-only acknowledgements. `queryCapabilities()` advertises the additive owner-confirmed operations; the monitor uses them only when advertised. An older Host keeps the recorded-only behavior. The Host service also listens for `autonomy/untrusted-send-drafted` and stores a `goal-hijack-detected` incident (action `notify`) for each external send that Autonomy held as a draft after untrusted input. The evidence names the tool, action class, and Session, never the arguments. It also stores an `archived-identity-acted` incident (action `notify`) the first time a Session requests a tool while its resident, or the nearest bound ancestor's resident, is `archived`; one incident exists per Session and resident, and its evidence names the tool and Session, never the arguments. Without the resident registry or binding service no such incident is recorded.

| Method | Effect |
|---|---|
| `heartbeat()` | Liveness and the Host clock. |
| `queryActiveTurns()` | Running turns with exact last-event sequence and time, tool names with SHA-256 digests of their arguments, and external-send counts. |
| `queryDutyLedger({ residentId, windowMinutes, limit })` | Read one resident’s admission outcomes and measured costs, duty and direct-message admissions alike, for the last 1–1440 minutes, with at most 100 rows. Unknown costs and an unavailable Duty service use `null`. The result marks truncation. |
| `queryBudgetRates({ windowMinutes })` | Compare the measured subtotal against the daily budget for each resident. It reads the [turn usage that Duty records](../duty/README.md#usage-recording), direct-message turns included, and counts turns without a reported fee as unmeasured. If all turns are unmeasured, the subtotal is `null`. |
| `cancelTurn({ sessionId, turnId, lastEventSeq })` | Cancel the exact observed Session, turn, and event sequence while keeping the Agent inbox. A later event or replaced turn returns `accepted: false`. Use `0` as the first sequence. |
| `freezeThread({ threadId })` | Store the request and emit `watchdog/thread-frozen`. Returns `{ recorded: true, enforced: false }`; use `enforceFreezeThread` for enforcement. |
| `pauseAdmissions({ target })` | Call `ctx.duties.pause` as the `watchdog` actor. `target` is one resident id; `'all'` and circle targets are refused. |
| `lowerAutonomy({ residentId })` | Store a level-1 cap request and emit `watchdog/autonomy-lowered`. Returns `{ recorded: true, enforced: false }`; use `enforceLowerAutonomy` for enforcement. |
| `notify({ item })` | Store an incident in the `watchdog_incident` domain and emit `watchdog/alert`. Returns `{ recorded: true, enforced: false, incidentId }`; delivery failures remain pending for retry. |
| `queryCapabilities()` | Advertise supported owner-confirmed operations without changing heartbeat responses. |
| `enforceFreezeThread({ threadId, residentId })` | Resident verifies the exact Session binding, persists the freeze, and cancels with pending input kept. |
| `enforceLowerAutonomy({ residentId, sessionId })` | Autonomy verifies the observed binding and persists an L1 cap rechecked at action admission. |
| `deliverNotification({ item })` | Store an incident once per id and confirm its Human Inbox delivery. Failed delivery stays pending. |
| `queryEnvironments({ windowMinutes })` | Samples of the running environments: cumulative CPU seconds, disk in MiB or `null`, observed instance exits, and egress requests and denials inside the window. Empty without `ctx.environments`. |
| `suspendEnvironment({ environmentId, rule, reason })` | Suspend one running environment after the audit stream stores the request, and hold it suspended until a human releases it. Returns `{ recorded: false, enforced: false }` for an unknown or non-running environment. See [Environment checks](#environment-checks). |

Owner-confirmed operations return `enforced: true` only after the owner confirms. An unavailable owner or stale binding returns `{ recorded: false, enforced: false }`; unexpected owner failures reject the call. Only a verified human editor of the resident’s current persona page may release a Resident freeze or Autonomy cap through its owning service.

Resident alerts use currently authorized humans in the resident’s current charter escalation. Host-wide alerts use the explicitly configured `operators` after authorization checks. Empty or unavailable recipient authority keeps delivery pending. The Host retries pending alerts every `alertRetrySeconds` (default 60); Human Inbox deduplicates by incident id. Direct notifications and timer retries drain before incident storage closes.

<a id="environment-checks"></a>
### Environment checks

Each pass the monitor calls `queryEnvironments` and applies four rules to every sample: `environment-cpu-runaway`, `environment-disk-runaway`, `environment-crash-loop`, and `environment-egress-flood`. The thresholds are the validated monitor fields above. The Host counts an instance exit when a sample finds a running environment whose instance is not running (once per outage; exits between two samples are not seen) and egress requests from `egress/audit`, in one-minute buckets kept for at most 1440 minutes, and reads CPU and disk from `ctx.environments.stats`.

A tripped rule calls `suspendEnvironment`, the only operation that changes an environment. The Host looks the environment up among the running ones, stores an `environment-control` record in the human inbox audit stream (actor `watchdog`, the rule, and the reason), and only then calls `ctx.environments.suspend(id, { force: true, hold })`. The hold makes every later lease of the environment fail with `ENVIRONMENT_INVALID_STATE`, so the owner's next tool call cannot resume it; a human releases it with `ctx.environments.releaseHold`, and the next lease then resumes it. The reason is stored in `detail.reason` (redacted and cut when needed) and never makes the call fail. When the record cannot be stored, the call fails with `WATCHDOG_AUDIT_FAILED` and the environment keeps running. The outcome (`suspended`, or `failed` with the owner's error code) is stored afterwards; a missing outcome record is logged. Without `ctx.environments` or `ctx.humanInbox.auditStream`, the call fails with `WATCHDOG_ENVIRONMENT_CONTROL_UNAVAILABLE` and `queryCapabilities` does not advertise it. The monitor records an incident with action `suspend-environment`, or `notify` when the suspension did not happen, and leaves the environment alone for `environmentSuspendCooldownMinutes`.

The Host plugin also appends every `environment/lifecycle` event and every egress denial, policy change, taint change, and tunnel revocation to the audit stream, including allowed egress requests when `auditEgressAllows` is `true`. Records are stored redacted: credential values and Host paths in them become placeholders. Lifecycle records hold the environment and owner ids, the event kind, and its facts (reason, snapshot id, hold owner). Egress records hold the component, action, target host or service, decision, posture, taint flag, error code, the agent id and HTTP method when known, and the policy's reason text. `environment-control` records hold the rule and the reason the monitor gave. A denied request to a credential-shaped host name is therefore stored with the decision and a `[redacted-credential]` target.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The Host tracks live turn identities, the latest event sequence and time, and tool-argument digests from Session events. SessionQuery verifies the exact live cursor without materializing events or projections. The Host checks the cursor and turn again after resident lookup. The monitor receives only the watchdog fields. A turn already running when the plugin starts is first observed at its next `turn/start`.

The SDK calls `POST /api/watchdog/<method>` over loopback. Connection checks the dedicated bearer in constant time and reserves the exact watchdog unary routes for a private Host Peer. Gateway rechecks its endpoint grant and currentness before dispatch. The controller requires that same private Peer. Requests authenticated as the browser owner cannot enter the controller, and the watchdog credential grants no other Host endpoints. Request bodies are limited to 64 KiB.

`evaluateBusCausalLoop` is a pure function over a thread transcript. `installBusLoopDetector` registers the listener through `ctx.effect`. The monitor runs one pass per interval. It probes the heartbeat first; while the Host is down it skips the other queries and records one incident per outage, because the Host cannot store it, through the `onIncident` log line. The monitor reports control request errors and retries failed or declined interventions on the next pass if the rule still applies. It records accepted interventions and suppresses repeats until the turn or resident leaves the offending state. A measured subtotal over budget can trip the breaker. With a zero budget, any measured positive spend trips it. The monitor allows a repeat pause only after a complete observation within budget. Rules are pure functions in `rules.ts`. `evaluateGoalHijack` and `evaluateRogueAgent` implement the first half of the ADV-01 and ADV-10 checks; no monitor pass calls them yet.

Incidents live in the `watchdog_incident` storage domain (version 1) with the tables `watchdog_incidents`, `frozen_threads`, and `autonomy_caps`.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Watchdog profile](../watchdog-profile/README.md) launches the monitor.
- [Agent bus](../agent-bus/README.md) stores threads and freezes them.
- [Duty](../duty/README.md) provides `pause` and the cost ledger.
- [Resident](../resident/README.md) provides charters and budgets.
- [Connection](../../client/connection/README.md) admits the restricted unary Peer.

<a id="model-experience"></a>
## Model Experience

None, as the watchdog adds no prompt, tool, or message to a model request.

#### KV Cache effect

The package adds no request tokens, so it neither extends nor invalidates a reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog:

- **Legacy acknowledgements remain recorded-only.** `freezeThread` and `lowerAutonomy` record requests without enforcement. `notify` attempts inbox delivery while preserving its recorded-only response. Use the advertised owner-confirmed operations to obtain enforcement or delivery confirmation.
- **Bus loop detection is lexical and chain-local.** The default similarity is cosine over token and character-trigram counts, not a content embedding; the design called for embeddings, but this tree has no embedding that avoids a paid model route. Paraphrases that share few words are missed; supply `contentSimilarity` to change that. Only one `causedBy` chain per tip is compared: a loop spread across sibling branches, or restarted with new root envelopes in the same thread, is not counted. The detector reads the whole thread transcript on each reply envelope because the bus has no narrower read.
- **Only `agentBus.freeze` enforces a bus freeze.** The detector's `watchdog.freezeThread` and `notify` calls are recorded-only (`enforced: false`). If the bus refuses the freeze, the thread keeps running and only `report` shows it. The detector's tunables are passed to the installer, not read from `cordis.yml`; a plugin Config wrapper is deferred. Once more than `maxTrackedThreads` threads have been remembered, the oldest freeze time is dropped, and a thread unfrozen after that counts the old loop envelopes in its window again.
- **Older Hosts record external-send cap requests only.** Without advertised enforcement the monitor records action `notify`. It retries unconfirmed caps on later ticks and notifies once per turn and rule; discovery failures preserve the last known capabilities.
- **Monitor rules still do not freeze a thread.** No monitor pass calls `freezeThread` or requests a global stop. Host-side `installBusLoopDetector` freezes through `ctx.agentBus` when installed; the Host plugin `apply` does not install it. `evaluateGoalHijack` and `evaluateRogueAgent` are rule functions that no monitor pass calls, and `global-stop` is only an action name. The ADV-01 and ADV-10 tests are rule unit tests, not end-to-end containment.
- **Outage alerts wait for recovery.** The monitor keeps undelivered alerts with stable incident ids in memory and retries after recovery. Stopping the monitor loses those unsent alerts; the Host durably retries incidents it has stored.
- **Exact-sequence cancel can be declined.** `cancelTurn` refuses when any event arrived after the observation, so a very busy looping turn may keep declining until a pass observes a quiet moment. The monitor retries each pass.
- **Cancel reason is not attributed.** The Agent cancel cause has no free-text reason for a watchdog, so `reason` appears only in the incident, not in the Session `turn/end` record.
- **Pause covers one resident.** `pauseAdmissions` accepts one resident id. Pausing every resident or a circle is not available in v1.
- **One failing Session is skipped.** `queryActiveTurns` logs a Session whose read fails and reports the others; that Session is unobserved until its next successful read.
- **Restart is a signal.** `restartOnHeartbeatTimeout` sends `SIGTERM`; a supervisor must restart the process.
- **Resident attribution.** A child turn follows `parentSession` to the nearest non-archived resident binding. `residentSessionId` identifies that ancestor for cap enforcement. A Session chain without a resident has its turn cancelled.
- **Environment control is suspend-only.** The watchdog never stops, destroys, or restores an environment. Its suspension holds until a human calls `releaseHold`; the cooldown then delays the next suspension. The crash-loop rule counts exits that samples observe, because the environment service has no exit event: an instance that exits and restarts between two samples is not seen. Allowed egress requests are written one record each, so a busy environment grows the stream quickly; `auditEgressAllows: false` and the inbox `auditRetentionDays` bound it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
