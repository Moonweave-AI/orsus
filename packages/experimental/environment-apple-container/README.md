---
description: "Apple container environment provider: runs one Linux VM per container on macOS 26+ Apple silicon over vsock or exec-stdio."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-apple-container

English | [中文](README.zh.md)

## Summary

Registers the `apple-container` provider (`isolation: 'vm'`) with `ctx.environments`. Each container runs in its own Linux microVM on macOS 26 or later on Apple silicon through the `container` CLI, with explicit per-environment mounts that never include the Host home directory. Environments are offline-only: every VM is created with `--network none`, and a `balanced` or `strict` egress posture is refused. `connect()` returns a `remote-helper` connection over `vsock` when available and falls back to `exec-stdio` with data streams in a private per-instance `/run/orsus-helper` socket directory.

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

Choose this package on macOS 26 or later on Apple silicon when residents or isolated work Sessions need hardware-virtualized, one-VM-per-container isolation through `ctx.environments`. It requires the Apple `container` CLI installed and its system service running (`container system start`), and digest-pinned Linux `arm64` images carrying the remote helper at `/opt/orsus/helper`.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-environment-apple-container'
  config:
    binaryPath: container
    transport: auto
```

| Field | Default | Meaning |
|---|---|---|
| `binaryPath` | `'container'` | Executable name or path of the Apple `container` CLI. |
| `minDarwinMajor` | `25` | Minimum Darwin kernel major version accepted by `probe()` (`25` corresponds to macOS 26). |
| `transport` | `'auto'` | Connection transport: `'auto'` prefers `vsock` when available and falls back to `exec-stdio`; `'vsock'` or `'exec-stdio'` pins one carrier. |
| `vsockAdminPort` | `5252` | Guest vsock port for the helper administrative RPC channel. |
| `vsockHandshakeTimeoutMs` | `5000` | Deadline in milliseconds for the hybrid-vsock host socket handshake. |
| `helperPath` | `'/opt/orsus/helper'` | Absolute POSIX path of the remote helper entry inside container images. |
| `helperIntegrityPath` | `'/opt/orsus/helper.sha256'` | Absolute POSIX path of the helper SHA-256 digest file inside images when `helperHash` is omitted. |
| `helperHash` | omitted | Optional host-pinned lowercase 64-character SHA-256 digest of the helper entry; overrides reading `helperIntegrityPath`. |
| `helperLaunch` | `{ kind: 'executable' }` | `{ kind: 'executable' }` or `{ kind: 'node-script', node, bootstrapPath?, bootstrapHash? }`. |
| `workspace` | `'/workspace'` | Absolute POSIX default workspace inside containers. |
| `readOnlyRootfs` | `true` | Mounts the container root filesystem read-only with a writable `/tmp` tmpfs. |
| `volumesDirectory` | `~/.orsus/environments/apple-container/volumes` | Host root directory storing per-environment persistent volume subdirectories; rejected if it equals or encloses the Host home directory. |
| `socketDirectory` | `'/tmp/orsus-ac-<uid>'` | Short host directory (at most 64 bytes) storing per-environment `/run/orsus-helper` Unix socket mounts. |
| `defaultCpus`, `defaultMemoryMiB` | `2`, `1024` | Validated resource defaults for the provider configuration. |
| `commandTimeoutMs`, `stopTimeoutSeconds`, `killGraceMs`, `maxOutputBytes` | `30000`, `10`, `3000`, `1048576` | Control CLI timeout, graceful stop window, `SIGTERM`-to-`SIGKILL` escalation grace, and per-stream output cap. |
| `requestTimeoutMs`, `maxFrameBytes`, `maxPending`, `leaseMs` | `30000`, `67108864`, `128`, `30000` | Remote-helper RPC deadline, frame limit, concurrency limit, and heartbeat lease window. |

Mount `@moonweaveai/orsus-experimental-environment` before this plugin because it injects `environments`. Unknown keys, malformed paths or hashes, unpaired bootstrap fields, home-directory mounts, out-of-range timeouts, and `socketDirectory` paths longer than 64 bytes fail at load before registration.

### Provisioning and connecting

This example requires the Apple `container` runtime to resolve the GUI digest selected by the [image catalog](../environment-images/README.md). Its image store is separate from the Desktop managed Docker engine. Use the [Docker provider](../environment-docker/README.md) for network access or automatic import of the bundled GUI archive.

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'

declare const ctx: Context
declare const owner: EnvironmentOwner
declare const actor: EnvironmentActor
declare const holder: EnvironmentLeaseHolder

async function run(): Promise<void> {
  const spec = await ctx.environments.resolve({
    provider: 'apple-container',
    desktopProfile: 'gui',
    network: { posture: 'disabled' },
    volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
  })
  const record = await ctx.environments.provision(spec, owner, actor)
  const lease = await ctx.environments.lease(record.id, holder)
  const connection = lease.connection // { kind: 'remote-helper', transport: 'vsock' | 'exec-stdio', connection, close() }
  await lease.release()
}
```

<a id="understand-the-implementation"></a>
## Understand the implementation

**Probing.** `probe()` checks `platform === 'darwin'`, `arch === 'arm64'`, Darwin kernel major version >= `minDarwinMajor`, `container --version`, and `container system status`. Any missing requirement reports `available: false` with an actionable reason and never falls back to `host`.

**Control and isolation.** `create()` allocates a private (`0o700`) per-instance socket directory and explicit per-instance volume directories strictly under `volumesDirectory`, verifying no path is a symbolic link or the Host home directory, then invokes `container create` directly without a shell and with a credential-scrubbed environment (`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*` stripped). Every spawned CLI child process is tracked and terminated (`SIGTERM`, then `SIGKILL` after `killGraceMs`) to quiescence on cancellation, timeout, or disposal. `remove()` deletes the container VM, removes its socket directory, and removes its volume directory only when `keepVolumes` is `false`.

**Transport selection.** On `connect()`, concurrent callers coalesce onto one instance-owned helper handshake. Under `transport: 'auto'`, the provider queries an optional `vsockDialerFactory` or inspects `container inspect <id>` for a hybrid-vsock socket path and opens `VsockTransport`; when vsock is absent or fails before readiness, it disposes the failed attempt and connects through `ExecStdioTransport` over `container exec -i` and the bind-mounted `/run/orsus-helper` directory. Helper artifact digest verification runs against `helperHash` when configured or the SHA-256 read from `helperIntegrityPath` before readiness.

**Accounting and restarts.** `stats()` reads machine-readable JSON from `container stats --no-stream --format json` and falls back to `container inspect` if stats JSON is unavailable. Persisted records hydrate on plugin reload; running containers reconnect on their next `connect()`.

<a id="further-exploration"></a>
## Further Exploration

- [Environment package](../environment/README.md): the `ctx.environments` service, leases, and host capacity limits.
- [Environment images package](../environment-images/README.md): digest-pinned `env-core` and `env-gui` recipes with `/opt/orsus/helper`.
- [Remote-helper package](../../ssh/remote-helper/README.md): `ExecStdioTransport`, `VsockTransport`, `hybridVsockDialer`, and TLS-PSK stream authentication.
- [Environments subsystem](../../../docs/subsystems/environments.md): lifecycle state machine and the provider interface.

<a id="model-experience"></a>
## Model Experience

### Apple container environment provider

#### What the model sees

The `apple-container` provider registers no prompt text or tool schemas. Tools mounted over a bound Apple container environment keep their existing names and schemas.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Owner-local acceptance awaits Apple `container` installation (D3).** Unit and isolation-probe tests run over a fake CLI runner on every host; the real-VM owner-local expected test self-skips until Apple `container` is installed and started on macOS 26+ Apple silicon.
- **Offline-only.** The provider has no egress seam (no forward proxy, DNS forwarder, credential gateway, or taint switch), so every VM is created with `--network none`. `create()` and `reconfigure()` fail with `ENVIRONMENT_UNSUPPORTED_OPERATION` when the specification's egress posture is `balanced` or `strict`; the provider declares `supportedEgressPostures: ['disabled']`, so `ctx.environments.resolve()` passes over it for those postures and tries the next listed provider (with the default `providers: [apple-container, docker]` and `defaultEgressPosture: balanced`, Docker is chosen). Use the Docker provider for networked environments.
- **No GPU passthrough.** Apple container Linux microVMs do not expose host GPUs; provisioning or reconfiguring with `resources.gpus > 0` fails with `ENVIRONMENT_UNSUPPORTED_OPERATION`.
- **Owner volumes are not shared.** A volume with `scope: 'owner'` is mounted from the instance's own volume directory, so each environment gets its own copy; only `environment-docker` shares it.
- **No VM snapshots or live pause.** `snapshot()`, `restore()`, and `pause()` are not implemented; idle suspension stops the container VM while retaining persistent volumes, and `snapshot()` / `restore()` fail with `ENVIRONMENT_UNSUPPORTED_OPERATION`.
- **A dropped helper session does not auto-reconnect.** `RemoteHelperClient` is non-reconnecting, so a crashed helper or restarted VM fails requests until the environment is suspended and leased again.
- **Native XPC control bridge is deferred.** Control currently invokes the `container` CLI's machine-readable commands; an in-process XPC or Virtualization.framework vsock dialer can plug into `vsockDialerFactory` without changing the provider contract.
- **Agent binding preset row ships separately.** Mounting `fs-remote-helper`, `subprocess-remote-helper`, and `sandbox-remote-helper` onto leased connections arrives in the `environment-binding` work package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
