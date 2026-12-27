---
kind: upgrade-guide
description: "Orsus now copies Node.js into ~/.cache/orsus on an SSH server that has no suitable version."
---

# Expect Node.js to be copied to SSH servers

English | [中文](guide.zh.md)

## Change

Before, an SSH server without a suitable Node.js (22.14 or later, 23.7 or later on the 23 line) gave files only. Now, when Orsus finds none, your computer downloads Node.js 24.24.0 from nodejs.org, checks its SHA-256, and sends the program and licence over SSH into `~/.cache/orsus/node-24.24.0`. This needs no administrator rights. A server that cannot run it (musl, glibc older than 2.28, macOS older than 13.5, another processor, too little space, `noexec`) is still served for files only; the profile view names the cause in `limit`, and the agent is told before its first command through the `notice` field of the `environment/bound` and `environment/changed` events.

## Migration

1. Where software may not be copied to a server, install a suitable Node.js there yourself before connecting.
2. Allow your computer to reach `https://nodejs.org/dist/`.
3. Delete `~/.cache/orsus` on the server to remove the copy.
4. Verify by connecting and running a command in the workspace.
