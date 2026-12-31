---
description: "Bind resident profile calls to an existing human Space sign-in on native Web and browser Worker transports."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-space-peer-auth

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
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
```

With the Space UI mounted, password and SAML sign-in use this package’s optional Client provider to exchange the Host login. A browser that the Host binds to no member can list the Spaces and nothing else; the member sign-in opens by itself, once for each Space the person chooses. The Client keeps the binding only for the current Space, member, and Connection generation. A new sign-in, sign-out, Space switch, disconnect, or plugin unload ends local authorization and clears the selected member. If the release request cannot reach the Host, the binding still expires with the original login.

<a id="enterprise-browser-sign-in"></a>
### Enterprise browser sign-in

Mount this package on the native Web Host and set the deployed Web base URL on its plugin row. Keep the scheme, host, port, and optional reverse-proxy path that members use in their browsers.

```yaml
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
  config:
    saml:
      publicBaseUrl: https://orsus.example.com/
```

In the Space's identity settings, save its trusted IdP SAML metadata URL as `samlMetadataUrl`. Use HTTPS for the Web deployment, metadata, and IdP sign-in endpoint. Loopback HTTP is reserved for local development. The Host reads a single SAML 2.0 IdP entity with an HTTP Redirect sign-in endpoint and a signing certificate from that metadata. The endpoint must accept unsigned authentication requests. Configure the IdP with the public base URL, including its trailing slash, as the service provider entity ID and audience. Configure `<publicBaseUrl>space-sso/acs` as its HTTP POST assertion consumer URL. Sign both the response and the assertion and send a stable `NameID` that matches the directory's external member ID. The IdP assignment policy controls who can use SAML to join the Space as a member.

When deploying under a reverse-proxy path, forward `<publicBaseUrl>space-sso/` to the same Host's `/space-sso/` routes, stripping the public mount prefix just as for the Web application. Preserve the browser's `Origin` and cookies. Let the browser complete the full redirect flow in the same tab. `saml.attemptLifetimeMs` defaults to 300000, `saml.maxPendingAttempts` to 128 per Host, and `saml.metadataTimeoutMs` to 5000. Route startup, callback, and redemption to the same running Host. A Host restart or plugin reload asks the member to start sign-in again.

From the Space's member sign-in dialog, select enterprise SSO, complete the IdP challenge, and confirm the member name after returning. A successful redemption uses the same active membership and scoped peer exchange as a password sign-in. If the attempt expires or the IdP configuration changes, reopen sign-in. The callback requires a browser that accepts its secure same-site exception cookie for the cross-site IdP POST. SAML requires a native HTTP listener and the optional Space Client provider.

### Local owner binding

An unrestricted owner Peer of a Host whose Connection accepts no remote authority (`allowsRemoteAuthorities` is false, as on the desktop and a loopback Web Host) answers `verifiedSpaceMember` with the human owner member of the Space, and these pages need no sign-in. The Web server, when one is mounted, must also be bound to a loopback address: a Host bound to a LAN address never binds, even with empty `trustedHosts`, and neither does a Host with a non-loopback `trustedHosts` entry. Remote Web users therefore keep the explicit password or SAML sign-in. A Host without a Web server has no network listener and counts as local. Because the binding is read at every call, binding the Web server to a LAN address later ends it.

On such a local Host, any authenticated API credential acts as this owner: every unrestricted owner Peer that the Host admits (the desktop window, a browser on the same machine, and any other credential holder the Connection authenticates) is the Space owner member for these pages. Treat a local Host credential as owner access to the Space. Connection loss ends its callable lease. The Client can retain a presentation token for the previous owner during recovery. Authorization refusal, a new connection generation, or a membership change withdraws the token. A check that reaches no Host, or whose request the Client ends because it dropped the connection, keeps it.

```yaml
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
  config:
    localOwner:
      enabled: true        # false keeps the explicit sign-in on every Host
      spaceId: '<space id>' # absent selects the only active Space; several active Spaces bind nothing
      principalId: '<id>'   # absent selects the only active human owner member; needs spaceId
      bootstrap: true       # false never creates the owner member below
```

When the selected Space has no active human owner member, the Host provisions exactly one at load time: a `local-user` principal named after the desktop user (`Owner` when the platform reports no name), an active `owner` membership, and a Space activity row by actor `local-owner-bootstrap`. The registry write is single-flight and re-checks ownership inside its queue, so repeated or concurrent loads add one member. Nothing is provisioned when `enabled` or `bootstrap` is false, when `principalId` pins a member, when several active Spaces exist without `spaceId`, for an archived Space, for a Space that already has any human owner, or on a Host that is not loopback-only. Profiles with `localOwner.bindOrganization` or a pinned Space also provision a newly created matching Space. Organization binding persists its first authorized Space and checks the current owner on each use.

The owner member is read from the Space registry at every call, so an archived Space, a removed owner, or a second owner (which makes the choice ambiguous) ends the binding on the next call. Without a bound Space, `space/createSpace` still answers the owner's own Peer on a loopback-only Host, so a person without any Space can create one. A Peer with an explicit sign-in keeps that member's identity, and a request that carries a proof header is never answered with the owner. The binding applies only to Peers of the same Host, never to unary-restricted or ended Peers. The Client uses this owner lease only while the selected Space matches the identity returned by the Host. Switching Spaces aborts the earlier member projection.

The Client learns about the binding through the `spaceMemberSearch/localOwner` Remote, which answers `{ owner }` for the transport Peer (`null` when no binding applies) and ignores any proof header. On connection and after changes to Space membership or lifecycle, the optional Client provider `spaceLocalOwnerBinding` asks it and holds a lease while the Host reports an owner; the Space UI treats that lease as signed-in member access whenever no explicit sign-in exists, so Home, Inbox, Planner, and Automations load without the sign-in notice. A failed lookup is logged to the console with its Remote code and leaves the pages signed out. A removed owner or archived Space ends the binding on the next Host call; the Client refreshes the lease on the membership or Space event and keeps the owner's page on screen until the Host answers.

With an HTTP listener mounted, `spacePublicLinks` lets a verified Space owner publish or revoke a link to an exact saved text revision. `publishPageLink` returns a bearer URL once and replaces any prior link; `validDays` ends it after 7 or 30 days. `getPublicLink` reports status without returning the bearer. The URL uses the configured Web application address or the listener’s bind origin. The Client labels loopback addresses as local-only. Desktop IPC and Worker deployments without HTTP cannot serve public links. Missing and revoked document links return the same short message in English or Simplified Chinese, selected by the browser language preference. The page formats the document's text; a member, page, database, or file it refers to appears by its name or a general word, never by its id or as a link.

A link takes comments only when its owner turns them on (`publishPageLink` with `comments`, or `setPageLinkComments`); links are created without them. The page then lists the public comments and a plain form for a visitor without an account, with an optional name. It runs no script and shows no member, address or internal comment. A post is refused when it comes from another site, is not form-encoded, is empty or over the length limit, exceeds the hourly limit of the link or of the network address, or reaches the page's cap, and when the link is revoked, expired or has comments off. `publicComments` in the plugin configuration sets `maxTextLength` (2000), `maxNameLength` (60), `perLinkPerHour` (30), `perAddressPerHour` (10) and `maxPerPage` (200), and `trustedProxies` (none). The hourly counts are kept in memory. The address is that of the connecting socket, so behind a reverse proxy set `trustedProxies` to the proxy's IP addresses or CIDR ranges; without it the per-address limit covers all visitors together. Only a connection from a listed address has its `X-Forwarded-For` read, from the right and past listed proxies, because anyone else can write any value there; a value that is not a bare IP address (no port) leaves the socket address, and the standard `Forwarded` header is not read. IPv4-mapped addresses count as IPv4, and an IPv6 visitor is limited by the /64 network. An entry that is no address or range fails at load.

A [new Files Session](../../api/session-controller/README.md) requires a verified owner or administrator of the selected Space, an active mount and its writer host. A local owner binding works on first boot. Signing out of a registered account, switching Spaces or disabling automatic local owner binding leaves no implicit project access. It rejects a mismatched Workspace, a path belonging to another Space or a changed caller, then records the Session starter in the selected Space.

The [desktop takeover](../client-ui-environment-view/README.md) browsing permission is restricted to the current controller. In a Space, a signed-in caller must be an owner, admin or member. A guest's Session edit grant does not include this permission.

In a Session that belongs to a Space, the Host admits a send, stop, or answer from an owner, admin, or member only; a guest, a non-member, and an unidentified caller are refused with `remote-access/denied`. A member restores only their own Session, and an owner or admin restores any. While an account is signed in, the person at this computer acts with that account's role, and in a Space the account does not own the Host records the account where a request says `owner` and refuses a request that names another person. A Session outside every Space is shown in the earliest active Space, so a guest of that Space only reads it until an owner or admin grants access, and never restores it; other callers keep the Space owner's rights there, as does a Host without a signed-in account used at its own computer. A request for edit access names the Session by its title, or as an untitled Session; it never shows the Session id. A Session without a title is named with an empty title in edit requests, so each reader words it in their language.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [Host adapter](src/index.ts) exchanges the login for an independent Peer and a connection proof. The Host keeps proof and login hashes. The [Client adapter](src/client/index.ts) retains the proof in memory for its active identity and sends it only in exact-route or profile RPC headers. Member calls from Home, Inbox, Planner, resident profiles, the organization chart, and Workforce use the [exact unary route allowlist](src/protocol.ts). This includes pausing or resuming resident duty, circle history and archive actions, requisition review Sessions, and probation extensions and decisions. Each controller still checks the current member’s permissions for the action. Goals adds `goalsPage/getTree`, `goalsPage/createObjective`, `goalsPage/updateObjective`, `goalsPage/removeObjective`, `goalsPage/setArchived`, `goalsPage/addKeyResult`, `goalsPage/removeKeyResult`, and `goalsPage/checkIn`. The Goals controller checks the configured Space, active human write membership, objective ownership, and the permissions for the requested transfer or manual measurement. The automation editor adds `automationsPage/list`, `automationsPage/save`, `automationsPage/deleteRule`, `automationsPage/test`, and `automationsPage/history`; its controller rechecks the caller and the authorizer, and `test` never performs an action. Knowledge adds `knowledgePage/ask`, `knowledgePage/saveAsPage`, and `knowledgePage/makeTask`. The chat page adds one route per call: `chatPage/listChannels`, `chatPage/openDirect`, `chatPage/workContext`, `chatPage/getTimeline`, `chatPage/markRead`, `chatPage/getRunReply`, `chatPage/getAttachment`, `chatPage/listReferences`, `chatPage/post`, `chatPage/convertToTask`, `chatPage/reassign`, `chatPage/freeze`, and `chatPage/escalate`. The task preview adds `planner/getTask`. Organization governance adds `orgGovernance/getBoard`, `orgGovernance/dispatch`, and `orgGovernance/setFrozen`; its controller requires the organization owner. The [allowlist coverage test](tests/page-allowlist.host.spec.ts) records why each other method stays off the list. The form view adds `form/getEditor`, `form/saveSettings`, and `form/submit`. Profile method payloads carry business arguments. Space search accepts one query and returns up to eight ordinary page identities under the bound member’s current permissions. The Host uses the Space registry’s existing search, which reads the current authorized revision for each member body match. The controller reads the active Space member with `verifiedSpaceMember(invocation.peer)` and applies current persona-page permissions. The Host associates this identity with the exact Peer in memory. Session principals use their existing declared types. The bind response carries the remaining login lifetime. The browser deducts the time spent in the exchange, then ends the local lease using its monotonic clock.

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

Warning: with `localOwner.bootstrap` on (the default), loading this plugin writes to Space data: it adds one owner member and one activity row to an ownerless Space. A Space that later gains a second human owner stops binding because the choice is ambiguous.

Decision record, local owner binding: the Orsus account gates the desktop application itself, and the Host owner already holds every Space action through the `owner` actor. The package therefore reads no account state; it derives the member from the loopback Connection and the Space roster, and requires no stored credential for that member. The transport resolver returns the transport Peer for a proofless request so the exact-route allowlist admits the owner without a proof. The Client gates member pages before it calls the Host, so the Host binding alone left them on the sign-in notice; the Client therefore needs its own lease, taken from the `localOwner` answer. Rejected: a sign-in event cache (the account service emits no sign-in event), and a second shared bound Peer (it would let one connection act through another's Peer).

</details>
