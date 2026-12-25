---
description: "Desktop Host startup and shutdown over Electron's private Node IPC channel."
---

# Desktop Host

English | [中文](README.zh.md)

The Desktop Host runs the Desktop profile in a Node process owned by Electron. Electron sends `shutdown` over the private IPC channel. The Host disposes the profile, sends `shutdown-complete`, and closes the channel.

When Electron disconnects first, the Host waits for any pending profile startup and disposes the profile once. The Host exits explicitly with status `0` after successful disposal or `1` if startup or disposal rejects. A fixed five-second deadline starts when the Host detects the disconnect. If the deadline expires, the Host exits with status `1` and abandons pending cleanup. If Electron already requested shutdown, the in-progress profile shutdown can exit sooner under its existing deadline.
