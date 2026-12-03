# Agent environments

English | [中文](environments.zh.md)

The environments subsystem (`ctx.environments`, provided by [`@moonweaveai/dsh-experimental-environment`](../../packages/experimental/environment/README.md)) gives residents, work Sessions, subagents, and jobs persistent or ephemeral execution worlds behind one provider interface. An environment supplies filesystem, process, sandbox, terminal, LSP, and PTC execution through either the built-in `host` provider (`isolation: 'same-world'`) or an isolated runtime provider connected over the remote-helper protocol, without changing model tool names or schemas.

## Records and storage domain

Environment state lives in the `environment` storage domain (version 1) across three tables:

| Table | Key | Purpose |
|---|---|---|
| `environments` | `EnvironmentId` | Durable `EnvironmentRecord` with owner (`resident \| session \| project \| human`), provider, isolation, digest-pinned `ImageRef`, volumes, `EgressPolicyRef`, resources (`cpus`, `memoryMiB`, `gpus`), `state`, compare-and-swap `revision`, `createdAt`, and `lastLeaseAt`. |
| `environment_leases` | `EnvironmentLeaseId` | Durable `EnvironmentLeaseRecord` tracking holder identity, priority (`work \| heartbeat`), acquisition time, release/expiry time, and lease state (`active \| released \| expired`). |
| `environment_snapshots` | `EnvironmentSnapshotId` | Durable `EnvironmentSnapshotRecord` binding a label and actor to the owning `EnvironmentId` and provider snapshot reference. |

Every write to `environments` runs inside a single-domain atomic transaction with compare-and-swap on `revision`. Concurrent writers holding a stale `revision` fail with `ENVIRONMENT_CONFLICT` carrying both `expectedRevision` and `actualRevision`. On startup, any lease row left `'active'` by a terminated process is marked `'expired'`, and persisted `'running'` environments seed the host capacity scheduler and arm their idle timers.

## Lifecycle state machine

An environment record holds one of six closed states:

| State | Meaning | Allowed transitions |
|---|---|---|
| `provisioning` | Record created; awaiting `provider.create(spec)`. | `stopped` (create succeeded), `failed` (create failed), `destroyed` (`destroy()` called mid-provision). |
| `stopped` | Provisioned and allocated; no runtime process active. | `running` (first lease starts it), `destroyed`. |
| `running` | Started and occupying one slot plus `memoryMiB` in host limits. | `suspended` (`suspend()` or idle timer after last lease release), `destroyed`. |
| `suspended` | Paused or stopped while preserving volumes; holds no host capacity. | `running` (next lease resumes via `provider.start()`), `destroyed`. |
| `failed` | Provisioning or startup failed; `failureReason` records the diagnostic. | `destroyed`. |
| `destroyed` | Terminal state; provider instance removed (`keepVolumes` controls volume retention). | None (repeated `destroy()` is idempotent). |

## Provider selection and isolation

`resolve(request, signal?)` is the explicit defaulting step from `EnvironmentRequest` to a frozen `EnvironmentSpec`. Candidate providers are probed in preference order through `provider.probe(signal)`:

- Isolated requests (residents, default `profile: 'isolated'`) probe `config.providers` (default `['apple-container', 'docker']`). If none answers, `resolve()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` listing every candidate's `ProviderProbeOutcome`. It never falls back to `host`.
- Work Session requests (`profile: 'session'`) probe `config.sessionProviders` (default `['host']`).
- Non-host image references must carry a lowercase `sha256` or `sha512` digest; unpinned tags fail with `IMAGE_NOT_PINNED`.
- The built-in `host` provider reports `isolation: 'same-world'`, uses `HOST_IMAGE_REF`, sets default egress posture to `'disabled'`, and returns a `kind: 'host'` connection wrapping the live `ctx.fs`, `ctx.subprocess`, and `ctx.sandbox` providers.

## Leases, idle suspend, and host limits

Leases are reference-counted per environment:

1. **Start and coalescing.** The first lease on a `stopped` or `suspended` environment reserves host capacity, calls `provider.start()`, and transitions the record to `running`. Concurrent first leases for the same environment coalesce onto one start without double-counting capacity. Subsequent leases on an already `running` environment reuse its existing capacity reservation.
2. **Capacity queue.** Starts are bounded by `maxRunningEnvironments` (default `8`) and `maxTotalMemoryMiB` (default `12288`). When saturated, waiting leases queue with priority `work` strictly ahead of `heartbeat` and FIFO within each priority. A single environment requesting more than `maxTotalMemoryMiB` fails immediately with `ENVIRONMENT_CAPACITY`; queued waiters that are not admitted within `leaseWaitSeconds` (default `120`) fail with `ENVIRONMENT_CAPACITY`.
3. **Idle suspend.** Releasing the last active lease on a `running` environment starts a timer for `idleSuspendMinutes` (default `30`). Acquiring a new lease before the timer fires cancels it. When the timer fires with zero active leases, the service calls `provider.pause()` when present (falling back to `provider.stop()`), transitions to `suspended`, frees host capacity, and wakes queued waiters.
4. **Expiry and disposal.** Releasing, timing out via `holder.ttlMs`, force-suspending, destroying, or disposing the service marks active leases inactive; subsequent `assertActive()` or `requireConnection()` calls fail with `ENVIRONMENT_LEASE_EXPIRED`. Service disposal cancels all timers, rejects queued waiters with `ENVIRONMENT_CLOSED`, closes connections, drains pending storage writes, and closes the `environment` domain last.

## Error codes

All operational failures raise `EnvironmentError` (subclass of `HarnessError`) with one of these stable codes: `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `ENVIRONMENT_CAPACITY`, `ENVIRONMENT_NOT_FOUND`, `ENVIRONMENT_LEASE_EXPIRED`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_CONFLICT`, `ENVIRONMENT_INVALID_STATE`, `ENVIRONMENT_PROVIDER_EXISTS`, `ENVIRONMENT_SNAPSHOT_NOT_FOUND`, `ENVIRONMENT_UNSUPPORTED_OPERATION`, `ENVIRONMENT_INPUT_INVALID`, and `ENVIRONMENT_CLOSED`.
