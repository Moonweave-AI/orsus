---
description: "Transport-agnostic remote-helper protocol, schemas, stream authentication, artifact verification, lease management and transport registry."
kind: "package-reference"
---

# @moonweaveai/orsus-remote-helper

English | [中文](README.zh.md)

## Summary

`orsus-remote-helper` owns the shared remote-helper wire protocol, Zod schemas, TLS-PSK stream authentication, artifact verification, lease expiry, `HelperTransport` seam, and the `ctx.remoteHelper` transport and connection registry. Concrete transports implement `HelperTransport`: `ssh` in `@moonweaveai/orsus-ssh`, and `exec-stdio` and `vsock` in this package, while `@moonweaveai/orsus-fs-remote-helper`, `@moonweaveai/orsus-subprocess-remote-helper`, and `@moonweaveai/orsus-sandbox-remote-helper` consume any named `RemoteHelperConnection`.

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

Mount `RemoteHelperService` to use the pre-registered `exec-stdio` and `vsock` transports, register additional transports (`registerTransport`), open transport-backed connections (`connect`), or publish named connections (`registerConnection`) for remote-helper providers. Providers resolve their `connection` name against `ctx.remoteHelper` first and fall back to the matching Cordis service name (such as `ctx.ssh`), so existing SSH compositions continue to work without extra wiring. A provider restarts and rebinds when its named connection is replaced or removed, suppressing the unresolved-connection warning across `followConnection` restarts; an initially missing name logs a warning and keeps waiting for it.

Implement `HelperTransport` (`kind`, `open(signal): Promise<HelperChannel>`, `close()`) to carry the framed RPC streams and raw data streams over a new carrier. `RemoteHelperClient` runs the versioned handshake, verifies the helper digest, runtime kind, and optional PTC bootstrap digest through `verifyHelperArtifact`, maintains the heartbeat loop through `startHelperHeartbeat`, and authenticates every data stream through `authenticateStream`. If a connected stream resets during authentication, `HelperChannel.streamResetHint` can supply safe troubleshooting guidance for `TRANSPORT_STREAM_FAILED`. Cancellation, authentication deadlines and other TLS errors keep their original diagnostics.

This package ships two carriers. `ExecStdioTransport` runs administrative RPC over the stdio of an `ExecSession` that the environment provider opens, negotiates `socketRoot` during `hello` so the helper allocates per-session sockets inside the bind-mounted host directory (default guest path `/run/orsus-helper`), and dials data streams over those Unix sockets. `VsockTransport` dials a guest vsock port for the administrative channel and one port per data stream, whose number is the suffix of the helper-published path `<root>/vsock-<port>`; `hybridVsockDialer` serves Firecracker and Cloud Hypervisor host sockets, while Apple Virtualization providers supply their own `VsockDialer`. Resolve settings with `resolveExecStdioTransportConfig` or `resolveVsockTransportConfig` before constructing a transport; every field is explicit, and paths, deadlines, and ports are validated at load.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SshRpcPeer` frames bounded length-prefixed JSON messages with reserved capacity for heartbeats, close, process termination, and text-stream close, raising typed `RemoteHelperTransportError` failures labeled by transport kind with unconfirmed-outcome notices on disconnect or corrupt frames. `authenticateStream` binds every data stream to its administrative-channel 256-bit pre-shared key under TLSv1.2 `PSK-AES256-GCM-SHA384` without sending the key as payload data. `isConnectionLoss(error)` tells a lost connection from an answer of the helper, also when it is the cause of another error. Time the computer spent asleep does not count against the lease.

Every carrier keeps the TLS-PSK stream authentication and artifact verification of `RemoteHelperClient` unchanged, so the carrier is trusted only to move bytes. `ExecStdioTransport` and `hybridVsockDialer` additionally verify host socket and directory ownership, non-group/world-writable permissions, and non-symlink socket entries while omitting host filesystem paths from thrown error messages. The administrative channels have no authentication of their own: exec-stdio relies on the provider's exec session and vsock on the guest port being bound only by the helper image. Each transport opens one channel, does not reconnect, bounds teardown quiescence by `requestTimeoutMs`, and reports an unconfirmed outcome on unexpected loss.

`parseBridgeArguments` and `runStreamBridge` implement the helper executable's `stream-bridge <path> [<linger ms>]` mode: stdio is copied to the helper stream socket at the absolute, canonical path (no `:`, line breaks, or NUL) that must be a socket owned by the helper user, and a provider whose Engine cannot deliver Unix sockets to the Host runs it in an exec to carry a data stream. Half-close runs both ways: when the socket's peer ends the socket of a stream only the helper produces (`stdout`, `stderr`, `terminal`), the bridge delivers the bytes received so far and exits, because the Engine reports an exec's output ended only when its process exits. A Host half-close leaves helper-only output streams open until the helper ends them. For `stdin` and `control`, the bridge exits when the socket closes or the optional linger expires after the Host half-close.

`HelperLease` owns helper-side inactivity expiry and cancels cleanly on shutdown. `RemoteHelperClient` never reconnects or replays an ambiguous mutation after transport loss; disposal sends `close` when reachable, destroys TLS streams before their raw sockets, and awaits channel and transport quiescence.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [SSH subsystem](../../../docs/subsystems/ssh.md) — shared execution coordinates, transport semantics and Cordis API.
- [SSH connection](../ssh/README.md) — OpenSSH `HelperTransport` implementation and deployment prerequisites.

-----

<a id="model-experience"></a>
## Model Experience

None, as framing, stream authentication, artifact verification and connection registration are private transport internals; tool consumers own every model-visible surface.

#### KV Cache effect

This package contributes no request-prefix content. Its consumers own model-visible tools and results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The wire protocol remains POSIX-oriented; Windows helper endpoints are not supported.
- Transport loss leaves in-flight remote operations unconfirmed and never replays them automatically.
- The installed helper does not yet publish `vsock-<port>` stream paths or listen on a vsock administrative port; `VsockTransport` is verified against a fake helper until the guest image work lands.
- Real-environment acceptance for `exec-stdio` is opt-in: `ORSUS_EXEC_STDIO_TEST_CONFIG` names an exec command and bind-mounted directory, and the test skips without it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
