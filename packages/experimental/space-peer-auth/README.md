---
description: "Bind resident profile calls to an existing human Space sign-in on native Web and browser Worker transports."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-peer-auth

English | [中文](README.zh.md)

## Summary

Bind resident profile calls to the active human Space sign-in. A binding expires at the original sign-in deadline and ends immediately when that membership is removed. Each browser or Worker Client can switch its binding without changing the Host owner's other Remote calls.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount it beside the resident profile controller in a Host composition that provides Connection and the Space registry.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-space-peer-auth'
```

In the Client, call `bindSpacePeer(connection, token, signal)` from `@moonweaveai/dsh-experimental-space-peer-auth/client` with the token returned by Space sign-in. Keep the signal tied to the selected identity. Abort it on sign-out, identity switch, or disposal. The returned asynchronous function also releases the binding. If release cannot reach the Host, Client authorization ends locally and Host authorization still expires with its source login.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [Host adapter](src/index.ts) exchanges the login for an independent Peer and a connection proof. The Host keeps proof and login hashes. The [Client adapter](src/client/index.ts) retains the proof in memory for its active identity and sends it only in exact-route or profile RPC headers. Profile method payloads carry business arguments. The controller reads the active Space member with `verifiedSpaceMember(invocation.peer)` and applies current persona-page permissions. The Host associates this identity with the exact Peer in memory. Session principals use their existing declared types.

The Host Network Inspector observes outbound Fetch. The native Web bridge and browser Worker tunnel deliver these requests through their inbound adapters. Browser developer tools can display the browser's own requests.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Client Connection](../../client/connection/README.md) for the carrier and request trust.
- [Space registry](../../workspace/space/README.md) for login and membership.
- [Remote access](../../api/remote-access/README.md) for Gateway authorization.

<a id="model-experience"></a>
## Model Experience

None, as the package authenticates human profile requests on Connection.

#### KV Cache effect

The model request prefix stays unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Scoped identity travels on native Web and browser Worker unary requests. Streams, raw Gateway calls, and decoded-only Client carriers cannot carry the proof.
- Worker authentication requires an existing Space login. Fresh password sign-in depends on the Space Host's scrypt and constant-time comparison APIs.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
