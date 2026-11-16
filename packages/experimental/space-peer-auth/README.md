---
description: "Bind resident profile calls to an existing human Space sign-in on native Web and browser Worker transports."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-peer-auth

English | [中文](README.zh.md)

## Summary

Bind resident profile and organization page calls to the active human Space sign-in. A Host that accepts only loopback authorities also binds its local owner to the Space's single human owner member without a prompt. A binding expires at the original sign-in deadline and ends immediately when that membership is removed. Each browser or Worker Client can switch its binding without changing the Host owner's other Remote calls.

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

With the Space UI mounted, password and SAML sign-in use this package’s optional Client provider to exchange the Host login. The Client keeps the binding only for the current Space, member, and Connection generation. A new sign-in, sign-out, Space switch, disconnect, or plugin unload ends local authorization and clears the selected member. If the release request cannot reach the Host, the binding still expires with the original login.

### Local owner binding

An unrestricted owner Peer of a Host whose Connection accepts no remote authority (`allowsRemoteAuthorities` is false, as on the desktop and a loopback Web Host) answers `verifiedSpaceMember` with the human owner member of the Space, and these pages need no sign-in. A Host with a non-loopback `trustedHosts` entry never binds, so remote Web users keep the explicit password or SAML sign-in.

```yaml
- name: '@moonweaveai/dsh-experimental-space-peer-auth'
  config:
    localOwner:
      enabled: true        # false keeps the explicit sign-in on every Host
      spaceId: '<space id>' # absent selects the only active Space; several active Spaces bind nothing
      principalId: '<id>'   # absent selects the only active human owner member; needs spaceId
```

The owner member is read from the Space registry at every call, so an archived Space, a removed owner, or a second owner (which makes the choice ambiguous) ends the binding on the next call. A Peer with an explicit sign-in keeps that member's identity, and a request that carries a proof header is never answered with the owner. The binding applies only to Peers of the same Host, never to unary-restricted or ended Peers.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [Host adapter](src/index.ts) exchanges the login for an independent Peer and a connection proof. The Host keeps proof and login hashes. The [Client adapter](src/client/index.ts) retains the proof in memory for its active identity and sends it only in exact-route or profile RPC headers. Home's read, `home/getToday`, and Inbox's `inbox/list` and `inbox/decide` are on that exact unary allowlist beside the resident profile routes and Space search. Planner's `planner/getView` and `planner/place`, the organization chart's `orgChart/getChart`, the signal radar's `signalsPage/listStories`, and the Workforce page's eleven `workforcePage/*` methods (`listCircles`, `listRequisitions`, `createRequisition`, `decideRequisition`, `listResidents`, `listArchived`, `previewOffboarding`, `startOffboarding`, `resumeOffboarding`, `proposeRehire`, `decideProposal`) are on that same allowlist. Dashboard pages add one route per call: `dashboardPage/list`, `dashboardPage/get`, `dashboardPage/create`, `dashboardPage/save`, and `dashboardPage/rewriteSummary`. Goals adds the read-only `goalsPage/getTree` route; its controller separately checks the configured Space id. The automation editor adds `automationsPage/list`, `automationsPage/save`, `automationsPage/deleteRule`, `automationsPage/test`, and `automationsPage/history`; its controller rechecks the caller and the authorizer, and `test` never performs an action. Knowledge adds `knowledgePage/ask`, `knowledgePage/saveAsPage`, and `knowledgePage/makeTask`. The chat page adds one route per call: `chatPage/listChannels`, `chatPage/getTimeline`, `chatPage/post`, `chatPage/convertToTask`, `chatPage/reassign`, `chatPage/freeze`, and `chatPage/escalate`. The form view adds `form/getEditor`, `form/saveSettings`, and `form/submit`. Profile method payloads carry business arguments. Space search accepts one query and returns up to eight ordinary page identities under the bound member’s current permissions. The Host uses the Space registry’s existing search, which reads the current authorized revision for each member body match. The controller reads the active Space member with `verifiedSpaceMember(invocation.peer)` and applies current persona-page permissions. The Host associates this identity with the exact Peer in memory. Session principals use their existing declared types. The bind response carries the remaining login lifetime. The browser deducts the time spent in the exchange, then ends the local lease using its monotonic clock.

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

Decision record, local owner binding: the Cantilune account gates the desktop application itself, and the Host owner already holds every Space action through the `owner` actor. The package therefore reads no account state; it derives the member from the loopback Connection and the Space roster, and requires no stored credential for that member. The transport resolver returns the transport Peer for a proofless request so the exact-route allowlist admits the owner without a proof. Rejected: a sign-in event cache (the account service emits no sign-in event), and a second shared bound Peer (it would let one connection act through another's Peer).

</details>
