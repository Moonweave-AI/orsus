---
description: "Docker-compatible environment provider: runs agent environments as rootless, non-privileged containers on per-environment internal networks, controlled over an Engine API Unix socket."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-docker

English | [中文](README.zh.md)

## Summary

Registers the `docker` provider (`isolation: 'container'`) with `ctx.environments`. Each environment is one container of a Docker-compatible Engine (Docker Engine, rootless Podman, OrbStack, Colima, Docker Desktop) reached through its Unix socket with the Engine HTTP API, never through a CLI. A container runs as a non-root user without privileges, host networking, or capabilities, on a read-only root with named volumes, and on a per-environment internal network that has no route out, except through the egress service's Unix sockets. `connect()` returns a `remote-helper` connection with transport `exec-stdio` to the helper installed in the image.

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

Concurrent connection checks for the same agent computer share its in-flight resolution. A later retry checks the environment again.

`openPort()` reaches a loopback port of the container over one Engine exec of a relay run by `bridgeRuntime` (`node` when empty), with no published port. A helper session that is lost, as after sleep or an Engine restart, is dropped, and the next `connect()` opens a new one. With `dataStreams: admin-only`, a helper that offers the `mux` command (images since 0.2.0-beta.8) carries all its data streams over one Engine exec; an older one gets an exec for each stream.

### When to choose it

Choose this package when an agent needs a persistent computer of its own on a machine that already runs a Docker-compatible Engine, so that its files, processes, and network stay apart from the Host and from other agents. The image must be digest-pinned and carry the helper at `/opt/orsus/helper` with its SHA-256 beside it, as the `env-core` image of `@moonweaveai/orsus-experimental-environment-images` does. Use `apple-container` on macOS when it is installed; the Engine socket of Docker Desktop, OrbStack, or Colima works for control, but the helper's data streams need a socket directory the Host and the container share, which a virtual-machine Engine on macOS does not provide.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-environment-docker'
  config:
    socketPath: /run/user/1000/podman/podman.sock
```

| Field | Default | Meaning |
|---|---|---|
| `socketPath` | `''` | Engine socket: a Unix socket (`unix://` or an absolute path), a Windows named pipe (`npipe:////./pipe/<name>` or `\\.\pipe\<name>`), or `'auto'`. Empty reads `DOCKER_HOST` when set; otherwise empty and `'auto'` probe candidate sockets in `probeOrder` at runtime. |
| `probeOrder` | `['docker-desktop', 'colima', 'orbstack', 'podman-machine', 'podman-rootless', 'docker-engine', 'docker-desktop-wsl2']` | Ordered local container runtime kinds probed during auto-discovery (`socketPath: ''` or `'auto'`). Non-empty, without duplicates; may include `'custom'` when `customSockets` is set. |
| `probeTimeoutMs` | `2000` | Per-candidate Engine API probe timeout in milliseconds during runtime detection (`1` to `2147483647`). |
| `customSockets` | `[]` | Additional validated Unix sockets or Windows named pipes probed when `'custom'` appears in `probeOrder`; non-empty requires `'custom'` in `probeOrder`. |
| `sizePresets`, `defaultSizePreset` | `small` (2 vCPU / 4096 MiB / 20 GiB), `medium` (4 vCPU / 8192 MiB / 40 GiB), `large` (8 vCPU / 16384 MiB / 80 GiB); `'medium'` | Validated agent computer resource tiers surfaced via `ctx.containerRuntime` for Settings capacity and cost display. |
| `apiVersion` | `''` | Engine API version prefix; `1.41` or newer. Empty speaks the Engine's own newest version, read once from its unversioned `/version` document, so Engines that refuse old versions (Docker Engine 29 needs 1.44 or newer) work without a setting. The probe refuses an Engine that speaks an API older than `1.41` or than an explicit value. |
| `namePrefix` | `orsus` | Prefix of container, network, and volume names and value of the `orsus.prefix` label. |
| `networkSubnetRange`, `networkSubnetPrefix` | `10.213.0.0/16`, `28` | Private IPv4 range that each environment's internal network takes its subnet from, and the prefix length of one subnet (from the range's own to `29`). The range must lie inside `10.0.0.0/8`, `172.16.0.0/12`, or `192.168.0.0/16` and start at its network address. The default holds 4096 subnets outside the Docker default address pools. |
| `networkSubnetAttempts` | `16` | Subnets requested for one network when the Engine refuses them as overlapping, 1 to 1000. |
| `dataStreams` | `''` | How helper data streams (process, terminal, and PTC output) reach the Host. `sockets` bind-mounts an owner-only Host directory and dials Unix sockets in it, which needs an Engine on the Host's own kernel. `admin-only` mounts no Host directory: each stream runs through an Engine exec of a small bridge program (`bridgeRuntime`, or the in-image helper's `stream-bridge` mode), so it works where bind-mounted Unix sockets do not reach the Host. Empty selects `sockets` on Linux and `admin-only` elsewhere. `sockets` on Windows fails at load; the probe refuses it on Colima, Docker Desktop, OrbStack, and rootless Engines. |
| `socketRoot` | `''` | `sockets` mode only: Host directory holding one helper socket directory per environment. Empty uses `<home>/.orsus/environment-sockets`, which load creates with its missing parents as `0700`. An explicit path must be absolute and, when it exists, a non-symlink directory owned by the Host user with mode `0700`, and its parent must exist; the plugin fails to load otherwise. The path must also leave room for the longest helper socket path (`socketRoot` plus 44 bytes) under the Unix limit of 107 bytes on Linux and 103 on macOS; a longer root fails at load with the allowed length. Each environment directory is named by a 12-character hash of the environment id, created `0700`, and checked the same way (`lstat`, no symlink, owner, no group or world access) before it is used. A VM-backed Engine must share the path with its VM. |
| `user` | `1000:1000` | Non-root user and optional group of the container; `0` and `root` are refused. |
| `workspacePath` | `/workspace` | Working directory and reported workspace path. |
| `workspaceVolume`, `workspaceVolumePath` | `true`, `/workspace` | Mounts a default named volume at `workspaceVolumePath` so the workspace is writable over the read-only root. A request volume for that mount path, or named `workspace-default`, replaces it. The volume is labelled like the environment's other objects, kept on suspend, and removed with the environment unless `keepVolumes`. `workspaceVolumePath` must be a normalized absolute path outside helper-reserved directories. |
| `agentVolumes` | `true` | Mounts named volumes at `/home/agent` and `/cache`, the agent's home and the `uv`/`pixi` download directory of the computer images, so settings and downloads persist over the read-only root. A request volume for either path, or named `home-default` or `cache-default`, replaces that one. They follow the same labels, suspend, and removal rules as the workspace volume. |
| `helperPath`, `helperIntegrityPath` | `/opt/orsus/helper`, `/opt/orsus/helper.sha256` | In-image helper and the file holding its SHA-256. |
| `bridgeRuntime` | `node` | `admin-only` only: Node program (a bare name on the image's `PATH` or a normalized absolute path) that runs the built-in stream bridge script. Empty runs the helper's own `stream-bridge` mode, which starts several times slower under CPU contention. |
| `streamLingerMs` | `3000` | `admin-only` only: milliseconds a stream bridge waits for the helper to close its socket after the Host ends an input or control stream. After a stream closes, the Host waits up to twice this for the bridge exec to stop, then ends a bridge process that remains through the container. |
| `relayCommand` | `['node', '/opt/orsus/egress-relay.mjs']` | Program and arguments of the egress relay; the provider appends one `<kind>:<port>=<socket>` route per relay. With `sockets` it is the container's first process; with `admin-only` it runs in an Engine exec, with `--tunnel --max-streams=<n> --window=<bytes>` before the routes. The image must provide it. |
| `egressTunnelMaxStreams` | `64` | `admin-only` only: concurrent connections of one environment's egress tunnel, 1 to 4096; the relay refuses more. |
| `egressTunnelWindowBytes` | `65536` | `admin-only` only: bytes of data each side may have outstanding per tunnel connection, 16384 to 16 MiB; it bounds the buffered bytes per connection. |
| `egressTunnelRestarts` | `3` | `admin-only` only: restarts of the egress relay after its exec ends, and retries of its first start, 0 to 100. When every restart fails the environment stops, and the next `connect()` starts it again. |
| `egressTunnelRestartDelayMs` | `1000` | `admin-only` only: pause before each relay restart or retry, 1 ms to 2147483647 ms. |
| `rootlessDaemon` | `any` | `require` makes the probe refuse a daemon that runs as root. |
| `runtimeClass` | `''` | OCI runtime such as `runsc` (gVisor) or `kata`; empty selects the Engine default. The probe fails when the Engine lacks it. |
| `platform` | `''` | `linux/amd64` or `linux/arm64` for pulls and creation; empty selects the Engine's own. |
| `pull` | `missing` | `never` fails instead of pulling an absent image. `containerRuntime.useRegistryMirror()` pulls absent images from a mirror; the pinned digest stays the same. |
| `gpuDriver` | `nvidia` | Device driver used when an environment requests GPUs; a plain driver name, for example `nvidia` or `cdi`. |
| `gpuCapabilities` | `[]` | Capabilities requested next to `gpu`, such as `compute`, `utility`, or `video`; empty keeps the driver's own defaults. `gpu` itself and repeated entries fail at load. |
| `pidsLimit`, `tmpfs`, `tmpfsSizeMiB` | `768`, `['/tmp', '/var/tmp']`, `256` | Process limit and writable tmpfs mounts over the read-only root. |
| `requestTimeoutMs`, `pullTimeoutMs`, `stopTimeoutSeconds` | `30000`, `600000`, `10` | Deadline of one Engine request, of one pull, and the stop grace period. |
| `maxFrameBytes`, `maxPending`, `leaseMs` | `4194304`, `32`, `60000` | Helper framing, concurrency, and lease settings. |
| `computerImagePin`, `computerDirectory`, `imageDownloadAttempts` | `''`, `''`, `5` | Pin file of the release's computer image (empty reads the Desktop runtime's `computer-image.json`), where its archives and the engine state live (empty is `~/.orsus/computer`), and tries of one resumable download. |
| `engineStartTimeoutMs` | `60000` | Time allowed for the engine Orsus starts: the rootless Podman service on Linux, Docker inside WSL on Windows. |
| `connectionIdleMs` | `60000` | How long an unused Engine connection stays open for the next request. |
| `wslDistribution`, `wslSource`, `wslSetupTimeoutMs` | `orsus-computer`, `Ubuntu-24.04`, `1800000` | Windows: the WSL2 distribution Orsus creates, what Windows downloads under that name, and the longest time one setup step may make no progress. |

The plugin requires the `environments` service, so mount `@moonweaveai/orsus-experimental-environment` first and add `docker` to its `providers` list. Unknown keys, an invalid `DOCKER_HOST` (neither a Unix socket nor a Windows named pipe), invalid or duplicate `probeOrder` or `customSockets` entries, an explicit or reported Engine API older than `1.41`, a root `user`, relative or reserved paths, an unusable explicit `socketRoot` in `sockets` mode, a repeated `tmpfs` path, and out-of-range numbers or size presets fail at load. A socket that is configured or absent at boot does not fail load; `probe()` and `ctx.containerRuntime` report it and `resolve()` lists it in `ENVIRONMENT_PROVIDER_UNAVAILABLE` without falling back to the Host.

### Provisioning an environment

With automatic socket discovery and no `DOCKER_HOST`, supported Desktop installations can start their private engine on first use when no external runtime answers. Status probes never start it. Concurrent requests share startup and image preparation. Before pulling, the provider checks the pinned reference and image ID, then loads a matching verified Desktop archive if present. The provider verifies the imported ID before creating the container. A `:local` tag alone cannot satisfy a digest pin.

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-images'

declare const ctx: Context
declare const owner: EnvironmentOwner, actor: EnvironmentActor, holder: EnvironmentLeaseHolder

const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: ctx.environmentImages.resolve('env-core').ref,
  volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
})
const record = await ctx.environments.provision(spec, owner, actor)
const lease = await ctx.environments.lease(record.id, holder)
const connection = lease.connection // { kind: 'remote-helper', transport: 'exec-stdio', connection, close() }
```

`provision()` pulls a missing image (unless `pull` is `never`), then creates the network, volumes, the owner-only socket directory (`sockets` mode only), and a stopped container. Each network gets the lowest subnet of `networkSubnetRange` that no network on the Engine touches; a full range, or an Engine that refuses every try as overlapping, fails with `ENVIRONMENT_CAPACITY` and a message naming the settings to change. A creation failure removes what was created; if that cleanup also fails, the error says how many objects remain and `provider.listOwned()` names them.

**GPU passthrough.** An environment whose `resources.gpus` is greater than zero gets one Engine device request, `{ Driver: gpuDriver, Count: gpus, Capabilities: [['gpu', ...gpuCapabilities]] }`, so the Engine host needs the NVIDIA Container Toolkit and the image must be `env-gpu` or another CUDA-ready image. The Engine checks the request when the container starts: on a host without that support `start()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` and a message that names the driver and the fix, and the environment becomes `failed`; request 0 GPUs to run without one. While the container runs, `stats()` reports `gpuSeconds`, the GPU count times the seconds since the container's latest start, which the environment service meters as GPU time. Jobs started in a GPU environment run in it through the bound environment's processes and are collected across turns as described in the [environments subsystem](../../../docs/subsystems/environments.md#gpu-and-remote-compute).

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Isolation defaults.** Every container is created with `Privileged: false`, a user-defined internal network instead of the host network, `CapDrop: ['ALL']`, `no-new-privileges`, the Engine's default seccomp and AppArmor profiles (never `unconfined`), a read-only root filesystem, private IPC, an init process, a process limit, and memory (without swap) and CPU limits from the spec. Writable space is the spec's named volumes, the default workspace volume, and the configured tmpfs mounts. The Host paths mounted are the per-environment helper socket directory at `/run/orsus-helper` and, only when egress is attached in `sockets` mode, the egress service's per-environment socket directory (mounted read-only); `socketRoot` is created with mode `0700` and verified with `lstat` (non-symlink, owned by the Host effective UID, inaccessible to other users), each environment helper directory is likewise verified as a non-symlink directory owned by the Host effective UID before being set writable so a mapped rootless user can create sockets while staying unreachable through the root.

**WSL2 setup.** Every command names the Orsus distribution (`--distribution`, `--exec`), so the default distribution (often `docker-desktop`) and a second shell expansion play no part. Values are read from standard output only, so `wsl.exe` notices in any language or in UTF-16 do not disturb them. An existing distribution is taken over: WSL1 is converted to WSL2, an interrupted package installation is finished, and a distribution whose disk is gone (WSL reports it while mounting the disk) is removed and created again only when no setup ever finished on this PC. A failed step reports a problem code and what was read; the settings page explains it in the person’s language.

**Proxy during the WSL2 installation.** A proxy on the Windows loopback address is used as it is with mirrored networking. Otherwise a relay listens on the Windows loopback address until the installation ends and a `python3` listener inside the distribution carries it over the standard input and output of one `wsl.exe` process; nothing listens on a network, so Windows Defender Firewall asks nothing, and no administrator rights are needed. When a request into this tunnel gets no answer and networking is not mirrored, the relay listens on the Windows address of the WSL network instead: the distribution’s default gateway, else the address of the Windows adapter whose network contains the distribution’s `eth0` address. When that fails too, the download is tried without the proxy, and the error names what was read. All WSL2 distributions share one network, so the relay serves only a client that signs in with a random secret made for this installation (HTTP Basic, or SOCKS5 username and password for a SOCKS proxy); the secret reaches the Orsus distribution through `WSLENV`, not a command line. When the tunnel ends early or carries nothing, the error includes the last lines of its error output, without sign-in data.

**Network.** Each environment owns one `Internal` bridge network, with a subnet of its own from `networkSubnetRange` and no IPv6, so the container has no default route and no external DNS. The egress service attaches through an `EgressSeam`: it receives the network name and the spec's policy when a container is created or recreated and returns environment variables, hosts entries, mounts, and relays to add plus a release handle. The seam is the `egress` option of `createEnvironmentDockerPlugin`, else the `ctx.egress` service when `@moonweaveai/orsus-experimental-environment-egress` is mounted (read at every attachment, so mount order does not matter). A `network.posture` other than `disabled` without a seam fails `create()` and `reconfigure()` with `ENVIRONMENT_PROVIDER_UNAVAILABLE` before any Engine object changes; the container never runs with open or missing egress. An attachment failure, including `EGRESS_UPSTREAM_ERROR`, fails the creation the same way. No egress listener exists on the Host or the bridge.

**Egress relay.** The egress service listens only on Unix sockets in a per-environment directory, which the provider bind-mounts read-only as a directory. A container with egress gets `Cmd` of `relayCommand` plus one route argument per relay (`tcp:<port>=<socket>` or `dns:<port>=<socket>`), so the relay runs as the first process under the init process, listens on the container's own `127.0.0.1`, and forwards to the sockets; `HTTP_PROXY`, `HTTPS_PROXY`, `ORSUS_DNS_SERVER`, and the gateway hosts entry point at that loopback. The relay is `egress-relay.mjs` of the `env-core` image, which has no `socat`. Because the bind mount is read-only (`readOnly: true`), container processes can connect to the `0666` sockets while the kernel rejects `unlink`, `symlink`, or `rename` even when container and Host UIDs match, and each container receives only its own directory. This path is the `sockets` mode; `admin-only` uses the tunnel below.

**Egress tunnel.** With `dataStreams: admin-only` the container mounts no egress directory and keeps the image's own command, because a container in a VM-backed Engine (Colima, Docker Desktop, OrbStack) cannot connect to a Host Unix socket on a bind mount. Once the container runs and its attachment exists, `start()` and `connect()` run `relayCommand --tunnel --max-streams=<n> --window=<bytes> <routes>` in one Engine exec per container run and wait up to `requestTimeoutMs` for its `READY` frame. The relay listens on the same loopback ports, and each connection it accepts becomes a sub-stream of a framed protocol on the exec's stdin and stdout: a 9-byte header (type, stream id, payload length) and payloads of at most 16 KiB, with `OPEN` (route index), `DATA`, `END` (half-close), `RESET`, `WINDOW` (credit), and `READY`. Each sub-stream has `egressTunnelWindowBytes` of credit per direction and at most `egressTunnelMaxStreams` run at once, so buffers stay bounded. The Host answers `OPEN` with the attachment's `connect(socket)`, which opens the connection to the proxy, gateway, or DNS socket exactly as a Unix-socket relay would, so policy, audit, credential injection, and taint are unchanged; the attachment is read at every `OPEN`, so a re-attached egress service takes effect without restarting the relay. A frame that breaks the protocol ends the tunnel. When the exec ends, the tunnel restarts after `egressTunnelRestartDelayMs`, up to `egressTunnelRestarts` times; when every restart fails, the provider stops the container and `connect()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` whose cause is a `TunnelError` of kind `lost`. A tunnel failure names no Host path and no Engine text. `stop()`, `remove()`, and `dispose()` close the tunnel.

**Restart.** `hydrate()` starts background egress re-attachment for each recovered non-disabled environment when an egress seam is already mounted; if `ctx.egress` has not mounted yet (for example while `environment-egress` is still starting asynchronously), running containers are not stopped prematurely and attach as soon as `ctx.egress` mounts (or lazily on `start()`/`connect()`, failing loud with `ENVIRONMENT_PROVIDER_UNAVAILABLE` only when egress is absent on use). The mounted directory survives a Host restart, so a still-running container reaches the new attachment without recreation; in `admin-only` mode the relay exec ended with the Host process, so the provider starts a new one once the attachment exists. A stopped container is started only after its attachment exists, because the Engine resolves bind-mount sources at start. If a mounted egress service fails to attach, the provider stops the container, keeps it stopped, and `connect()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` carrying the cause; the next `start()` (or a recovering `connect()`) retries the attachment and restores `running`. `stop()`, `reconfigure()`, `remove()`, and `dispose()` abort and await any pending re-attachment and release attachments that settle on a removed or disposed instance. When `ctx.egress` unloads and mounts again in the same process, the provider drops its stale attachments and re-attaches every non-disabled instance to the new service.

**Engine-backed egress cases.** `tests/egress-adversarial.e2e.ts` runs the secret, denied-HTTPS, live-widening, taint, and fetched-page-injection cases inside real containers through the in-container relay; Host names resolve to loopback servers, so no traffic leaves the machine; on Colima, Docker Desktop, and OrbStack the cases run through the tunnel, and on a Linux Engine in `sockets` mode through the mounted sockets. It skips when no Engine socket answers or `ORSUS_ENV_IMAGE` is unset, and `tests/egress-host.spec.ts` covers its Host side without an Engine.

**Names and volumes.** Container, network, and volume names derive from the environment id (`<prefix>-<id>`, `<prefix>-net-<id>`, `<prefix>-vol-<id>-<name>`) and carry the `orsus.prefix` and `orsus.environment` labels, so removal works without stored state. The default workspace volume is `<prefix>-vol-<id>-workspace-default`. Volumes are scoped to one environment; a volume kept with `keepVolumes` stays in the Engine under that name. A volume with `scope: 'owner'` (its name already carries the owner suffix from the environment service) is named `<prefix>-ovol-<name>` and labelled with the prefix only, so every environment of that owner mounts one Engine volume; removing an environment or failing its creation never removes it.

**Writable volume ownership.** Before first start or helper connection after Host adoption, the provider checks writable named volume roots as the configured agent user. A root-owned, unwritable root carrying this provider’s label is assigned to that user by a temporary networkless container with a read-only root and only `CHOWN`. This also repairs retained Chromium profile volumes from earlier runs. File contents, descendant ownership, modes, read-only volumes, and Host bind mounts remain unchanged. The agent keeps its non-root user and dropped capabilities. Initialization failure refuses readiness and removes the temporary helper; stop cancels and awaits it. Images need `sh`, `id`, `stat`, and `chown`.

**Lifecycle.** `start()` starts the container; `stop()` and idle suspend release the helper session, then stop the container, which ends its processes but keeps volumes. `remove()` removes the container first and stops there if that fails, then the network, unretained volumes, and socket directory, attempting each and reporting all failures together. `reconfigure()` recreates the stopped container for a replaced image, volume list, or resources. `dispose()` closes sessions, stops containers, and releases egress; networks, volumes, and containers stay, and a record persisted as running restarts its container on the next `connect()`. `connect()` also starts a container that stopped by itself and rebuilds one that was removed outside Orsus on its remaining volumes. An Engine that does not answer is woken and asked once more. Commands and terminals that ran at the moment of a loss end; files stay.

**Helper connection.** `connect()` reads the helper digest from the image, opens one exec of `helperPath` with stdio attached, and gives `RemoteHelperClient` an `exec-stdio` transport whose data streams use the shared socket directory in `sockets` mode. In `admin-only` mode the container mounts a private tmpfs instead of a Host directory, and `openStream` runs `<bridgeRuntime> -e <script> <path> <streamLingerMs>` (or `<helperPath> stream-bridge <path> <streamLingerMs>` when `bridgeRuntime` is empty) in an Engine exec (no shell; the path is one argument, validated as absolute, canonical, inside the helper's socket root, and free of `:`, line breaks, and NUL), exposes the exec's stdio as a socket on a private local listener (an owner-only temporary directory, or an unguessable named pipe on Windows) that accepts one connection, and ends the exec when the stream closes. The helper's TLS-PSK authentication runs over that socket as on any carrier; an Engine failure while starting the exec, or a bridge that ends before sending any byte (its path is no socket, usually because the helper released the reservation while the exec was still starting), is a `TRANSPORT_STREAM_FAILED` that names no Host path and carries the bridge's last standard-error text. **Stream close.** Half-close runs both ways, because the Engine reports an exec's output ended only when its process exits. When the helper ends the socket of a stream only it produces (`stdout`, `stderr`, `terminal`), the bridge delivers the bytes received so far and exits, which ends the local socket; the owner of that socket then closes its side. The helper ends its side of `stdin` at once and of `control` while the Host may still write, so those bridges keep running until the Host ends the stream. A Host half-close leaves helper-only output streams open until the helper ends them. For `stdin` and `control`, the Host half-close starts `streamLingerMs`. The bridge exits when the helper closes its socket or the linger expires. After every stream close the Host asks the Engine whether the exec stopped within twice `streamLingerMs`; a bridge process that remains is ended through the container (a `/proc` scan for its exact command line, run with `bridgeRuntime`; the Engine API has no exec kill). When that fails, or `bridgeRuntime` is empty and the process remains, closing the channel or transport rejects with `TRANSPORT_STREAM_FAILED` after the rest of the teardown, and the process lives until the container stops. One session serves every handle of an environment. The Engine's multiplexed stream is decoded without a TTY; the last 2048 characters of stderr are kept as the exec's diagnostic.

**Probe and runtime service.** `probe()` and `ctx.containerRuntime` probe candidate sockets in `probeOrder` (honoring explicit `socketPath` or `DOCKER_HOST` first) via `/version` and `/info` bounded by `probeTimeoutMs`, classify `docker-desktop`, `colima`, `orbstack`, `podman-machine`, `podman-rootless`, `docker-engine`, `docker-desktop-wsl2`, and `custom` along with architecture, rootless/security metadata, and host CPU/memory capacity, and refuse Docker Engine `20.10.24` or older (newer than `20.10.24` is required so `--internal` networks omit a default route on Linux). When no runtime answers, detection returns `ENVIRONMENT_PROVIDER_UNAVAILABLE` with per-OS onboarding guidance (`darwin`: Docker Desktop or Colima; `win32`: Docker Desktop with WSL2; `linux`: Docker Engine or rootless Podman) and configured size presets without falling back to the Host; `ctx.containerRuntime` separates local container availability from other registered `ctx.environments` providers and exposes a narrow read-only remote via `createContainerRuntimeRemote`. Failure texts never contain the socket path or other Host paths; Engine error text stays on the error's `detail`.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Environment package](../environment/README.md): the `ctx.environments` service, leases, and host capacity limits.
- [Image catalog](../environment-images/README.md): digest-pinned `env-core`, `env-gui`, and `env-gpu` references and the shared cache volume.
- [Remote helper](../../ssh/remote-helper/README.md): the `exec-stdio` transport and the helper protocol used here.
- [Environments subsystem](../../../docs/subsystems/environments.md): lifecycle state machine and the provider interface.

<a id="model-experience"></a>
## Model Experience

### Docker environment provider

#### What the model sees

The `docker` provider registers no prompt text or tool schemas. Tools mounted over the bound environment keep their names and schemas.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Docker Engine must be newer than 20.10.24.** Docker Engine 20.10.24 and earlier on Linux add a default route on `--internal` networks; `probe()` refuses those versions.
- **Data streams use `sockets` mode on a Linux Engine and Engine execs elsewhere.** A Docker Desktop, OrbStack, Colima, or Podman-machine Engine runs in a virtual machine, so its bind mounts cannot carry Unix sockets back to the Host. There the provider runs in `admin-only` mode, and every process, terminal, and PTC stream costs one extra Engine exec and a local socket hop; it needs an image with `node` on its `PATH` (`env-core` and its derived images have it), or with `bridgeRuntime` empty a helper with the `stream-bridge` mode. In `sockets` mode the container user writes the Host-owned `0700` socket directory, so it must map to the Host user (the same numeric `user` on a native Linux Engine); rootless Engines remap it and need `admin-only`.
- **GPU passthrough needs NVIDIA hardware to verify end to end.** The unit tests check the Engine request and the refusal message; running `nvidia-smi -L` in a GPU container is an owner-local test (`tests/gpu.e2e.ts` with `ORSUS_ENV_GPU_IMAGE`). `gpuSeconds` counts reserved GPU time, not utilization.
- **No snapshots.** `snapshot()` and `restore()` fail with `ENVIRONMENT_UNSUPPORTED_OPERATION`; a container commit would miss the volumes that hold the work.
- **Environment volumes belong to one environment.** A volume kept by `keepVolumes` is not adopted by a later environment; use a `scope: 'owner'` volume to share data between environments.
- **A lost helper session is not repaired.** After a helper crash requests fail until the environment is suspended and leased again, and the Engine API has no exec kill, so a helper that ignores stdin EOF runs until its container stops.
- **Image integrity relies on the image.** The expected helper digest is read from the read-only image root, which a user without root cannot change; it does not prove the image was built from a trusted recipe.
- **Private registries are not supported.** Pulls send no registry credentials; load private images into the Engine first and set `pull: never`.
- **The tunnel needs an image whose relay has the tunnel mode.** `admin-only` runs `egress-relay.mjs --tunnel`; an image built before that mode (an older `env-core`) makes `start()` fail with `ENVIRONMENT_PROVIDER_UNAVAILABLE`. All connections of one environment share one exec's stdio, so throughput is what one Engine exec carries.
- **Egress configuration changes need a new container.** In `sockets` mode the relay ports, `relayCommand`, and the egress `socketRoot` are fixed in the container when it is created. In `admin-only` mode a port or `relayCommand` change applies at the next relay start, which is the next container start.
- **A failed `reconfigure()` leaves no container.** The old container is removed before the new one is created, so destroy and provision the environment again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
