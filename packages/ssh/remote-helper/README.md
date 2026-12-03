---
description: "Transport-agnostic remote-helper protocol, schemas, stream authentication, artifact verification, lease management and transport registry."
kind: "package-reference"
---

# @moonweaveai/dsh-remote-helper

English | [中文](README.zh.md)

## Summary

`dsh-remote-helper` owns the shared remote-helper wire protocol, Zod schemas, TLS-PSK stream authentication, artifact verification, lease expiry, `HelperTransport` seam, and the `ctx.remoteHelper` transport and connection registry. Concrete transports such as `@moonweaveai/dsh-ssh` implement `HelperTransport`, while `@moonweaveai/dsh-fs-remote-helper`, `@moonweaveai/dsh-subprocess-remote-helper`, and `@moonweaveai/dsh-sandbox-remote-helper` consume any named `RemoteHelperConnection`.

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

Mount `RemoteHelperService` to register transports (`registerTransport`), open transport-backed connections (`connect`), or publish named connections (`registerConnection`) for remote-helper providers. Providers resolve their `connection` name against `ctx.remoteHelper` first and fall back to the matching Cordis service name (such as `ctx.ssh`), so existing SSH compositions continue to work without extra wiring. A provider restarts and rebinds when its named connection is replaced or removed, as when the `ssh` plugin reloads. A name that matches neither logs a warning and the provider keeps waiting for it.

Implement `HelperTransport` (`kind`, `open(signal): Promise<HelperChannel>`, `close()`) to carry the framed RPC streams and raw data streams over a new carrier. `RemoteHelperClient` runs the versioned handshake, verifies the helper digest, runtime kind, and optional PTC bootstrap digest through `verifyHelperArtifact`, maintains the heartbeat loop through `startHelperHeartbeat`, and authenticates every data stream through `authenticateStream`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SshRpcPeer` frames bounded length-prefixed JSON messages with reserved capacity for heartbeats, close, process termination, and text-stream close. `authenticateStream` binds every data stream to its administrative-channel 256-bit pre-shared key under TLSv1.2 `PSK-AES256-GCM-SHA384` without sending the key as payload data.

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
- Additional transports (`exec-stdio` and `vsock`) attach to `HelperTransport` in follow-up work.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
