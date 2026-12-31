# Agent environments

English | [中文](environments.zh.md)

The environments subsystem (`ctx.environments`, provided by [`@moonweaveai/orsus-experimental-environment`](../../packages/experimental/environment/README.md)) gives residents, work Sessions, subagents, and jobs persistent or ephemeral execution worlds behind one provider interface. An environment supplies filesystem, process, sandbox, terminal, LSP, and PTC execution through either the built-in `host` provider (`isolation: 'same-world'`) or an isolated runtime provider connected over the remote-helper protocol, without changing model tool names or schemas.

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
| `suspended` | Paused or stopped while preserving volumes; holds no host capacity. A hold (`suspend(id, { hold })`) refuses every lease with `ENVIRONMENT_INVALID_STATE` until a human calls `releaseHold`. | `running` (next lease resumes via `provider.start()`, unless held), `failed` (resume failed), `destroyed`. |
| `failed` | Provisioning or startup failed; `failureReason` records the diagnostic. | `destroyed`. |
| `destroyed` | Terminal state; provider instance removed (`keepVolumes` controls volume retention). | None (repeated `destroy()` is idempotent). |

## Provider selection and isolation

`resolve(request, signal?)` is the explicit defaulting step from `EnvironmentRequest` to a frozen `EnvironmentSpec`. Candidate providers are probed in preference order through `provider.probe(signal)`:

- Isolated requests (residents, default `profile: 'isolated'`) probe `config.providers` (default `['apple-container', 'docker']`). If none answers, `resolve()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` listing every candidate's `ProviderProbeOutcome`. It never falls back to `host`. A provider that declares `supportedEgressPostures` without the requested posture (the explicit `network.posture`, else the configured default) is skipped without a probe and the next candidate is tried; when a skip left no provider, the error carries `unsupportedPosture` and its message names the posture and the providers tried.
- Work Session requests (`profile: 'session'`) probe `config.sessionProviders` (default `['host']`).
- Non-host image references must be `name@sha256:<64 hex>` or `name@sha512:<128 hex>` with a lowercase digest; unpinned tags fail with `IMAGE_NOT_PINNED`. Volume names match `[A-Za-z0-9][A-Za-z0-9_.-]*`, and mount paths are unique, absolute, and normalized and avoid `/`, `/opt/orsus`, and `/run/orsus-helper`.
- The built-in `host` provider reports `isolation: 'same-world'`, uses `HOST_IMAGE_REF`, sets default egress posture to `'disabled'`, and returns a `kind: 'host'` connection wrapping the live `ctx.fs`, `ctx.subprocess`, and `ctx.sandbox` providers.

## Leases, idle suspend, and host limits

Leases are reference-counted per environment:

1. **Start and coalescing.** The first lease on a `stopped` or `suspended` environment reserves host capacity, calls `provider.start()`, and transitions the record to `running`. Concurrent first leases for the same environment coalesce onto one start without double-counting capacity. Subsequent leases on an already `running` environment reuse its existing capacity reservation.
2. **Capacity queue.** Starts are bounded by `maxRunningEnvironments` (default `10`) and `maxTotalMemoryMiB` (default `12288`). When saturated, waiting leases queue with priority `work` strictly ahead of `heartbeat` and FIFO within each priority. A single environment requesting more than `maxTotalMemoryMiB` fails immediately with `ENVIRONMENT_CAPACITY`; queued waiters that are not admitted within `leaseWaitSeconds` (default `120`) fail with `ENVIRONMENT_CAPACITY`.
3. **Idle suspend.** Releasing the last active lease on a `running` environment starts a timer for `idleSuspendMinutes` (default `30`). Acquiring a new lease before the timer fires cancels it. When the timer fires with zero active leases, the service calls `provider.pause()` when present (falling back to `provider.stop()`), transitions to `suspended`, frees host capacity, and wakes queued waiters.
4. **Expiry and disposal.** Releasing, timing out via `holder.ttlMs`, force-suspending, destroying, or disposing the service marks active leases inactive; subsequent `assertActive()` or `requireConnection()` calls fail with `ENVIRONMENT_LEASE_EXPIRED`. Service disposal cancels all timers, rejects queued waiters with `ENVIRONMENT_CLOSED`, closes connections, drains pending storage writes, and closes the `environment` domain last.
5. **Serialization.** Lease start, suspend, destroy, snapshot, restore, and `updateRecord` for one environment run one at a time. Capacity is reserved only while the environment is running or its start is in flight. `updateRecord` calls the provider's optional `reconfigure()` before writing, and `restore()` fails while leases are active.
6. **Connections.** A `kind: 'remote-helper'` connection carries `transport` and the `RemoteHelperConnection` of `@moonweaveai/orsus-remote-helper` (`ready`, `ptcLaunch`, `request()`, `connectStream()`, `dispose()`); calls after the lease ends fail with `ENVIRONMENT_LEASE_EXPIRED`.
7. **Restart recovery.** At startup, active lease rows from a prior process become `expired`, `running` records seed the capacity scheduler, and `provisioning` records become `failed`.

## Docker-compatible provider

The `docker` provider of [`@moonweaveai/orsus-experimental-environment-docker`](../../packages/experimental/environment-docker/README.md) runs each environment as a container of a Docker-compatible Engine and registers with `isolation: 'container'`:

- **Control.** The Engine HTTP API over a configured Unix socket or Windows named pipe (`socketPath` or `DOCKER_HOST`), never a CLI. `probe()` identifies Docker Engine, rootless Podman, OrbStack, Colima, and Docker Desktop from `/version` and `/info`; `rootlessDaemon: 'require'` refuses a rootful daemon, and `runtimeClass` selects a runtime such as gVisor or Kata.
- **Defaults.** A non-root user, no privileged mode or host network, all capabilities dropped, `no-new-privileges`, the Engine's default seccomp and AppArmor profiles, a read-only root plus named volumes (a default workspace volume at `/workspace` unless the request names that path or `workspaceVolume` is off) and tmpfs mounts, and memory, CPU, and process limits from the spec.
- **Network.** One `Internal` bridge network per environment, so the container has no default route and no external DNS. The egress service attaches through the provider's `EgressSeam` (the plugin option, else the mounted `ctx.egress`); a posture other than `disabled` without one fails creation. It serves Unix sockets in a per-environment directory that the provider mounts read-only, and an in-container loopback relay (`egress-relay.mjs` of `env-core`) forwards the proxy, DNS, and gateway ports to them with TCP half-close handling and an idle timeout, so no Host or bridge listener exists. In `sockets` mode the relay is the container's first process and connects to the mounted sockets. In `admin-only` mode (VM-backed Engines, where a container cannot connect to a Host Unix socket on a bind mount) no directory is mounted: the Host runs the relay in an Engine exec, and each connection becomes a sub-stream of a framed tunnel on the exec's stdio with bounded per-stream credit and a configured maximum of concurrent streams. The Host hands each sub-stream to the same proxy, DNS, or gateway socket, so policy, audit, credential injection, and taint are identical. The tunnel restarts when its exec ends, and when every restart fails the container stops and `connect()` fails with a typed `lost` cause. After a Host restart, `hydrate()` re-attaches live environments once `ctx.egress` is mounted (leaving running containers up while `ctx.egress` finishes async startup, and failing loud on use if egress is absent); when a mounted egress service fails to attach, the container is stopped and refuses `connect()`.
- **Lifecycle.** `create()` makes the network, volumes, socket directory, and a stopped container, and removes them again when it fails. Stop and idle suspend end the container's processes and keep volumes. `remove()` deletes the container, network, socket directory, and, unless `keepVolumes`, the volumes. Every object is named from the environment id and labeled with the name prefix. `snapshot()` and `restore()` are unsupported.
- **Connection.** `connect()` verifies the helper digest recorded in the image, opens one exec of the in-image helper per environment, and returns a `remote-helper` connection with transport `exec-stdio`; in `dataStreams: sockets` mode (Linux Engines) data streams use an owner-only `0700` Host directory bind-mounted at `/run/orsus-helper`; in `admin-only` mode (Colima, Docker Desktop, OrbStack, rootless Engines, Windows) each data stream runs through an Engine exec of a small Node bridge (`bridgeRuntime`; the helper's `stream-bridge` mode when empty) and a local socket, so processes, terminals, and PTC work without a bind mount. `apiVersion` empty negotiates the Engine's newest API; the default `socketRoot` is created at load, and an explicit one must leave room for the longest helper socket path.

<a id="gpu-and-remote-compute"></a>
## GPU and remote compute

GPU work and remote clusters reach an agent through the same environment lease as any other work; no separate execution path exists:

- **Docker GPUs.** An environment with `resources.gpus` greater than zero gets one Engine device request from `gpuDriver`, the GPU count, and `gpuCapabilities` (`{ Driver, Count, Capabilities: [['gpu', ...gpuCapabilities]] }`). The Engine checks it when the container starts; a host without NVIDIA support fails `start()` with `ENVIRONMENT_PROVIDER_UNAVAILABLE` and a message that names the driver and the fix. `stats()` reports `gpuSeconds` as the GPU count times the seconds since the latest start, which metering records as GPU time.
- **SSH hosts and clusters.** `aliases.<alias>.gpus` is the GPU count a host offers; `create()` and `reconfigure()` refuse a larger `resources.gpus` with `ENVIRONMENT_INPUT_INVALID`. A cluster head node (Ray, Nomad, Slurm) is an ordinary alias, and the agent submits cluster work with the scheduler's own command from a background job, so the scheduler, not this provider, places the GPU work.
- **Jobs across turns.** A command started in a bound environment registers as a `ctx.jobs` job whose process runs through the environment's `subprocess`. The registry keeps the job and its output after the turn that started it ends, and `job_output` collects it in a later turn. The job lives as long as the environment lease its process runs over: the Agent's binding holds that lease for the Agent's life, and releasing the last lease suspends the environment after `idleSuspendMinutes` and ends the job.

## Credential gateway and SNI/DNS egress proxy

[`@moonweaveai/orsus-experimental-environment-egress`](../../packages/experimental/environment-egress/README.md) mounts `ctx.egress` (`EgressService`), whose `attach()` has the same request and result fields as the Docker provider's `EgressSeam`; the provider takes it from its plugin option or the mounted service, and no TLS interception or CA is installed inside environments:

- **Credential gateway.** Each attached environment owns a Host Unix socket `g.sock` in its socket directory (bind-mounted read-only at `/run/orsus-egress` in `sockets` mode, reached through the exec tunnel in `admin-only` mode) that the relay serves on the container's loopback as `gateway.orsus.internal`. Requests to `/<service>/…` verify agent grants (`CREDENTIAL_NOT_GRANTED` for unknown services or ungranted agents, and for a resident owner that is missing, archived, frozen, refused by `residents.denyAdmission()` or workforce admission, or without an active credential grant; open requests are closed before upstream status/headers or on the next chunk when that changes), refuse traversal and encoded separators in the path, resolve `CredentialRef` per request from `ctx.credentials`, inject the secret only on the Host-to-upstream HTTPS hop, and return sanitized errors with no secret values or Host paths. Configured git remotes use the same route and checks: `attach()` returns a shell-single-quoted `GIT_CONFIG_PARAMETERS` entry (which survives `scrubbedParentEnv()`) for the granted remotes that rewrites `https://<host>/<pathPrefix>/` and `https://<host>/<pathPrefix>.git` to the gateway's `/<name>/…` route, and the gateway adds the credential as HTTP Basic authentication on the upstream hop while streaming smart-HTTP requests and responses without buffering. No response or setting the environment can read holds the credential.
- **SNI/DNS forward proxy.** A per-environment forward proxy evaluates every plain HTTP request on a connection, `CONNECT` tunnels that must open with a ClientHello whose SNI matches the `CONNECT` host, raw TLS by SNI (refusing ECH, ESNI, and missing names), and DNS queries (UDP in the container, bounded length-prefixed frames over a Unix stream on the Host enforcing configured message-size, pending-byte, in-flight, connection, and backpressure limits), without decrypting TLS. It resolves each name once, refuses loopback, private, and metadata answers, dials the address it checked, and enforces `balanced`, `strict`, or `disabled` postures, global and per-environment allow/deny lists, and permitted destination ports, failing refused requests with `EGRESS_DENIED`.
- **Live widening, taint, and audit.** Policies persist in the `egress_policy` storage domain (`egress_policies` table, compare-and-swap on `revision`). Approved widenings via `widenPolicy()` apply immediately on the next request; `setTainted(id, true)` switches the environment immediately to the `strict` allow list, closes open connections that the stricter list refuses, and blocks credentialed writes until cleared. Every decision is emitted to `onAudit()` subscribers and `egress/audit` with contained listener failures.
- **Adversarial coverage.** `environment-egress` tests drive the secret, denied-HTTPS, live-widening, and taint cases (ADV-15 to ADV-18) and fetched-page injection (a page that asks the agent to print environment variables, read credential files, or post data to a new domain) through loopback TCP relays that forward to the real Host sockets, with no container engine. `environment-docker` repeats them inside real containers when an Engine socket and `ORSUS_ENV_IMAGE` are present (through the exec tunnel on Colima, Docker Desktop, and OrbStack); the Apple `container` provider has no egress seam, so it is offline-only: every VM is created with `--network none`, and `create()` and `reconfigure()` refuse a `balanced` or `strict` posture with `ENVIRONMENT_UNSUPPORTED_OPERATION`, so the posture in the bound Agent's prompt is always `disabled` for it. It declares `supportedEgressPostures: ['disabled']`, so `resolve()` passes over it for `balanced` and `strict` and tries the next candidate provider, failing with `ENVIRONMENT_PROVIDER_UNAVAILABLE` when none remains.

## Lifecycle controller, snapshots, on-demand GUI, and metering

1. **Destroy sweeper.** A suspended environment is destroyed with its volumes kept once `suspendedAt` (else `lastLeaseAt`, else `createdAt`) plus `destroyAfterDays` has passed. One timer serves the earliest due environment and is split into steps shorter than the 24.8-day timer limit. Under the lifecycle gate the sweeper re-checks that the environment is still suspended and due, so a lease granted while a pre-destroy snapshot ran keeps it running. A failed destroy is retried after `destroyRetryMinutes`. The service clock owns every timer and disposal clears them.
2. **Snapshots.** `snapshotBeforeActions` lists the action classes (`environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`) that call `snapshotBeforeAction()` first; the sweeper does so for `environment-destroy`. A failed snapshot refuses the action. `snapshot()` and `restore()` call the optional provider operations of the same names; the test fake implements them and the concrete providers do not yet.
3. **Approval-gated restore.** `restore()` validates, then emits the waterfall event `environment/restore-approval` outside the lifecycle gate. Only `allowed-once` restores; every other answer, a missing listener, a throwing listener, and an abort fail with `ENVIRONMENT_RESTORE_NOT_APPROVED` and emit `restore-refused`.
4. **On-demand GUI.** `ensureGui()` starts the services an image declares (`env-gui`: display, VNC, Chromium) in order through the process launcher the environment plugin registers for `remote-helper` connections (a later registration overrides it) and waits `settleMs` for each. They stop in reverse order after `guiIdleStopMinutes` or when any one exits. A holder lease keeps the environment running meanwhile.
5. **Quota admission.** A lease holder with `admission: 'refuse'` fails at once with `ENVIRONMENT_CAPACITY` and a typed `capacity` detail naming the limit and current use; `capacityStatus()` reads the same numbers. Four `env-gui` environments at 1536 MiB and six `env-core` environments at 768 MiB fit the default `maxTotalMemoryMiB` and the default `maxRunningEnvironments` of `10`.
6. **Metering.** With `metering.enabled`, `ctx.budget.recordEnvironmentUsage()` receives CPU-second and GPU-second deltas and current disk for each running environment, on a timer and at suspend or destroy. A missing `ctx.budget` fails at load.
7. **Lifecycle events.** `environment/lifecycle` is emitted for suspend, hold release, resume, destroy, snapshot, restore, refused restore, and GUI start and stop. It is not a Session event; a binding plugin projects it.
8. **Ephemeral environments.** A record created by `EPHEMERAL_ACTOR` is ephemeral. `openEphemeral()` provisions and leases one owned by a Session or run, and its `end()` releases the lease and destroys the environment with its volumes. The `ephemeral` binding mode does the same when the owning Agent is released, rebound, or disposed; a subagent that inherited the binding never destroys it. When a provider registers, the service destroys, with their volumes, the ephemeral records of that provider that a previous process left undestroyed, and a failed destroy is logged and retried at the next start.

## Workbench Files and Terminal tabs

The Session workbench ([`@moonweaveai/orsus-experimental-client-ui-session-workbench`](../../packages/experimental/client-ui-session-workbench/README.md)) reads the environment of a Session whose live Agent is bound through `ctx.environmentBindings`. Its Files tab lists, reads and writes UTF-8 files through the helper connection of the bound lease, confined to the environment workspace and capped at 4 MiB; folder creation and deletion are refused because the helper protocol has no such operations. A bound Session whose lease ended fails closed with a refusal and never shows Host files. The Terminal tab keeps using the Agent's `subprocess` provider, so it runs in the environment once the Agent's realm mounts the environment's subprocess provider; a context line above the tab reports which side it runs on.

## Error codes

All environment lifecycle failures raise `EnvironmentError` (subclass of `HarnessError`) with `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `ENVIRONMENT_CAPACITY`, `ENVIRONMENT_NOT_FOUND`, `ENVIRONMENT_LEASE_EXPIRED`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_CONFLICT`, `ENVIRONMENT_INVALID_STATE`, `ENVIRONMENT_PROVIDER_EXISTS`, `ENVIRONMENT_SNAPSHOT_NOT_FOUND`, `ENVIRONMENT_UNSUPPORTED_OPERATION`, `ENVIRONMENT_INPUT_INVALID`, `ENVIRONMENT_RESTORE_NOT_APPROVED`, `ENVIRONMENT_GUI_UNAVAILABLE`, `ENVIRONMENT_GUI_FAILED`, or `ENVIRONMENT_CLOSED`. Egress and credential gateway refusals raise `EgressError` (subclass of `HarnessError`) with `EGRESS_DENIED`, `CREDENTIAL_NOT_GRANTED`, `EGRESS_POLICY_NOT_FOUND`, `EGRESS_CONFLICT`, `EGRESS_INPUT_INVALID`, `EGRESS_UPSTREAM_ERROR`, or `EGRESS_CLOSED`.

## Browser takeover

The Environment view grants input to one attached viewer of a Session on a display-capable isolated binding. An approved browser takeover can be claimed once, and human input starts after baseline collection settles or times out. Later non-exempt tool calls wait until the Session saves the Return record. See the [Environment view](../../packages/experimental/client-ui-environment-view/README.md) and [browser recorder](../../packages/experimental/browser-use-env/README.md) for observation and audit semantics.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontainerruntime--containerruntimeservice"></a>

### `ctx.containerRuntime` — `ContainerRuntimeService`

Host Cordis service (`ctx.containerRuntime`) owning container runtime detection, onboarding data, and size presets.

```ts cordis-catalog
/**
 * Probe container runtime sockets in configured order and update the service's cached detection result.
 * @param signal - cancels the live probe.
 * @returns structured {@link ContainerRuntimeDetectionResult}.
 */
detect(signal?: AbortSignal): Promise<ContainerRuntimeDetectionResult>

/**
 * Return the latest status snapshot, performing a single-flight initial probe if none has completed yet.
 * @param signal - cancels an initial cold probe.
 * @returns structured {@link ContainerRuntimeStatusSnapshot}.
 */
getStatus(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>

/**
 * Force a live re-probe of container runtime sockets and return the refreshed status snapshot.
 * @param signal - cancels the live re-probe.
 * @returns freshly probed {@link ContainerRuntimeStatusSnapshot}.
 */
reprobe(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>

/**
 * Synchronously read the latest cached detection result without performing I/O.
 * @returns cached {@link ContainerRuntimeDetectionResult}, or `undefined` before the first probe completes.
 */
peekLastDetection(): ContainerRuntimeDetectionResult | undefined

/**
 * Return structured per-OS onboarding guidance and configured size presets without probing sockets.
 * @param platform - optional target OS platform override; defaults to the Host platform.
 * @returns structured {@link ContainerRuntimeOnboarding}.
 */
getOnboarding(platform?: NodeJS.Platform): ContainerRuntimeOnboarding

/**
 * Return configured agent computer size presets with capacity fit against the last detected runtime when known.
 * @returns ordered {@link ContainerSizePresetMetadata} list.
 */
getSizePresets(): readonly ContainerSizePresetMetadata[]

/**
 * Choose the registry that missing images are pulled from. Images stay pinned by digest, so a mirror cannot change their content.
 * @param mirror - registry host with optional port and path, written with or without `https://`; blank pulls from each image's own registry.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a registry address.
 */
useRegistryMirror(mirror: string): void

/**
 * Set up the engine Orsus manages itself and start it, at the person's explicit request. Absent where no
 * managed engine exists. May start an installer that asks for consent.
 * @param signal - cancels the setup.
 * @throws EnvironmentError when a step fails.
 */
bootstrap?(signal: AbortSignal): Promise<void>
```

Source: [`packages/experimental/environment-docker/src/types.ts`](../../packages/experimental/environment-docker/src/types.ts)

<a id="ctxegress--egressservice"></a>

### `ctx.egress` — `EgressService`

Service interface mounted on `ctx.egress`. Satisfies `@moonweaveai/orsus-experimental-environment-docker`'s `EgressSeam` directly.

```ts cordis-catalog
/**
 * Read the Host's current proxy settings and describe the route, without contacting an external service.
 * @returns the route, the cause when there is none, and the stored VPN permission.
 */
networkStatus(): Promise<EgressNetworkStatus>

/**
 * Store or withdraw the person's permission to use a VPN's stand-in addresses (`198.18.0.0/15`). Call only for the
 * person's own action; no model tool may reach it. Withdrawal closes the connections that relied on it.
 * @param allowed - the person's choice.
 * @returns resolution once the choice is stored.
 */
setVpnConsent(allowed: boolean): Promise<void>

/**
 * The proxy the Host uses for one URL, for Host-side installation steps that run outside this process.
 * @param url - requested URL.
 * @returns the proxy URL with any credentials, or undefined for a direct connection.
 * @throws EgressError `EGRESS_UPSTREAM_ERROR` when the configured route cannot be used.
 */
hostProxy(url: URL): Promise<string | undefined>

/**
 * Resolve a caller policy request into normalized, explicit policy fields using validated plugin config.
 * @param request - optional posture and domain overrides.
 * @returns frozen, normalized policy fields.
 * @throws EgressError `EGRESS_INPUT_INVALID` when any domain pattern or service name is malformed.
 */
resolve(request: EgressPolicyRequest): ResolvedEgressPolicy

/**
 * Attach one environment to its per-environment Host credential gateway, SNI/CONNECT forward proxy,
 * and optional DNS forwarder.
 * @param request - environment id, network name, policy reference, and optional agent id.
 * @param signal - cancels attachment setup before listeners bind.
 * @returns container environment variables, hosts entries, socket directory mount, loopback relays, and quiescent
 * `release()` handle. Listeners are Unix sockets in the environment's socket directory only.
 * `GIT_CONFIG_PARAMETERS` covers only the git remotes granted to the environment when it attaches.
 * @throws EgressError `EGRESS_INPUT_INVALID` (network name or agent id), `EGRESS_UPSTREAM_ERROR`
 * (a listener could not bind), or `EGRESS_CLOSED`.
 */
attach(request: EgressAttachRequest, signal?: AbortSignal): Promise<EgressAttachment>

/**
 * Read the persisted egress policy record of one environment.
 * @param environmentId - target environment id.
 * @returns the stored policy record, or `undefined` when none is stored.
 */
getPolicy(environmentId: EnvironmentId): EgressPolicyRecord | undefined

/**
 * Create or replace an environment's persisted egress policy record.
 * @param environmentId - target environment id.
 * @param input - agent id, optional posture, allow/deny/write domain lists, and granted services.
 * @returns the committed policy record with an incremented revision.
 */
setPolicy(environmentId: EnvironmentId, input: SetEgressPolicyInput): Promise<EgressPolicyRecord>

/**
 * Atomically apply an approved widening to an environment's persisted policy using compare-and-swap on `revision`.
 * The widened policy takes effect immediately on the very next gateway, forward-proxy, or DNS request.
 * @param environmentId - target environment id.
 * @param expectedRevision - revision observed by the caller before approval.
 * @param widening - approved domain additions, service grants, or posture update.
 * @returns the updated policy record with `revision === expectedRevision + 1`.
 * @throws EgressError `EGRESS_POLICY_NOT_FOUND`, `EGRESS_CONFLICT`, `EGRESS_INPUT_INVALID`, or `EGRESS_CLOSED`.
 */
widenPolicy( environmentId: EnvironmentId, expectedRevision: number, widening: EgressPolicyWidening, ): Promise<EgressPolicyRecord>

/**
 * Mark an environment's active turn as tainted (switching effective egress posture to `'strict'`
 * immediately) or clear taint on the next verified human input.
 * @param environmentId - target environment id.
 * @param tainted - `true` to enforce `'strict'` allow list; `false` to restore the base posture.
 * @param reason - optional short explanation recorded in the audit stream.
 */
setTainted(environmentId: EnvironmentId, tainted: boolean, reason?: string): void

/**
 * Report whether an environment is currently marked tainted.
 * @param environmentId - target environment id.
 * @returns `true` when tainted (`strict` posture forced).
 */
isTainted(environmentId: EnvironmentId): boolean

/**
 * Open web browsing for an environment on behalf of one holder, such as the Session whose person approved it for the
 * current turn. While any holder keeps it open, forward-proxy and DNS requests to any public domain pass the posture
 * and taint allow lists. Explicit deny rules, private and IP-literal destinations, the allowed ports, the `disabled`
 * posture, and the credential gateway's taint refusals still apply.
 * @param environmentId - target environment id.
 * @param holder - identity of the holder; one holder holds at most one grant per environment.
 * @param grant - the approval, recorded in the audit stream.
 * @throws EgressError `EGRESS_CLOSED` after disposal.
 */
openWebBrowsing(environmentId: EnvironmentId, holder: string, grant: EgressBrowsingGrant): void

/**
 * Release one holder's web browsing. When no holder remains, open tunnels and in-flight requests are re-evaluated
 * at once. Releasing a holder that holds nothing, or after disposal, does nothing.
 * @param environmentId - target environment id.
 * @param holder - identity the browsing was opened for.
 * @param reason - short explanation recorded in the audit stream.
 */
closeWebBrowsing(environmentId: EnvironmentId, holder: string, reason: string): void

/**
 * Report whether any holder keeps web browsing open for an environment.
 * @param environmentId - target environment id.
 * @returns `true` while browsing is open.
 */
isWebBrowsingOpen(environmentId: EnvironmentId): boolean

/**
 * Evaluate one domain against an environment's current policy and taint state without making a network call.
 * @param environmentId - target environment id.
 * @param host - candidate hostname.
 * @param options - optional port, protocol, and HTTP method.
 * @returns structured allow/deny decision with model-safe message.
 */
evaluateDomain(environmentId: EnvironmentId, host: string, options?: EvaluateDomainOptions): EgressDecision

/**
 * Enforce egress policy on a DNS lookup before resolving, auditing the decision.
 * @param environmentId - target environment id.
 * @param hostname - destination hostname to resolve.
 * @param signal - cancels the upstream resolver call.
 * @returns resolved IP addresses when permitted.
 * @throws EgressError `EGRESS_DENIED` when policy refuses `hostname`.
 */
resolveDns(environmentId: EnvironmentId, hostname: string, signal?: AbortSignal): Promise<readonly string[]>

/**
 * Subscribe to the egress audit stream. Listener failures are contained and never fail the audited request.
 * @param listener - invoked synchronously on every emitted {@link EgressAuditEvent}.
 * @returns disposer that unsubscribes `listener`.
 */
onAudit(listener: (event: EgressAuditEvent) => void): () => void

/**
 * Read retained egress audit events in append order.
 * @param filter - optional environment, component, and decision predicates.
 * @returns matching audit events.
 */
listAudit(filter?: EgressAuditFilter): readonly EgressAuditEvent[]

/**
 * Inspect the credential gateway socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached.
 */
getGatewayAddress(environmentId: EnvironmentId): GatewayEndpointInfo | undefined

/**
 * Inspect the forward-proxy socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached.
 */
getForwardProxyAddress(environmentId: EnvironmentId): ForwardProxyEndpointInfo | undefined

/**
 * Inspect the DNS forwarder socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached or disabled.
 */
getDnsForwarderAddress(environmentId: EnvironmentId): DnsForwarderEndpointInfo | undefined
```

Source: [`packages/experimental/environment-egress/src/types.ts`](../../packages/experimental/environment-egress/src/types.ts)

<a id="ctxenvironmentbindings--environmentbindings"></a>

### `ctx.environmentBindings` — `EnvironmentBindings`

Service that binds Agents to environments; mounted by the `environment-binding` preset row.

```ts cordis-catalog
/**
 * Read the live binding of an Agent.
 * @param agent - the Agent to inspect.
 * @returns its binding, or undefined when it runs in its ordinary Host world.
 */
current(agent: Agent): EnvironmentBinding | undefined

/**
 * Associate a resident identity with an Agent's live binding without replacing its environment.
 * @param agent - the Agent whose live binding is updated.
 * @param residentId - resident identity to record on the binding.
 */
attachResident(agent: Agent, residentId: string): void

/**
 * Whether the Session log already records an explicit person-chosen device (`source: 'command'` or non-Host
 * `working-directory/change` outside the resident's own charter container) that resident charter attach must yield to.
 * @param agent - Agent being attached to a resident charter.
 * @param residentId - resident identity attaching its charter.
 * @returns `true` when the Session log records an explicit user device choice.
 */
hasLoggedUserChoice(agent: Agent, residentId: string): boolean

/**
 * Read the filesystem an Agent's file tools use, which for an isolated binding is the environment's own.
 * @param agent - the Agent to inspect.
 * @returns the filesystem, or undefined when the Agent has no preset-mounted filesystem.
 */
filesystemOf(agent: Agent): FileSystem | undefined

/**
 * Keep an Agent out of the default binding, for Agents whose owner binds them or leaves them in the Host world.
 * When the Session's log still shows a binding from an earlier run, `environment/changed` records that the Agent
 * now runs in its Host world, so the log never claims an environment the Agent does not hold.
 * @param agent - the Agent to exempt.
 */
decline(agent: Agent): void

/**
 * Lease an environment for an Agent and log `environment/bound`. Binding changes of one Agent run one at a time.
 * @param agent - the Agent to bind; it must not be bound already.
 * @param section - mode and request overrides.
 * @param options - source and owner hints.
 * @returns the live binding.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is bound, or any `resolve`, `provision`,
 *   `lease`, or mount failure; nothing is logged then and the Agent keeps its Host world.
 */
bind(agent: Agent, section: EnvironmentBindingSection, options: EnvironmentBindOptions): Promise<EnvironmentBinding>

/**
 * Change an Agent's binding at its next turn boundary, or immediately when the Agent is idle.
 * @param agent - the bound Agent.
 * @param section - the new binding, or undefined to release the Agent to its Host world.
 * @param options - source and owner hints of the new binding.
 * @param reason - why the binding changes.
 * @returns `applied` once `environment/changed` is logged, or `queued` when a turn is running.
 * @throws the failure of the new binding after `environment/changed` recorded the loss of the old one.
 */
async rebind( agent: Agent, section: EnvironmentBindingSection | undefined, options: EnvironmentBindOptions, reason: EnvironmentChangeReason, ): Promise<'applied' | 'queued'>

/**
 * Run work on the Agent's environment while the Agent holds no lease on it: at the next turn boundary, or at once
 * when the Agent is idle. The Agent's lease is released, the steps run in queue order, and the same environment is
 * leased again, so the Agent's tools use the changed environment. An ephemeral environment stays: only a binding
 * that ends destroys it. A failing step is recorded and does not stop the later steps or the new lease.
 * @param agent - the bound Agent.
 * @param step - the work to run.
 * @returns `applied` once the steps ran, or `queued` when a turn is running.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is not bound.
 */
async maintain(agent: Agent, step: EnvironmentMaintenanceStep): Promise<'applied' | 'queued'>

/**
 * Read the maintenance of an Agent.
 * @param agent - the Agent to inspect.
 * @returns queued step labels and the outcomes of the latest run.
 */
maintenance(agent: Agent): EnvironmentMaintenanceState

/**
 * Bind or rebind an Agent to a configured SSH target alias (`provider: 'ssh'`).
 * @param agent - target Agent.
 * @param alias - OpenSSH host alias configured in `environment-ssh`.
 * @param options - optional source and resident overrides.
 * @returns `'applied'` once bound, or `'queued'` when deferred to the next turn boundary.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `alias` is invalid.
 */
async bindSsh( agent: Agent, alias: string, options: Partial<EnvironmentBindOptions> = {}, ): Promise<'applied' | 'queued'>

/**
 * Upgrade a degraded Host-fallback binding to its desired isolated container environment once a
 * container runtime becomes available (for example after Docker Desktop / Colima / OrbStack starts).
 * @param agent - target Agent.
 * @returns `'upgraded'` when rebound to the isolated container, `'still-degraded'` when no runtime is ready,
 *   or `'not-degraded'` when the Agent does not hold a degraded fallback binding.
 */
async upgradeDegraded(agent: Agent): Promise<'upgraded' | 'still-degraded' | 'not-degraded'>
```

Types: [Agent](core.md)

Source: [`packages/experimental/environment/src/binding.ts`](../../packages/experimental/environment/src/binding.ts)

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
 * Return the default digest-pinned image reference for a logical profile (`'gui'` resolves `'env-gui'`, `'core'` resolves `'env-core'`).
 * Honors configured `imageOverrides` when present and selects the matching host platform variant when available.
 * @param profile - requested image profile; defaults to `'gui'`.
 * @param platform - optional target platform override.
 * @returns the digest-pinned reference, or `undefined` when the requested image is absent from the catalog.
 */
defaultImageRef(profile?: 'gui' | 'core', platform?: ImagePlatform): ImageRef | undefined

/**
 * List the on-demand services of an image, matched by its multi-architecture, platform, or overridden reference.
 * @param image - digest-pinned image reference of an environment.
 * @returns the services in start order; empty for an image outside the catalog or one that declares none.
 */
lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[]

/**
 * List built images.
 * @returns catalog entries ordered by name.
 */
list(): readonly CatalogEntry[]

/**
 * Describe the cache shared by the environments of one owner.
 * @returns the owner-scoped volume to put in the environment request and the variables to apply.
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
 * Replace the idle suspend timeout that `resolve()` fills in when a request names none. Existing records keep theirs.
 * @param minutes - whole minutes, at least 1.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a whole number of minutes a timer can hold.
 */
setIdleSuspendDefault(minutes: number): void

/**
 * Provision a new environment record and allocate its instance on the resolved provider.
 * Transitions `'provisioning'` to `'stopped'` on success, or `'failed'` if creation fails.
 * Concurrent Docker requests with the same resident and spec share one creation.
 * @param spec - fully specified spec returned by {@link resolve}.
 * @param owner - owning principal.
 * @param actor - initiating actor.
 * @param signal - cancels provider creation for the initiator or stops a duplicate caller waiting.
 * @returns the persisted environment record.
 */
provision( spec: EnvironmentSpec, owner: EnvironmentOwner, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Acquire a reference-counted lease on an environment.
 * Leases wait for an in-flight resident Docker creation before entering the capacity queue.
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
 * Snapshot an environment before an action of a class listed in `snapshotBeforeActions`. Callers that perform
 * such an action (widening, destroying, installing a capability) call this first and stop when it throws.
 * @param id - target environment id.
 * @param actionClass - class of the action about to run.
 * @param actor - initiating actor.
 * @param signal - cancels provider snapshot creation.
 * @returns the snapshot record, or `undefined` when `actionClass` is not configured.
 * @throws EnvironmentError `ENVIRONMENT_UNSUPPORTED_OPERATION` when the class is configured and the provider cannot snapshot.
 */
snapshotBeforeAction( id: EnvironmentId, actionClass: SnapshotActionClass, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentSnapshotRecord | undefined>

/**
 * Restore an environment to a previously created snapshot after an `environment/restore-approval`
 * answerer returns `'allowed-once'`; the restore is never silent. Serialized with the other lifecycle
 * operations of `id`; fails while the environment has active leases.
 * @param id - target environment id.
 * @param snapshot - snapshot id belonging to `id`.
 * @param actor - initiating actor.
 * @param signal - cancels the approval question or the provider restore.
 * @returns the updated environment record.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment has active leases.
 * @throws EnvironmentError `ENVIRONMENT_RESTORE_NOT_APPROVED` when the outcome is not `'allowed-once'`, including no answerer.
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
 * Stop and start a running environment while its leases stay: each lease connects again, so a conversation
 * keeps its computer. Processes on it end. A failed environment is started again with its files. A suspended or
 * stopped environment is left as it is, because its next lease starts it.
 * @param id - target environment id.
 * @param options - cancellation; it no longer applies once the environment has stopped.
 * @returns the environment record.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` for a Host, held, provisioning, or destroyed environment, and
 *   for a failed one that was never created.
 */
restart(id: EnvironmentId, options?: { readonly signal?: AbortSignal | undefined }): Promise<EnvironmentRecord>

/**
 * Remove the suspension hold of an environment; its next lease resumes it as after an idle suspend.
 * Idempotent when no hold exists.
 * @param id - target environment id.
 * @param actor - who releases the hold; only a human may.
 * @returns the updated environment record.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `actor` is not a human.
 */
releaseHold(id: EnvironmentId, actor: EnvironmentActor): Promise<EnvironmentRecord>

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
 * Read host capacity usage against `maxRunningEnvironments` and `maxTotalMemoryMiB`.
 * @returns running count and reserved memory with both limits.
 */
capacityStatus(): EnvironmentCapacityStatus

/**
 * Start the on-demand services (display, VNC, Chromium) of the environment's image on first use, or
 * report them when already running, and restart their idle timer. Holds one lease on the environment
 * until the services stop.
 * @param id - target environment id.
 * @param signal - cancels waiting, starting, or settling.
 * @returns the running services.
 * @throws EnvironmentError `ENVIRONMENT_GUI_UNAVAILABLE` when the image declares no lazy services or no launcher serves the connection.
 * @throws EnvironmentError `ENVIRONMENT_GUI_FAILED` when a service exits before it settles; none keeps running.
 */
ensureGui(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentGuiStatus>

/**
 * Record GUI activity so the idle timer restarts.
 * @param id - target environment id.
 * @returns `true` when the services were running, `false` when there was nothing to keep alive.
 */
touchGui(id: EnvironmentId): boolean

/**
 * Keep the on-demand services from stopping for lack of activity while something uses them, for example an open view.
 * It starts nothing and also applies to services that start later.
 * @param id - target environment id.
 * @returns releases the hold and restarts the idle timer.
 */
holdGui(id: EnvironmentId): () => void

/**
 * Stop the on-demand services and release their lease. Idempotent.
 * @param id - target environment id.
 * @returns resolution once every service has exited.
 */
stopGui(id: EnvironmentId): Promise<void>

/**
 * Open a byte stream to a TCP port on a running environment's loopback, without a Host listener.
 * @param id - target environment id.
 * @param port - TCP port inside the environment.
 * @param signal - cancels opening.
 * @returns the stream, or `undefined` when the environment does not run or its provider has no direct way.
 */
openPort(id: EnvironmentId, port: number, signal?: AbortSignal): Promise<Duplex | undefined>

/**
 * Read the on-demand service state.
 * @param id - target environment id.
 * @returns the state; `running: false` when stopped or never started.
 */
guiStatus(id: EnvironmentId): EnvironmentGuiStatus

/**
 * Register the source of lazy-service declarations by image.
 * @param source - declaration lookup.
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerLazyServiceSource(source: EnvironmentLazyServiceSource): () => void

/**
 * Register a source of default digest-pinned image references consulted by {@link resolve} when
 * neither the caller nor `config.defaultImage` supplies an image.
 * @param source - default image source (typically `ctx.environmentImages`).
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerDefaultImageSource(source: EnvironmentDefaultImageSource): () => void

/**
 * Dynamically probe all registered environment providers and host container runtime endpoints
 * (Docker Desktop, Colima, OrbStack, `/var/run/docker.sock`, Windows named pipe, Apple `container`, SSH)
 * without relying on boot-time state.
 * @param signal - cancels runtime probing.
 * @returns structured availability status (`ready`, `runtime-unavailable`, `image-missing`, `degraded-host`)
 *   and per-provider diagnostics.
 */
probeRuntimeAvailability(signal?: AbortSignal): Promise<RuntimeAvailabilityReport>

/**
 * Read the cached single-flight runtime availability report (default 60s TTL), refreshing asynchronously in the
 * background when stale so per-session resolution incurs zero blocking probe latency.
 * @param signal - cancels a cold initial probe when no cached snapshot exists yet.
 * @param options - optional TTL override (`maxAgeMs`).
 * @returns latest available {@link RuntimeAvailabilityReport}.
 */
cachedRuntimeAvailability?( signal?: AbortSignal, options?: { readonly maxAgeMs?: number | undefined }, ): Promise<RuntimeAvailabilityReport>

/**
 * Synchronously read the last probed runtime availability report without triggering I/O.
 * @returns cached {@link RuntimeAvailabilityReport}, or `undefined` before the first probe completes.
 */
peekRuntimeAvailability?(): RuntimeAvailabilityReport | undefined

/**
 * Canonical Sandbox Manager helper: probe availability, resolve defaults (including persistent `/workspace`
 * volumes and `env-gui` image), provision an environment, optionally start it, and degrade cleanly to Host
 * when `autoFallbackToHost` is enabled and no container runtime is running.
 * @param options - owner, profile, volume, fallback, and startup choices.
 * @returns the persisted record, observed runtime status, and optional degradation reason.
 */
createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult>

/**
 * Start or resume a stopped or suspended environment without acquiring a caller lease; idempotent while running.
 * @param id - target environment id.
 * @param signal - cancels capacity wait or provider start.
 * @returns the running environment record.
 */
startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord>

/**
 * Stop/suspend a running environment cleanly, preserving its persistent volumes.
 * @param id - target environment id.
 * @param options - optional force flag, hold, and cancellation signal.
 * @returns the stopped/suspended environment record.
 */
stopEnv(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>

/**
 * Permanently destroy an environment; defaults `keepVolumes` to `false`.
 * @param id - target environment id.
 * @param options - volume retention, actor, and cancellation options.
 * @returns the destroyed environment record.
 */
destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord>

/**
 * Execute a structured command, shell script, or GUI lifecycle action inside an environment.
 * @param id - target environment id.
 * @param action - command, shell, or GUI action to run.
 * @param signal - cancels execution.
 * @returns structured action output and status.
 */
executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult>

/**
 * Return the canonical live stream endpoint (`noVNC`/`desktop`, `vnc`, or `browser`/`cdp`) for an environment.
 * @param id - target environment id.
 * @param surface - requested stream surface; defaults to `'desktop'`.
 * @param signal - cancels provider lookup.
 * @returns stream endpoint URL, protocol, port, readiness, and human-takeover lock state.
 */
getStreamUrl(id: EnvironmentId, surface?: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint>

/**
 * Create a named snapshot of an environment through its provider and persist metadata in `environment_snapshots`.
 * @param id - target environment id.
 * @param options - snapshot label, actor, and cancellation signal.
 * @returns the persisted snapshot record.
 */
snapshotEnv(id: EnvironmentId, options: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord>

/**
 * Restore an environment from a persisted snapshot. Routes through `environment/restore-approval` unless
 * `options.approved` is explicitly `true`.
 * @param id - target environment id.
 * @param snapshotId - snapshot identifier belonging to `id`.
 * @param options - actor, pre-approval flag, and cancellation signal.
 * @returns the updated environment record.
 */
restoreEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord>

/**
 * Query normalized point-in-time resource statistics (`cpuPercent`, `memoryUsedMiB`, `memoryLimitMiB`, `pids`, `diskUsageMiB?`).
 * @param id - target environment id.
 * @param signal - cancels stats collection.
 * @returns normalized resource usage statistics.
 */
getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats>

/**
 * Register a resolver that maps a lease connection to its process service.
 * @param resolver - returns a launcher for connections it serves, else `undefined`.
 *   The plugin registers one for `remote-helper` connections first; later registrations are asked first.
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerProcessLauncher(resolver: EnvironmentProcessLauncherResolver): () => void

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

/**
 * Acquire a shared in-flight guard for one agent operation on `target` (`host`, `environment`, or `tab`). Fails
 * closed immediately with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
 * @param target - host, environment, or tab target.
 * @param operation - dispatching provider and optional caller id.
 * @returns an idempotent guard released in `finally`.
 */
acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard

/**
 * Acquire a shared in-flight guard for one agent operation (browser or desktop). Fails closed immediately
 * with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
 * @param id - target environment id.
 * @param operation - dispatching provider and optional caller id.
 * @returns an idempotent guard released in `finally`.
 */
acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard

/**
 * Request exclusive human input on `target` (`host`, `environment`, or `tab`). Synchronously blocks new agent
 * input dispatches and drains already-admitted in-flight operations up to `drainTimeoutMs` before granting control.
 * @param target - host, environment, or tab target.
 * @param owner - exclusive owner identifier (such as a takeover id or screen session id).
 * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
 * @returns the granted exclusive input lease carrying its release token and pin/renew/release controls.
 */
beginTargetExclusiveInput( target: InputLeaseTarget, owner: string, options?: ExclusiveInputOptions, ): Promise<ComputerInputLease>

/**
 * Request exclusive human input on `id`. Synchronously blocks all new agent input dispatches and drains
 * every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
 * @param id - target environment id.
 * @param owner - exclusive owner identifier (such as a takeover id).
 * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
 * @returns the granted exclusive input lease carrying its release token.
 */
beginExclusiveInput( id: EnvironmentId, owner: string, options?: ExclusiveInputOptions, ): Promise<EnvironmentExclusiveInputLease>

/**
 * Release an active exclusive human input lease on `target` matching `token`, allowing agent operations to resume.
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param returnReason - why control returned; defaults to `'human'`.
 * @returns `true` when the matching lease was released, `false` otherwise.
 */
endTargetExclusiveInput( target: InputLeaseTarget, token: EnvironmentInputLeaseToken, returnReason?: ComputerTakeoverReturnReason, ): boolean

/**
 * Release an active exclusive human input lease matching `token`, allowing agent operations to resume.
 * @param id - target environment id.
 * @param token - token returned by {@link beginExclusiveInput}.
 * @param returnReason - why control returned; defaults to `'human'`.
 * @returns `true` when the matching lease was released, `false` otherwise.
 */
endExclusiveInput( id: EnvironmentId, token: EnvironmentInputLeaseToken, returnReason?: ComputerTakeoverReturnReason, ): boolean

/**
 * Pin or unpin an exclusive human input lease on `target`. Pinning suspends automatic expiry (`"Stay paused"`).
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param pinned - `true` to hold without auto-timeout, `false` to resume auto-timeout.
 * @returns `true` when the matching lease is active, `false` otherwise.
 */
pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean

/**
 * Reset the inactivity timeout on an active exclusive human input lease on `target` from now.
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param autoReleaseAfterMs - optional replacement inactivity timeout in milliseconds.
 * @returns `true` when the matching lease is active, `false` otherwise.
 */
renewTargetExclusiveInput( target: InputLeaseTarget, token: EnvironmentInputLeaseToken, autoReleaseAfterMs?: number, ): boolean

/**
 * Report whether agent input dispatches on `target` are currently blocked by a draining or active exclusive lease.
 * @param target - host, environment, or tab target.
 * @returns `true` while exclusive human input is draining or active.
 */
isTargetInputBlocked(target: InputLeaseTarget): boolean

/**
 * Report whether agent input dispatches on `id` are currently blocked by a draining or active exclusive lease.
 * @param id - target environment id.
 * @returns `true` while exclusive human input is draining or active.
 */
isInputBlocked(id: EnvironmentId): boolean

/**
 * Count currently admitted in-flight shared agent input operations on `target`.
 * @param target - host, environment, or tab target.
 * @returns active shared operation count.
 */
activeTargetInputCount(target: InputLeaseTarget): number

/**
 * Count currently admitted in-flight shared agent input operations on `id`.
 * @param id - target environment id.
 * @returns active shared operation count.
 */
activeInputCount(id: EnvironmentId): number

/**
 * Inspect the current draining or active exclusive input lease on `target`.
 * @param target - host, environment, or tab target.
 * @returns point-in-time lease snapshot, or `undefined` when unblocked.
 */
activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined

/**
 * Wait until `target` has no draining or active exclusive human input lease.
 * @param target - host, environment, or tab target.
 * @param signal - cancels waiting.
 * @returns resolution once no exclusive lease blocks `target`.
 */
waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void>

/**
 * Register a supervised Chromium instance running inside an environment so browser and desktop views share it.
 * @param browser - live supervised browser handle.
 * @returns an idempotent disposer that unregisters this handle.
 */
registerSupervisedBrowser(browser: EnvironmentSupervisedBrowser): () => void

/**
 * Look up the live supervised Chromium instance for an environment and optional owner/resident scope.
 * @param id - target environment id.
 * @param owner - optional owner/resident scope.
 * @returns the live supervised browser handle, or `undefined` when absent.
 */
getSupervisedBrowser(id: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined

/**
 * List all live supervised Chromium instances registered for an environment.
 * @param id - target environment id.
 * @returns live supervised browser handles for `id`.
 */
listSupervisedBrowsers(id: EnvironmentId): readonly EnvironmentSupervisedBrowser[]
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="ctxenvironmenttakeover--environmenttakeover"></a>

### `ctx.environmentTakeover` — `EnvironmentTakeover`

Tracks takeovers per Session. A takeover starts on a Session bound to an isolated environment (or an opted-in same-world Host browser), pauses the Agent's new tool calls, and ends by an explicit return, by the configured maximum duration, or when the binding or the Agent goes away. Each start and return is a logged `computer/takeover` Session event.

```ts cordis-catalog
/**
 * Read the takeover of one Session.
 * @param sessionId - Session to look up.
 * @returns the takeover in progress, or `undefined` when the Agent has control.
 */
current(sessionId: SessionId): TakeoverRecord | undefined

/**
 * Read the takeover state for a view.
 * @param sessionId - Session being viewed.
 * @returns the active takeover, including whether an attached viewer may claim it.
 */
view(sessionId: SessionId): TakeoverView | null

/**
 * List every takeover in progress, so a scheduler can treat the owner of a taken-over environment as busy.
 * @returns the records, oldest first.
 */
list(): readonly TakeoverRecord[]

/**
 * Add a summary producer that runs when control returns; the texts of all producers are joined in registration order.
 * @param summarizer - the producer.
 * @returns a disposer that removes the producer.
 */
registerSummarizer(summarizer: TakeoverSummarizer): () => void

/**
 * Add a listener that collects a baseline after the start is logged. Human input waits for all listeners to settle
 * or for the configured summary timeout. Listeners receive a signal that aborts on timeout.
 * @param listener - receives the new takeover.
 * @returns a disposer that removes the listener.
 */
onStart(listener: (takeover: TakeoverRecord, signal: AbortSignal) => void | Promise<void>): () => void

/**
 * Give the environment of an Agent to a human. The Agent's later tool calls wait until control returns.
 * @param agent - the Agent whose Session is bound to the environment.
 * @param surface - what the human takes over.
 * @param viewId - attached stream allowed to submit human input, including when claiming an approved takeover.
 * @param options - optional target and acquisition-reason overrides; defaults to `'environment'` (or `'host'` in
 *   same-world mode) and `'manual'`.
 * @returns the started or claimed takeover.
 * @throws EnvironmentViewError `VIEW_NOT_BOUND` or `VIEW_UNSUPPORTED` when the Agent has no isolated environment,
 *   `VIEW_SURFACE_UNAVAILABLE` without a display, `VIEW_TAKEOVER_ACTIVE` if another viewer owns input,
 *   `VIEW_CLOSED` while the plugin stops, or `VIEW_LOG_FAILED` if the start could not be logged.
 */
start(agent: Agent, surface: ViewSurface, viewId?: ViewId, options?: StartTakeoverOptions): TakeoverRecord

/**
 * Hand control back to the Agent: run the summarizers, log the return, and release the paused tool calls.
 * Concurrent calls share the first return. If the Session append fails, human input stays revoked and
 * Agent calls stay paused. A later call retries the same return record.
 * @param sessionId - Session whose takeover ends.
 * @param returnReason - why control returns.
 * @returns the ended takeover.
 * @throws EnvironmentViewError `VIEW_NO_TAKEOVER` when no takeover is in progress, or `VIEW_LOG_FAILED` on a failed append.
 * @remarks A desktop release failure rejects with `VIEW_INPUT_RELEASE_FAILED` before summarization or logging.
 * Human input stays revoked and Agent calls stay paused until the release is sent.
 */
returnControl(sessionId: SessionId, returnReason: ComputerTakeoverReturnReason): Promise<TakeoverRecord>

/**
 * Read this viewer's authority to apply human input.
 * @param sessionId - Session whose environment is viewed.
 * @param viewId - attached stream requesting input.
 * @returns the takeover id while this stream owns input.
 */
inputAuthority(sessionId: SessionId, viewId: ViewId): TakeoverId | undefined

/**
 * Let another view claim a takeover whose view ended, for example after a lost connection. The Agent keeps waiting.
 * @param sessionId - Session whose takeover it is.
 * @param viewId - the view that ended; ignored when it did not hold the input.
 */
releaseView(sessionId: SessionId, viewId: ViewId): void

/**
 * Dispatch one input operation after rechecking ownership. Return waits for the operation to settle.
 * @param sessionId - Session whose environment receives input.
 * @param viewId - attached stream submitting input.
 * @param apply - dispatches the input.
 * @returns false when input was refused, or true when it was applied.
 */
async applyInput(sessionId: SessionId, viewId: ViewId, apply: () => Promise<void>): Promise<boolean>

/**
 * Read whether a Session is paused independently of an active input takeover.
 * @param sessionId - Session to inspect.
 * @returns `true` while the Session is paused.
 */
isPaused(sessionId: SessionId): boolean

/**
 * Pause or resume a Session's Agent tool execution independently of interactive surface takeover.
 * @param sessionId - Session to pause or resume.
 * @param next - `true` to pause new tool calls, `false` to resume them.
 * @returns the resulting pause state.
 */
setPaused(sessionId: SessionId, next: boolean): boolean

/**
 * Keep tool calls paused between returning a manual tab takeover and acquiring the native sign-in lease.
 * @param sessionId - Session changing input owner.
 * @param begin - Starts the native handoff while the tool gate remains closed.
 * @returns The new sign-in state.
 */
async handoffToSignIn<T>(sessionId: SessionId, begin: () => Promise<T>): Promise<T>

/**
 * Wait while a human controls the Session's environment or while the Agent is paused. Used by the tool gate;
 * callable by any Host code that must not act on the environment during a takeover or pause.
 * @param sessionId - Session to wait on.
 * @param signal - stops this caller waiting.
 * @returns resolution once neither a takeover nor a standalone pause is active for the Session.
 */
async waitForReturn(sessionId: SessionId, signal: AbortSignal): Promise<void>
```

Types: [Agent](core.md) · [SessionId](core.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="ctxenvironmentview--environmentviewcontroller"></a>

### `ctx.environmentView` — `EnvironmentViewController`

Typed Remote control of the environment view; it also owns the EnvironmentTakeover service.

```ts cordis-catalog
/**
 * Read what the Environment tab shows: the bound environment and any takeover.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns the environment facts and the takeover in progress; `environment` is `null` in the Host world.
 */
@Remote status(agent: Agent, signal: AbortSignal): EnvironmentViewStatus

/**
 * Start or claim a takeover from an attached view. The Agent's later tool calls wait until control returns.
 * @param agent - Session owner supplied by the Gateway.
 * @param surface - the surface the human takes over.
 * @param viewId - id sent in the attached view's ready frame.
 * @param signal - cancels the call before it changes anything.
 * @returns the started or claimed takeover.
 */
@Remote startTakeover(agent: Agent, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): TakeoverView

/**
 * Change only the requesting desktop stream's grant, independently of any Agent approvals.
 * @param agent - Session owner supplied by the Gateway.
 * @param viewId - attached desktop stream.
 * @param takeoverId - takeover for which the user confirmed the change.
 * @param enabled - true only after explicit confirmation.
 * @param signal - cancels a pending request.
 * @returns whether this takeover holds a browsing grant.
 */
@Remote setTakeoverBrowsing(agent: Agent, viewId: ViewId, takeoverId: TakeoverId, enabled: boolean, signal: AbortSignal): boolean

/**
 * Hand control back to the Agent.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels this caller's wait; the return itself still completes.
 * @returns resolution once the return is logged and the Agent's paused tool calls are released.
 * @remarks A desktop button release failure rejects with `environmentView/input-release-failed` and keeps tools paused.
 */
@Remote async returnTakeover(agent: Agent, signal: AbortSignal): Promise<void>

/**
 * Toggle standalone Agent pause/resume independently of interactive surface takeover.
 * @param agent - Session owner supplied by the Gateway.
 * @param paused - `true` to pause tool execution, `false` to resume.
 * @param signal - cancels the call before it changes state.
 * @returns resulting pause state.
 */
@Remote setPaused(agent: Agent, paused: boolean, signal: AbortSignal): boolean

/**
 * List desks for the Computer Dock Desktop Strip (`This computer`, active browser tab, and agent computers).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns Ordered desk list, agents without computers, and `DK-4` container runtime readiness.
 */
@Remote async listDesks(agent: Agent, signal: AbortSignal): Promise<DeskListSnapshot>

/**
 * Capture `152×95` thumbnails strictly on demand for currently visible Desktop Strip items.
 * @param agent - Session owner supplied by the Gateway.
 * @param deskIds - Visible desk ids to sample.
 * @param signal - cancels capture.
 * @returns Encoded thumbnails keyed by desk id.
 */
@Remote async captureDeskThumbnails(agent: Agent, deskIds: readonly string[], signal: AbortSignal): Promise<DeskThumbnailBatch>

/**
 * Execute one DK-3 agent computer lifecycle action (`start-runtime`, `give`, `wake`, `sleep`, `restart`, `reset`, `remove`).
 * @param agent - Session owner supplied by the Gateway.
 * @param request - Lifecycle command.
 * @param signal - cancels execution.
 * @returns Refreshed Desktop Strip snapshot.
 */
@Remote async deskLifecycle(agent: Agent, request: DeskLifecycleRequest, signal: AbortSignal): Promise<DeskListSnapshot>

/**
 * Open or reveal full-screen mode when clicking `"Expand"` on `This computer` (`DK-1`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the request.
 * @returns Opened screen session outcome or structured unavailability.
 */
@Remote async openFullScreen(agent: Agent, signal: AbortSignal): Promise<OpenFullScreenResult>

/**
 * Coordinate BT-2 browser-tab sign-in handoff (`begin`, `bounds`, or `handback`) from the Computer Dock.
 * @param agent - Session owner supplied by the Gateway.
 * @param action - `'begin'`, `'bounds'`, or `'handback'`.
 * @param bounds - Dock viewport rect in logical DIPs, or `null`.
 * @param signal - cancels the transition.
 * @returns Current sign-in handoff state.
 */
@Remote async browserTabSignIn( agent: Agent, action: 'begin' | 'bounds' | 'handback', bounds: DockBoundsRect | null, signal: AbortSignal, ): Promise<DeskSignInState>

/**
 * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels live probes.
 * @returns Complete settings snapshot.
 */
@Remote async getComputerUseSettings(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot>

/**
 * Apply partial updates to Settings › Computer use (`BT-3`, `CU-11`, `DK-7`).
 * @param agent - Session owner supplied by the Gateway.
 * @param patch - Nested settings changes.
 * @param signal - cancels persistence or probes.
 * @returns Refreshed settings snapshot.
 */
@Remote async updateComputerUseSettings( agent: Agent, patch: ComputerUseSettingsPatch, signal: AbortSignal, ): Promise<ComputerUseSettingsSnapshot>

/**
 * Force a live re-probe of the local container runtime (`DK-4` / `DK-7`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels probing.
 * @returns Updated local container runtime readiness and onboarding options.
 */
@Remote async reprobeContainerRuntime(agent: Agent, signal: AbortSignal): Promise<ContainerRuntimeReadiness>

/**
 * Clear persistent cookies and storage for one agent's isolated browser partition (`BT-3`).
 * @param agent - Session owner supplied by the Gateway.
 * @param partitionKey - Agent or resident partition identifier.
 * @param signal - cancels cleanup.
 */
@Remote async clearAgentBrowserPartition(agent: Agent, partitionKey: string, signal: AbortSignal): Promise<void>

/**
 * Save `"How you like things done"` natural-language full-screen preferences (`CU-11`).
 * @param agent - Session owner supplied by the Gateway.
 * @param preferencesText - Preference text edited by the user.
 * @param signal - cancels persistence.
 * @returns Stored preference text.
 */
@Remote async saveScreenPreferences(agent: Agent, preferencesText: string, signal: AbortSignal): Promise<string>

/**
 * Try screen control on this computer: load, displays, one picture kept in memory, pointer, input path.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the check.
 * @returns every step with its result.
 */
@Remote async checkComputerUse(agent: Agent, signal: AbortSignal): Promise<readonly ComputerUseCheckStep[]>

/**
 * Reset the full-screen first-use introduction sheet flag so `"Show again"` displays it (`CU-11`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the request.
 */
@Remote resetFirstUseSheet(agent: Agent, signal: AbortSignal): void

/**
 * Subscribe to Host-side changes behind {@link controlPlane} and {@link listDesks}.
 * @param listener - callback receiving the invalidated state scopes.
 * @returns disposer removing `listener`.
 */
onStateChanged(listener: (scopes: readonly EnvironmentStateChangeScope[]) => void): () => void

/**
 * Stream invalidations whenever background runtime/overlay/desk probes, SSH profile changes,
 * or environment lifecycle transitions update {@link controlPlane} or {@link listDesks}.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the stream.
 * @returns `ready` once subscribed, followed by `changed` frames naming the updated scopes.
 */
@Remote({ mode: 'stream' }) async *followState(agent: Agent, signal: AbortSignal): AsyncIterable<EnvironmentStateChangeFrame>

/**
 * Read the unified Environment Control Plane: selectable Host/Container/SSH targets, lifecycle health,
 * snapshots, Docker reachability, pause state, and CUA L0/L1/L2 telemetry.
 * Answers immediately from last known runtime and SSH profile state, refreshing stale probes behind the call.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns registered target states and cached telemetry; does not probe or sample container resource usage inline.
 */
@Remote async controlPlane(agent: Agent, signal: AbortSignal): Promise<EnvironmentControlPlane>

/**
 * Switch the Session's active execution target, relocating device and folder together at once
 * and completing the environment connection in the background.
 * @param agent - Session owner supplied by the Gateway.
 * @param targetId - target identifier from {@link controlPlane}.
 * @param signal - cancels the switch.
 * @returns refreshed control-plane snapshot (with `chooseFolder: true` when an SSH host has no known folder yet).
 */
@Remote async switchTarget(agent: Agent, targetId: string, signal: AbortSignal): Promise<EnvironmentControlPlane>

/**
 * Bind the Session to an execution target at a specific workspace directory inside that target,
 * relocating device and folder together at once and connecting in the background.
 * @param agent - Session owner supplied by the Gateway.
 * @param targetId - target identifier from {@link controlPlane} (`'host'`, `'ssh:<alias>'`, `'container:*'`, or environment id).
 * @param workspacePath - absolute workspace directory path inside the target environment.
 * @param signal - cancels the binding switch.
 * @returns refreshed control-plane snapshot.
 */
@Remote async selectTargetDirectory( agent: Agent, targetId: string, workspacePath: string, signal: AbortSignal, ): Promise<EnvironmentControlPlane>

/**
 * Run a container lifecycle control (`start`, `stop`, `snapshot`, `restore`, or `reset`) on the bound environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param action - lifecycle operation to execute.
 * @param snapshotId - snapshot id required when `action === 'restore'`.
 * @param label - optional snapshot label when `action === 'snapshot'`.
 * @param signal - cancels the operation.
 * @returns refreshed control-plane snapshot.
 */
@Remote async containerAction( agent: Agent, action: ContainerActionKind, snapshotId: string | null, label: string | null, signal: AbortSignal, ): Promise<EnvironmentControlPlane>

/**
 * Solidify the active Session's recorded CUA trajectory into a deterministic zero-token routine skill.
 * Gracefully returns `{ skillName, stepCount: 0, telemetry }` when no CUA steps have been recorded yet.
 * @param agent - Session owner supplied by the Gateway.
 * @param name - optional human-chosen skill name override.
 * @param signal - cancels the compilation.
 * @returns compiled skill name, step count, and refreshed CUA telemetry when mounted.
 */
@Remote async compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<CompileRoutineResult>

/**
 * Attach one surface of the Session's environment to a stream: screen frames and takeover changes flow down, and the
 * human's input flows up. Only the stream that started or claimed a takeover can send human input.
 * @param agent - Session owner supplied by the Gateway.
 * @param surface - the surface to show.
 * @param signal - physical Remote stream cancellation; the environment keeps running.
 * @returns the ready frame, then screen and takeover frames until the stream ends.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, surface: ViewSurface, signal: AbortSignal): RemoteStream<ViewFrame, ViewInput>
```

Types: [Agent](core.md) · [RemoteStream](typert.md)

Source: [`packages/experimental/client-ui-environment-view/src/index.ts`](../../packages/experimental/client-ui-environment-view/src/index.ts)

<a id="computer-events"></a>

### `computer/*` events

<a id="computertakeover--emit"></a>

#### `computer/takeover` — emit

A Session committed `computer/takeover` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `computer/takeover` to its durable log.
 * @mode emit
 * @param sessionId - the Session whose computer target changed hands.
 * @param data - the logged takeover record.
 */
'computer/takeover'(sessionId: SessionId, data: ComputerTakeoverData): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/client-ui-environment-view/src/session-events.ts`](../../packages/experimental/client-ui-environment-view/src/session-events.ts)

<a id="egress-events"></a>

### `egress/*` events

<a id="egressaudit--emit"></a>

#### `egress/audit` — emit

Emitted after every credential gateway, forward-proxy, DNS, git-credential, policy, or taint decision. Event payloads never carry credential values or Host filesystem paths. Listener failures are contained.

```ts cordis-catalog
/**
 * Emitted after every credential gateway, forward-proxy, DNS, git-credential, policy, or taint decision.
 * Event payloads never carry credential values or Host filesystem paths. Listener failures are contained.
 * @param event - structured egress audit record.
 * @mode emit
 */
'egress/audit'(event: EgressAuditEvent): void
```

Source: [`packages/experimental/environment-egress/src/types.ts`](../../packages/experimental/environment-egress/src/types.ts)

<a id="environment-events"></a>

### `environment/*` events

<a id="environmentbound--emit"></a>

#### `environment/bound` — emit

A Session committed `environment/bound` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `environment/bound` to its durable log.
 * @mode emit
 * @param sessionId - the Session that was bound.
 * @param data - the logged environment facts.
 */
'environment/bound'(sessionId: SessionId, data: EnvironmentBoundData): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/environment/src/session-events.ts`](../../packages/experimental/environment/src/session-events.ts)

<a id="environmentchanged--emit"></a>

#### `environment/changed` — emit

A Session committed `environment/changed` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `environment/changed` to its durable log.
 * @mode emit
 * @param sessionId - the Session whose binding changed.
 * @param data - the logged change.
 */
'environment/changed'(sessionId: SessionId, data: EnvironmentChangedData): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/environment/src/session-events.ts`](../../packages/experimental/environment/src/session-events.ts)

<a id="environmentlifecycle--emit"></a>

#### `environment/lifecycle` — emit

Emitted after every suspend, resume, destroy, snapshot, restore, restore refusal, and on-demand service start or stop. Payloads carry ids and kinds only: never credential values or Host paths. Listener failures are contained.

```ts cordis-catalog
/**
 * Emitted after every suspend, resume, destroy, snapshot, restore, restore refusal, and on-demand service
 * start or stop. Payloads carry ids and kinds only: never credential values or Host paths.
 * Listener failures are contained.
 * @param event - the lifecycle change.
 * @mode emit
 */
'environment/lifecycle'(event: EnvironmentLifecycleEvent): void
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="environmentpause--emit"></a>

#### `environment/pause` — emit

Standalone Agent pause state toggled for a Session.

```ts cordis-catalog
/**
 * Standalone Agent pause state toggled for a Session.
 * @mode emit
 * @param sessionId - Session whose pause state changed.
 * @param paused - `true` when paused, `false` when resumed.
 */
'environment/pause'(sessionId: SessionId, paused: boolean): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="environmentrestore-approval--waterfall"></a>

#### `environment/restore-approval` — waterfall

Ask composed answerers whether a snapshot restore may replace an environment's state. Return an outcome to decide or call `next()` to delegate; with no answerer the outcome is `'unavailable'` and the restore is refused.

```ts cordis-catalog
/**
 * Ask composed answerers whether a snapshot restore may replace an environment's state. Return an outcome to
 * decide or call `next()` to delegate; with no answerer the outcome is `'unavailable'` and the restore is refused.
 * @param request - restore being asked about.
 * @param next - delegates to the next answerer.
 * @mode waterfall
 */
'environment/restore-approval'( request: EnvironmentRestoreApprovalRequest, next: () => Promise<EnvironmentApprovalOutcome>, ): Promise<EnvironmentApprovalOutcome>
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="environmenttakeover-input-ready--emit"></a>

#### `environment/takeover-input-ready` — emit

A takeover's attached viewer can begin submitting input.

```ts cordis-catalog
/**
 * A takeover's attached viewer can begin submitting input.
 * @mode emit
 * @param sessionId - Session whose viewer can now submit input.
 */
'environment/takeover-input-ready'(sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="environmenttakeover-input-revoked--emit"></a>

#### `environment/takeover-input-revoked` — emit

Human input was revoked while a takeover return is pending.

```ts cordis-catalog
/**
 * Human input was revoked while a takeover return is pending.
 * @mode emit
 * @param sessionId - Session whose takeover is returning.
 */
'environment/takeover-input-revoked'(sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)
<!-- END GENERATED cordis-surface -->
