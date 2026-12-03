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
| `provisioning` | Record created; awaiting `provider.create(spec)`. | `stopped` (create succeeded), `failed` (create failed, or a restart interrupted provisioning), `destroyed` (`destroy()` called mid-provision). |
| `stopped` | Provisioned and allocated; no runtime process active. | `running` (first lease starts it), `failed` (start failed), `destroyed`. |
| `running` | Started and occupying one slot plus `memoryMiB` in host limits. | `suspended` (`suspend()` or idle timer after last lease release), `destroyed`. |
| `suspended` | Paused or stopped while preserving volumes; holds no host capacity. | `running` (next lease resumes via `provider.start()`), `failed` (resume failed), `destroyed`. |
| `failed` | Provisioning or startup failed; `failureReason` records the diagnostic. | `destroyed`. |
| `destroyed` | Terminal state; provider instance removed (`keepVolumes` controls volume retention). | None (repeated `destroy()` is idempotent). |

## Provider selection and isolation

`resolve(request, signal?)` is the explicit defaulting step from `EnvironmentRequest` to a frozen `EnvironmentSpec`. Candidate providers are probed in preference order through `provider.probe(signal)`:

- Isolated requests (residents, default `profile: 'isolated'`) probe `config.providers` (default `['apple-container', 'docker']`). If none answers, `resolve()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` listing every candidate's `ProviderProbeOutcome`. It never falls back to `host`.
- Work Session requests (`profile: 'session'`) probe `config.sessionProviders` (default `['host']`).
- Non-host image references must be `name@sha256:<64 hex>` or `name@sha512:<128 hex>` with a lowercase digest; unpinned tags fail with `IMAGE_NOT_PINNED`. Volume names match `[A-Za-z0-9][A-Za-z0-9_.-]*`, and mount paths are unique, absolute, and normalized and avoid `/`, `/opt/cantilune`, and `/run/cantilune-helper`.
- The built-in `host` provider reports `isolation: 'same-world'`, uses `HOST_IMAGE_REF`, sets default egress posture to `'disabled'`, and returns a `kind: 'host'` connection wrapping the live `ctx.fs`, `ctx.subprocess`, and `ctx.sandbox` providers.

## Leases, idle suspend, and host limits

Leases are reference-counted per environment:

1. **Start and coalescing.** The first lease on a `stopped` or `suspended` environment reserves host capacity, calls `provider.start()`, and transitions the record to `running`. Concurrent first leases for the same environment coalesce onto one start without double-counting capacity. Subsequent leases on an already `running` environment reuse its existing capacity reservation.
2. **Capacity queue.** Starts are bounded by `maxRunningEnvironments` (default `8`) and `maxTotalMemoryMiB` (default `12288`). When saturated, waiting leases queue with priority `work` strictly ahead of `heartbeat` and FIFO within each priority. A single environment requesting more than `maxTotalMemoryMiB` fails immediately with `ENVIRONMENT_CAPACITY`; queued waiters that are not admitted within `leaseWaitSeconds` (default `120`) fail with `ENVIRONMENT_CAPACITY`.
3. **Idle suspend.** Releasing the last active lease on a `running` environment starts a timer for `idleSuspendMinutes` (default `30`). Acquiring a new lease before the timer fires cancels it. When the timer fires with zero active leases, the service calls `provider.pause()` when present (falling back to `provider.stop()`), transitions to `suspended`, frees host capacity, and wakes queued waiters.
4. **Expiry and disposal.** Releasing, timing out via `holder.ttlMs`, force-suspending, destroying, or disposing the service marks active leases inactive; subsequent `assertActive()` or `requireConnection()` calls fail with `ENVIRONMENT_LEASE_EXPIRED`. Service disposal cancels all timers, rejects queued waiters with `ENVIRONMENT_CLOSED`, closes connections, drains pending storage writes, and closes the `environment` domain last.
5. **Serialization.** Lease start, suspend, destroy, snapshot, restore, and `updateRecord` for one environment run one at a time. Capacity is reserved only while the environment is running or its start is in flight. `updateRecord` calls the provider's optional `reconfigure()` before writing, and `restore()` fails while leases are active.
6. **Connections.** A `kind: 'remote-helper'` connection carries `transport` and the `RemoteHelperConnection` of `@moonweaveai/dsh-remote-helper` (`ready`, `ptcLaunch`, `request()`, `connectStream()`, `dispose()`); calls after the lease ends fail with `ENVIRONMENT_LEASE_EXPIRED`.
7. **Restart recovery.** At startup, active lease rows from a prior process become `expired`, `running` records seed the capacity scheduler, and `provisioning` records become `failed`.

## Docker-compatible provider

The `docker` provider of [`@moonweaveai/dsh-experimental-environment-docker`](../../packages/experimental/environment-docker/README.md) runs each environment as a container of a Docker-compatible Engine and registers with `isolation: 'container'`:

- **Control.** The Engine HTTP API over a configured Unix socket (`socketPath` or `DOCKER_HOST`), never a CLI. `probe()` identifies Docker Engine, rootless Podman, OrbStack, Colima, and Docker Desktop from `/version` and `/info`; `rootlessDaemon: 'require'` refuses a rootful daemon, and `runtimeClass` selects a runtime such as gVisor or Kata.
- **Defaults.** A non-root user, no privileged mode or host network, all capabilities dropped, `no-new-privileges`, the Engine's default seccomp and AppArmor profiles, a read-only root plus named volumes and tmpfs mounts, and memory, CPU, and process limits from the spec.
- **Network.** One `Internal` bridge network per environment, so the container has no default route and no external DNS. The egress gateway attaches through the provider's `EgressSeam`; without one, every egress posture behaves as `disabled`.
- **Lifecycle.** `create()` makes the network, volumes, socket directory, and a stopped container, and removes them again when it fails. Stop and idle suspend end the container's processes and keep volumes. `remove()` deletes the container, network, socket directory, and, unless `keepVolumes`, the volumes. Every object is named from the environment id and labeled with the name prefix. `snapshot()` and `restore()` are unsupported.
- **Connection.** `connect()` verifies the helper digest recorded in the image, opens one exec of the in-image helper per environment, and returns a `remote-helper` connection with transport `exec-stdio`; data streams use a Host directory bind-mounted at `/run/cantilune-helper`.

## Error codes

All operational failures raise `EnvironmentError` (subclass of `HarnessError`) with one of these stable codes: `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `ENVIRONMENT_CAPACITY`, `ENVIRONMENT_NOT_FOUND`, `ENVIRONMENT_LEASE_EXPIRED`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_CONFLICT`, `ENVIRONMENT_INVALID_STATE`, `ENVIRONMENT_PROVIDER_EXISTS`, `ENVIRONMENT_SNAPSHOT_NOT_FOUND`, `ENVIRONMENT_UNSUPPORTED_OPERATION`, `ENVIRONMENT_INPUT_INVALID`, and `ENVIRONMENT_CLOSED`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxenvironmentimages--environmentimageservice"></a>

### `ctx.environmentImages` — `EnvironmentImageService`

Read API over the validated catalog that environment providers consume.

```ts cordis-catalog
/**
 * Resolve an image to digest-pinned references.
 * @param name - short image name.
 * @param platform - requested platform; defaults to the first configured platform.
 * @returns the pinned references and catalog entry.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for an unknown image, an unconfigured platform, or a platform the entry lacks.
 */
resolve(name: ImageName, platform?: ImagePlatform): ResolvedImage

/**
 * List built images.
 * @returns catalog entries ordered by name.
 */
list(): readonly CatalogEntry[]

/**
 * Describe the shared cache for one environment.
 * @returns the volume and variables to apply.
 */
cachePlan(): CachePlan

/**
 * List every SBOM of the catalog.
 * @returns rows ordered by image then platform.
 */
sbomManifest(): readonly SbomManifestRow[]
```

Source: [`packages/experimental/environment-images/src/types.ts`](../../packages/experimental/environment-images/src/types.ts)

<a id="ctxenvironments--environmentservice"></a>

### `ctx.environments` — `EnvironmentService`

Service contract mounted on `ctx.environments`.

```ts cordis-catalog
/**
 * Resolve a caller request into a fully specified, validated {@link EnvironmentSpec}.
 * Probes candidate providers in configured preference order and selects the first that answers;
 * never falls back silently to `'host'`.
 * @param request - caller request with optional overrides.
 * @param signal - cancels provider probing.
 * @returns a frozen, fully specified environment spec.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
 */
resolve(request: EnvironmentRequest, signal?: AbortSignal): Promise<EnvironmentSpec>

/**
 * Provision a new environment record and allocate its instance on the resolved provider.
 * Transitions `'provisioning'` to `'stopped'` on success, or `'failed'` if creation fails.
 * @param spec - fully specified spec returned by {@link resolve}.
 * @param owner - owning principal.
 * @param actor - initiating actor.
 * @param signal - cancels provider creation.
 * @returns the persisted environment record.
 */
provision( spec: EnvironmentSpec, owner: EnvironmentOwner, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Acquire a reference-counted lease on an environment.
 * The first lease starts or resumes the environment subject to host capacity limits;
 * waiting leases queue with `'work'` prioritized over `'heartbeat'` and time out after `leaseWaitSeconds`.
 * @param id - target environment id.
 * @param holder - lease holder metadata and priority.
 * @param signal - cancels waiting, starting, or connecting.
 * @returns an active lease handle whose `release()` drops the reference count.
 */
lease(id: EnvironmentId, holder: EnvironmentLeaseHolder, signal?: AbortSignal): Promise<EnvironmentLease>

/**
 * Create a named snapshot of an environment through its provider.
 * @param id - target environment id.
 * @param label - non-empty snapshot label.
 * @param actor - initiating actor.
 * @param signal - cancels provider snapshot creation.
 * @returns the persisted snapshot record.
 */
snapshot( id: EnvironmentId, label: string, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentSnapshotRecord>

/**
 * Restore an environment to a previously created snapshot. Serialized with the other lifecycle
 * operations of `id`; fails while the environment has active leases.
 * @param id - target environment id.
 * @param snapshot - snapshot id belonging to `id`.
 * @param actor - initiating actor.
 * @param signal - cancels provider restore.
 * @returns the updated environment record.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment has active leases.
 */
restore( id: EnvironmentId, snapshot: EnvironmentSnapshotId, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Suspend a running environment, freeing its host capacity slot and waking queued leases.
 * Idempotent for environments already `'suspended'` or `'stopped'`.
 * @param id - target environment id.
 * @param options - optional force flag and cancellation signal.
 * @returns the updated environment record.
 */
suspend(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>

/**
 * Permanently destroy an environment, expiring any active leases and removing the provider instance.
 * Idempotent for environments already `'destroyed'`.
 * @param id - target environment id.
 * @param actor - initiating actor.
 * @param options - volume retention choice.
 * @param signal - cancels provider stop or removal.
 * @returns the destroyed environment record.
 */
destroy( id: EnvironmentId, actor: EnvironmentActor, options: EnvironmentDestroyOptions, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Update mutable specification fields of an environment record using compare-and-swap on `revision`.
 * `image`, `volumes`, and `resources` change only while the environment is not running, and
 * `resources.memoryMiB` must not exceed `maxTotalMemoryMiB`. A changed `idleSuspendMinutes`
 * re-arms the idle timer of an unleased running environment.
 * @param id - target environment id.
 * @param expectedRevision - revision the caller read before preparing `patch`.
 * @param patch - validated fields to replace.
 * @returns the updated record with `revision === expectedRevision + 1`.
 * @throws EnvironmentError `ENVIRONMENT_CONFLICT` when stored `revision` differs from `expectedRevision`.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment is destroyed, or running while
 *   `image`, `volumes`, or `resources` change.
 * @throws EnvironmentError `ENVIRONMENT_CAPACITY` when `resources.memoryMiB` exceeds `maxTotalMemoryMiB`.
 */
updateRecord( id: EnvironmentId, expectedRevision: number, patch: EnvironmentRecordPatch, ): Promise<EnvironmentRecord>

/**
 * Read one environment record by id.
 * @param id - environment id.
 * @returns the stored record, or `undefined` when absent.
 */
get(id: EnvironmentId): EnvironmentRecord | undefined

/**
 * List environment records matching an optional filter, sorted by `createdAt` ascending then `id`.
 * @param filter - optional owner, provider, and state predicates.
 * @returns matching records.
 */
list(filter?: EnvironmentFilter): readonly EnvironmentRecord[]

/**
 * Read one snapshot record by id.
 * @param id - snapshot id.
 * @returns the stored snapshot record, or `undefined` when absent.
 */
getSnapshot(id: EnvironmentSnapshotId): EnvironmentSnapshotRecord | undefined

/**
 * List snapshots belonging to one environment, oldest first.
 * @param environmentId - target environment id.
 * @returns snapshot records for `environmentId`.
 */
listSnapshots(environmentId: EnvironmentId): readonly EnvironmentSnapshotRecord[]

/**
 * List durable lease records, optionally filtered to one environment.
 * @param environmentId - optional environment id filter.
 * @returns matching lease records, oldest first.
 */
listLeases(environmentId?: EnvironmentId): readonly EnvironmentLeaseRecord[]

/**
 * Return the current in-process active lease reference count for an environment.
 * @param id - target environment id.
 * @returns active lease count (0 when unleased or unknown).
 */
activeLeaseCount(id: EnvironmentId): number

/**
 * Read point-in-time resource statistics for an environment from its provider.
 * @param id - target environment id.
 * @param signal - cancels stats collection.
 * @returns resource usage snapshot.
 */
stats(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentStats>

/**
 * Register an environment provider under its `kind`.
 * @param provider - provider implementation.
 * @returns a disposer that unregisters this provider; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_EXISTS` when `provider.kind` is already registered.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerProvider(provider: EnvironmentProvider): () => void

/**
 * List registered provider kinds in registration order.
 * @returns registered provider kind identifiers.
 */
listProviders(): readonly EnvironmentProviderKind[]
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)
<!-- END GENERATED cordis-surface -->
