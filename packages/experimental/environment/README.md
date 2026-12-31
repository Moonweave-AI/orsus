---
description: "Persistent, isolated agent environments, the built-in host provider, reference-counted leases, and host-wide capacity limits."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment

English | [中文](README.zh.md)

## Summary

`ctx.environments` manages persistent and ephemeral execution environments across registered providers (`host`, `apple-container`, `docker`, `ssh`, and remote adapters). It resolves caller requests into digest-pinned specifications, persists compare-and-swap records in the `environment` storage domain, manages reference-counted leases with automatic idle suspend, and enforces host-wide running-count and memory limits with priority queuing.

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

Choose this package when residents, work Sessions, subagents, or jobs need named execution environments with explicit isolation selection, reference-counted lifecycle management, and host-wide concurrency limits. The package includes the built-in `host` provider (`isolation: 'same-world'`), which wraps the mounted local `ctx.fs`, `ctx.subprocess`, and `ctx.sandbox` providers.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-environment'
  config:
    providers:
      - apple-container
      - docker
    idleSuspendMinutes: 30
    destroyAfterDays: 30
    maxRunningEnvironments: 10
    maxTotalMemoryMiB: 12288
    leaseWaitSeconds: 120
    guiIdleStopMinutes: 10
```

| Field | Default | Meaning |
|---|---|---|
| `providers` | `['apple-container', 'docker']` | Preference-ordered providers probed for isolated requests (residents). Never falls back to `host`. |
| `sessionProviders` | `['host']` | Preference-ordered providers probed when a request sets `profile: 'session'`. |
| `idleSuspendMinutes` | `30` | Minutes a running environment waits with zero active leases before automatic idle suspend; `setIdleSuspendDefault()` replaces it for later requests. |
| `destroyAfterDays` | `30` | Days a suspended environment is retained before it is destroyed (volumes kept). Environments that stay `stopped` or `failed` are not swept. |
| `maxRunningEnvironments` | `10` | Host-wide maximum number of concurrently running or starting environments. The default admits the 4 `env-gui` (1536 MiB) plus 6 `env-core` (768 MiB) mix, which also fits the default `maxTotalMemoryMiB`; lower either cap and that mix queues. |
| `maxTotalMemoryMiB` | `12288` | Host-wide maximum aggregate memory allocation in MiB across running or starting environments. |
| `leaseWaitSeconds` | `120` | Maximum seconds a queued lease waits for host capacity before rejecting with `ENVIRONMENT_CAPACITY`. |
| `guiIdleStopMinutes` | `10` | Minutes an environment's lazy display, VNC, and browser stack stay idle before stopping. |
| `guiStartAttempts` | `4` | Starts of one on-demand GUI service that exits before it settles. |
| `guiProcessGraceMs` | `5000` | Milliseconds the helper waits between the terminate signal and the forced kill of an on-demand GUI service. |
| `snapshotBeforeActions` | `[]` | Action classes (`environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`) that take a snapshot first. A failed snapshot refuses the action. |
| `destroyRetryMinutes` | `60` | Minutes before the sweeper retries an automatic destroy that failed. |
| `metering` | `{ enabled: false, intervalSeconds: 300 }` | Records CPU-seconds, GPU-seconds, and disk of running environments to `ctx.budget`; `enabled: true` without `ctx.budget` fails at load. |
| `defaultImage` | absent | Optional digest-pinned OCI image reference filled by `resolve()` for image-based providers. SSH requires an explicit alias reference and never counts as a local container runtime. Unpinned tags fail at load with `IMAGE_NOT_PINNED`. |
| `defaultCpus` | `2` | Default virtual CPU count filled by `resolve()`. |
| `defaultMemoryMiB` | `1024` | Default memory allocation in MiB filled by `resolve()`. |
| `defaultGpus` | `0` | Default GPU count filled by `resolve()`. |
| `defaultEgressPosture` | `'balanced'` | Default egress network posture filled by `resolve()` for non-host providers (`'disabled'` for `host`). |

The plugin requires `storageDomain`. Unknown keys, duplicate or blank provider names, out-of-range limits, a `null` `defaultImage`, and unpinned `defaultImage` references fail at load.

### Using the service

Explicit provider selection can invoke `prepareRuntime` when the provider is offline. A passive probe never invokes it. After startup or a change in engine availability, the service replaces the cached runtime report with one shared background probe. Earlier probes cannot overwrite the new result. Concurrent Docker requests with the same resident and specification share provisioning. A lease requested during that operation waits for the provider instance. Cancelling a waiting lease leaves provisioning in progress.

`ctx.environments` exposes the `EnvironmentService` interface:

| Method | Purpose |
|---|---|
| `resolve(request, signal?)` | Probes candidate providers in configured order, selects the first that answers, validates digest pinning, and returns a frozen `EnvironmentSpec`. Throws `ENVIRONMENT_PROVIDER_UNAVAILABLE` with every probe outcome when none answers. |
| `provision(spec, owner, actor, signal?)` | Persists a `provisioning` record, allocates the provider instance, and transitions to `stopped` via compare-and-swap (or `failed` on provider error). |
| `lease(id, holder, signal?)` | Acquires a reference-counted `EnvironmentLease`. The first lease starts or resumes the environment under host limits; queued leases prioritize `work` ahead of `heartbeat` and time out after `leaseWaitSeconds`. |
| `snapshot(id, label, actor, signal?)` | Creates a provider snapshot and persists its `EnvironmentSnapshotRecord` in `environment_snapshots`. |
| `restore(id, snapshot, actor, signal?)` | Asks for approval, then restores an environment to a stored snapshot through its provider and increments `revision`. Without an `allowed-once` answer it fails with `ENVIRONMENT_RESTORE_NOT_APPROVED`. |
| `snapshotBeforeAction(id, actionClass, actor, signal?)` | Snapshots only when `actionClass` is in `snapshotBeforeActions`; returns `undefined` otherwise. |
| `capacityStatus()` | Reads running count, reserved memory, queue length, and the configured limits. |
| `ensureGui(id, signal?)` / `touchGui(id)` / `holdGui(id)` / `stopGui(id)` / `guiStatus(id)` | Starts, keeps alive, holds while in use, stops, or reads the on-demand display, VNC, and browser services of an environment. |
| `registerLazyServiceSource(source)` / `registerProcessLauncher(resolver)` | Registers the image-to-services lookup and the connection-to-process-launcher lookup that `ensureGui` needs; each returns a disposer. |
| `suspend(id, options?)` | Suspends a running environment (calling `pause()` when available, else `stop()`), frees its capacity slot, and wakes queued leases. Refuses while leased unless `force: true`. With `hold: { by, reason }` the suspension also stores a hold on the record: every lease then fails with `ENVIRONMENT_INVALID_STATE` until a human calls `releaseHold`. An environment that is already suspended or stopped stores the hold without a state change, and keeps an earlier hold. |
| `restart(id, options?)` | Stops and starts a running environment while its leases stay: each lease connects again, so a conversation keeps its computer, and processes on it end. A suspended or stopped environment is left for its next lease to start. Refuses the Host and a held or failed environment. |
| `releaseHold(id, actor)` | Removes the hold of a suspended environment so the next lease resumes it. Only a `human` actor may release; others fail with `ENVIRONMENT_INPUT_INVALID`. Repeating it is harmless. |
| `destroy(id, actor, { keepVolumes }, signal?)` | Cancels queued waiters, expires active leases, stops and removes the provider instance, and marks the record `destroyed`. |
| `updateRecord(id, expectedRevision, patch)` | Updates mutable spec fields with compare-and-swap on `revision`, rejecting stale writes with `ENVIRONMENT_CONFLICT`. While the environment runs, `image`, `volumes`, and `resources` changes fail with `ENVIRONMENT_INVALID_STATE`; `resources.memoryMiB` above `maxTotalMemoryMiB` fails with `ENVIRONMENT_CAPACITY`. |
| `get(id)` / `list(filter?)` | Reads one record or lists records filtered by `owner`, `ownerKind`, `provider`, or `state`. |
| `getSnapshot(id)` / `listSnapshots(environmentId)` | Reads one snapshot or lists snapshots belonging to an environment. |
| `listLeases(environmentId?)` / `activeLeaseCount(id)` | Lists durable lease rows or reads the live in-process lease reference count. |
| `stats(id, signal?)` | Reads point-in-time CPU, memory, disk, and GPU usage from the owning provider. |
| `registerProvider(provider)` / `listProviders()` | Registers an `EnvironmentProvider` under its `kind` (returning an idempotent disposer) or lists registered kinds. |

### Binding an Agent

Resident Docker provisioning shares an in-flight creation for the same owner and resolved specification. Charter binding and explicit desktop creation use the same owner-scoped workspace and browser volumes when persistence is enabled. Without a specific target, the binding prefers a running matching environment over an older stopped one. An explicit environment ID must match an available record for the requested owner, provider and image. If the record disappears, selection fails without creating a replacement or switching to the Host.

The `environment-binding` row (`@moonweaveai/orsus-experimental-environment/binding`) provides `ctx.environmentBindings` and publishes the wire projection `environmentBinding` (`{ current, failed, connection: 'ready' | 'connecting' | 'failed', failure? }`). Its `mode` is `own`, `project`, `host` (default), `ephemeral`, or `none`. A Session whose `working-directory/change` location is `ssh` or `environment` derives its binding from that `{ location, path }` pair: `agent/created` starts connecting in the background without blocking Session creation, `workingDirectory` realm checks, `agent/pre-step`, and `tools/pre-execute` await readiness, and a connection failure stops the turn with a localized `EnvironmentError` naming device and folder (`retryable: true`, `actions: ['retry', 'choose-folder']`) without falling back to the Host; `mode` applies only when the Session location is `host`. `host` shares one record for the Host world, `project` shares one per project, `own` belongs to the resident (or Session), and `ephemeral` belongs to the Session and is destroyed with its volumes when that Session's Agent is released, rebound, or disposed. For an isolated binding the row registers the lease's helper connection as `environment:<agentId>` on `ctx.remoteHelper` and overlays the Agent's preset composition with `fs-remote-helper`, `subprocess-remote-helper`, `sandbox-remote-helper`, and the `bash-sandbox` shell, each isolated for that Agent, so its tools reach the environment through that connection. The overlay also isolates a `sandboxPolicy` whose `workspaceRoot` is the environment workspace (mode and Session overrides still come from the Host policy, and Host read denials are dropped) and a `workingDirectory` (`directory-world`) that starts in the Session's remote working folder and appends durable `working-directory/change` `{ cwd, location }` events on `cd` when configured with a location. When the Host mounts `terminals` or `ptcRuntime`, the overlay mounts `terminal` and `terminal-bash`, or `ptc-runtime-node` launched through the helper, over the same isolated providers, with their package defaults. Release, rebind, and Agent disposal remove the overlay first, then the connection, then the lease. Rebinding to the same section keeps an ephemeral environment, and only a binding that ends destroys it. A failed acquire logs `environment/changed` with reason `failed` and optional `failure`. Binding changes of one Agent run one at a time. Subagents inherit the parent's environment and working folder, and forks keep them. `/environment` shows the binding, binds `own`, `project`, `host`, `ephemeral`, or `ssh:<alias>`, or releases it; a change made while a turn runs applies at the next turn boundary and logs `environment/changed`. A binding declared by a resident charter cannot be changed by the command, while initial charter attachment yields to an explicit logged user device choice (`source: 'command'`). The row listens to the `resident/charter-attach` event of `orsus-experimental-resident`, which a resident thread emits when it opens its Agent: it applies the charter `environment` section, claims it, and rebinds at the next turn boundary after a charter amendment. The package depends on `orsus-experimental-resident` for the section type (`CharterEnvironment`); resident does not depend on this package. `maintain(agent, step)` queues a step that runs between the old lease's release and the new lease's acquisition at the next turn boundary, and `maintenance(agent)` reports the queued labels and the last outcomes; a step that throws is logged and does not block the rebind. `orsus-experimental-tool-environment` uses it for restores, GPU changes, and image changes.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Storage domain.** Records are stored in the `environment` domain (version 1) across three tables: `environments`, `environment_leases`, and `environment_snapshots`. Every mutation on `environments` runs inside a single-domain atomic transaction checking `revision` (compare-and-swap). At startup, previously `active` lease rows from a prior process are marked `expired`, persisted `running` environments seed the capacity scheduler, and their idle timers are armed.

**Selection and isolation.** `resolve()` never falls back silently from isolated providers to `host`. When `profile` is omitted or `'isolated'`, only `config.providers` (or an explicit request override) is probed. A provider whose `supportedEgressPostures` omits the requested posture is skipped and the next one is tried; when that leaves none, `ENVIRONMENT_PROVIDER_UNAVAILABLE` carries `unsupportedPosture` and names the posture and the providers tried. Every non-host image reference must carry a lowercase `sha256` or `sha512` digest; unpinned tags fail with `IMAGE_NOT_PINNED`.

**Leases and capacity queue.** Leases are reference-counted per environment. Concurrent first leases coalesce onto one `provider.start()` call without double-reserving host capacity. Releasing the last lease arms a timer for `idleSuspendMinutes`; a new lease before expiry cancels it. When `maxRunningEnvironments` or `maxTotalMemoryMiB` is saturated, start requests queue with `'work'` ordered ahead of `'heartbeat'` and FIFO within each priority. A single environment whose `memoryMiB` exceeds `maxTotalMemoryMiB` fails immediately with `ENVIRONMENT_CAPACITY`. On plugin disposal, queued waiters fail with `ENVIRONMENT_CLOSED`, active leases expire and close their connections, pending writes drain, and the storage domain closes last.

**Lifecycle serialization.** Lease start, suspend, destroy, snapshot, restore, and `updateRecord` for one environment run one at a time. Capacity is reserved only while the environment is running or its start is in flight, so a failed or cancelled start, a suspend, and a destroy each release it. `updateRecord` calls the provider's optional `reconfigure()` before writing so scheduler state, idle timers, and provider specs stay consistent, and `restore()` fails with `ENVIRONMENT_INVALID_STATE` while leases are active. A start failure moves a `stopped` or `suspended` environment to `failed`.

**Idle suspend and destroy.** The service owns one injectable clock. A running environment with no leases suspends after `idleSuspendMinutes`. The destroy sweeper arms one timer for the earliest suspended environment whose `suspendedAt` (else `lastLeaseAt`, else `createdAt`) plus `destroyAfterDays` is due, split into steps below the 24.8-day timer limit. It snapshots first when `environment-destroy` is configured, re-checks under the lifecycle gate that the environment is still suspended and due (a lease granted meanwhile keeps it running), destroys with volumes kept, and retries failures after `destroyRetryMinutes`. Disposal clears every timer.

**Restore approval.** `restore()` validates state, leases, snapshot, and provider support, then emits the waterfall event `environment/restore-approval` outside the lifecycle gate, so a pending question never blocks leases. Only `allowed-once` proceeds; `rejected`, `cancelled`, `unavailable`, a throwing or unanswered listener, and an abort refuse with `ENVIRONMENT_RESTORE_NOT_APPROVED`. Validation runs again under the gate before the provider call.

**On-demand GUI.** `ensureGui()` takes an internal system lease, starts the services declared by the image (`environment-images` registers them) through the launcher resolved for the lease connection, and waits each service's `settleMs`. The display comes first; the others start side by side as soon as the services they need run. A service that exits early is started again up to `guiStartAttempts` times; after that the start fails with `ENVIRONMENT_GUI_FAILED` and ends the others, except for `browser` and `novnc`, without which the screen starts. `guiIdleStopMinutes` without `ensureGui()` or `touchGui()` stops them in reverse order and releases the lease, but never while a `holdGui()` is open. A service that exits later stops the rest; the exit of `browser` or `novnc` leaves the screen up. `openPort(id, port, signal)` returns a byte stream to a loopback port of a running environment when its provider offers one. The plugin registers one launcher for every `remote-helper` connection: it starts each service through the helper's process requests in the helper workspace, discards their output, and ends them with `guiProcessGraceMs`. Resolvers are asked newest first; a connection no resolver serves (the `host` connection) fails with `ENVIRONMENT_GUI_UNAVAILABLE`, and a helper request that fails reports `ENVIRONMENT_GUI_FAILED`. Before a service with `--user-data-dir` starts, `withClearServerNames()` turns encrypted server names off in that Chromium profile, because the egress proxy refuses them; this also repairs environments whose image has no policy for it.

**Quota admission.** `lease()` queues by default. A holder with `admission: 'refuse'` fails immediately with `ENVIRONMENT_CAPACITY` whose `capacity` detail names the limit (`running-count`, `total-memory`, `single-environment`, `wait-queue`, or `wait-timeout`), the configured maximum, and current use.

**Metering.** With `metering.enabled`, each running environment is sampled every `intervalSeconds` and on suspend or destroy. The deltas of CPU-seconds and GPU-seconds, plus current disk, go to `ctx.budget.recordEnvironmentUsage()` under the owner's account (resident to resident, project to project; session and human owners have no account kind and are not metered). The first sample after start charges nothing, and usage since the last sample is lost when the process exits.

**Lifecycle events.** Every change emits the Cordis event `environment/lifecycle` (`suspended`, `hold-released`, `resumed`, `destroyed`, `snapshot-created`, `restored`, `restore-refused`, `gui-started`, `gui-stopped`). The service has no Session, so a binding plugin projects them into Session events. A throwing listener is logged and does not fail the operation.

**Connections.** A lease connection is `{ kind: 'host', providers }` or `{ kind: 'remote-helper', transport, connection, close() }`, where `connection` is the `RemoteHelperConnection` of `@moonweaveai/orsus-remote-helper` (`ready`, `ptcLaunch`, `request()`, `connectStream()`, `dispose()`). Calls made after the lease ends fail with `ENVIRONMENT_LEASE_EXPIRED`; end use by releasing the lease.

**Owner volumes.** A volume with `scope: 'owner'` is shared by every environment of one owner. At `provision()` and `updateRecord()` the service appends `.o-<owner kind>-<16 hex of the SHA-256 of the owner id>` to its name, once, so the stored name is already unique to the owner and two owners never share one. Providers keep an owner volume when one environment is destroyed; `keepVolumes` does not apply to it.

**Validation and recovery.** Volume names match `[A-Za-z0-9][A-Za-z0-9_.-]*`; mount paths are unique, absolute, and normalized, and avoid `/`, `/opt/orsus`, `/run/orsus-helper`, `/run/orsus-egress`, and their ancestor directories (`/opt`, `/run`). Image references are `name@sha256:<64 hex>` or `name@sha512:<128 hex>`. At startup a `provisioning` record left by a prior process becomes `failed` with a restart `failureReason`.

**Workspace changes.** `listWorkspace()` lists workspace files breadth first through a `FileSystem`, bounded by entry count, depth, and ignored directory names. An unreadable directory or a reached limit marks the listing incomplete. `diffWorkspace()` confirms creation only with a complete baseline and removal only with a complete final listing. It compares freshness and size for files present in both. `EnvironmentBindings.filesystemOf(agent)` returns the filesystem the Agent's file tools use.

**Ephemeral environments.** `openEphemeral()` provisions an environment through the actor `EPHEMERAL_ACTOR`, leases it, and returns an `end()` that releases the lease and destroys the environment without keeping its volumes; a failed start destroys the half-built environment before it reports the failure. The `ephemeral` binding mode uses the same actor and destroys the environment when the Agent that owns it ends; a subagent that inherited the binding never destroys it. A destroy failure is logged and the record stays undestroyed. When an environment provider registers, the service destroys, without volumes, every undestroyed record that `EPHEMERAL_ACTOR` created before the current process started, so a crash or an unordered shutdown leaves nothing behind after the next start.

<a id="further-exploration"></a>
## Further Exploration

- [Environments subsystem](../../../docs/subsystems/environments.md) — full lifecycle state machine, provider interface, error codes, and capacity scheduling rules.
- [Storage domains](../../storage/storage-domain/README.md) — schema validation and single-domain atomic transactions backing the `environment` domain.

<a id="model-experience"></a>
## Model Experience

### Environment lifecycle service

#### What the model sees

The `ctx.environments` service layer registers no prompt text or tool schemas directly. The `environment-binding` row adds the runtime-context section `environment:facts`: environment id, provider, isolation, operating system, workspace, image, display, and network egress counts, rendered from the live binding, which the logged `environment/bound` and `environment/changed` events record, so the text names an environment only while the Agent holds it. A connection that has a limit, such as an SSH host that serves files only, adds one sentence naming it and what to do.

#### Token effect

The service has no direct token effect. The binding row adds three short lines to the runtime context of a bound Agent.

#### KV Cache effect

The facts live in the runtime-context snapshot, after the cached prefix, so a binding change does not invalidate it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Isolated runtime providers ship in separate packages.** This package provides the `ctx.environments` service and the built-in `host` provider (`isolation: 'same-world'`); the `ssh` provider ships in `environment-ssh`, and container and VM providers (`environment-docker`, `environment-apple-container`) are separate packages; all register through `registerProvider()`.
- **Concrete providers lack snapshots.** `environment-docker`, `environment-apple-container`, and `environment-ssh` do not implement the optional `snapshot()` and `restore()` provider operations, so those calls fail with `ENVIRONMENT_UNSUPPORTED_OPERATION` outside the test fake.
- **No launcher resolver is mounted yet.** `ensureGui()` needs a registered process launcher resolver; the host-side `remote-helper` mount owns it.
- **Metering loses the tail on exit.** Usage since the last sample is not recorded when the process stops without a suspend or destroy.
- **No automatic destroy sweeper yet.** `destroyAfterDays` and `guiIdleStopMinutes` are validated and persisted on each environment record; background destroy sweeping and lazy GUI display stop timers belong to the lifecycle controller work package.
- **Tools outside the Agent's preset stay on the Host.** A bound Agent's file, process, sandbox, shell, terminal, and PTC tools run in the environment only when the Agent's preset composition mounts them, because the binding overlays that composition (`overlay()` of `agent-preset-registry`). Tools registered at the root are not rerouted. The `cwd` of the Session header is a Host path that the environment does not contain, so bound tools resolve paths inside the environment, such as `/workspace`. The Host's `working-directory` records the Host directory, but the system prompt names the environment directory for a bound Agent (the row registers it through `registerAgentDirectory` of `orsus-working-directory`), and the environment facts name the workspace the tools use. Terminal and PTC rows run with package defaults, not the Host's settings, so the PTC runtime always runs one fresh process per call.
- **Ephemeral environments outlive an unordered shutdown until the next start.** When the whole context unloads at once, the environment service can close before the ending Agent destroys its environment; the failure is logged, and the leftover environment is destroyed at the next start, when its provider registers.
- **No Host action for the settings section yet.** The Agents settings section sends `setAgentEnvironment`; the Host handler that applies it to a resident charter is not part of this package.
- **No `environment` model tool yet.** The model reads environment facts from the runtime context and changes them through `/environment`.
- **Host provider does not support snapshots.** Calling `snapshot()` or `restore()` on a `host` environment fails with `ENVIRONMENT_UNSUPPORTED_OPERATION`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
