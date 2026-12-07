---
kind: upgrade-guide
description: "A loopback-only Host with the Space peer plugin now adds one local owner member to a Space that has no human owner."
---

# Local owner member is added automatically

English | [中文](guide.zh.md)

## Change

On a Host that accepts no remote authority and whose Web server, if any, is bound to a loopback address, loading `@moonweaveai/cantilune-experimental-space-peer-auth` now writes to Space data. When the selected Space has no active human owner member, the Host adds one `local-user` owner member named after the desktop user (`Owner` when the platform reports no name) and one activity row by actor `local-owner-bootstrap`. Organization pages then open without a Space sign-in.

The Host adds nothing when `localOwner.enabled` or the new `localOwner.bootstrap` is false, when several active Spaces exist without `localOwner.spaceId`, for an archived Space, or when the Space already has a human owner. The owner binding itself also requires a loopback Web server bind address now; a Host bound to a LAN address with empty `trustedHosts` no longer binds.

## Migration

1. To keep a Space without an automatic owner, set `localOwner.bootstrap: false` in the plugin `config`.
2. If you add your own owner member later, expect the binding to end until only one human owner remains, because two owners make the choice ambiguous. Remove the automatic member or pin `localOwner.principalId` and `localOwner.spaceId`.
3. Treat any authenticated API credential of a local Host as owner access to the Space.
