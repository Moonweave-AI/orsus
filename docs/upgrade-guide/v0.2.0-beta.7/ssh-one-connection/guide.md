---
kind: upgrade-guide
description: "Orsus uses one SSH connection per host, keeps it open for five minutes, and no longer needs ControlMaster or stream forwarding."
---

# Let SSH hosts use one connection

English | [中文](guide.zh.md)

## Change

Every step and every terminal used to be an SSH sign-in of its own on Windows, or needed a shared connection (`ControlMaster`) and forwarding (`-L`, stream forwarding) elsewhere. Now everything travels through one signed-in connection on all systems. It stays open for 300 seconds after its last use (`idleConnectionSeconds`), and the server is asked for a sign of life every 5 seconds instead of every 10.

A host can be removed from the list of Orsus. Your `~/.ssh/config` is never changed: a host that comes from it is hidden and can be shown again.

For developers: `HelperChannel.streamResetHint` is removed and `HelperChannel.started` is added.

## Migration

1. Remove server settings made only for Orsus, such as `AllowStreamLocalForwarding yes`; they are not needed any more.
2. To close connections at once after use, set `idleConnectionSeconds: 0` on the SSH environment plugin.
3. Open the host and press the connection test; it shows the time of one round trip.
