---
kind: upgrade-guide
description: "Shells, terminals and interpreters can no longer be allowed for good in computer use, and a refusal now lasts until a person writes."
---

# Review lasting computer-use access

English | [中文](guide.zh.md)

## Change

“Always allow” is no longer offered for programs that run other programs, such as shells, terminals, Python, Node.js, Java, Electron and File Explorer, on any system. A saved `allowedApps` entry for one is not honoured, so Orsus asks again. On Windows and Linux an application with a verifiable identity can now be allowed for good. New entries carry `grantedAt` (epoch milliseconds).

A “Deny” now lasts until a person writes in the conversation that was asked; a new automated job or an agent’s message no longer clears it. Settings › Computer use lists saved apps with Remove. The settings snapshot adds `allowedApps`, and the update patch accepts `removeAllowedApp`, from the Host owner only. The approval question carries `intent.kind: "app-access"` with `app`, `path`, `allApps` and `delegate`.

## Migration

1. Do not rely on a saved entry for a shell or interpreter; allow it for each task.
2. Programs that answer questions: keep sending the option label; read `intent` to word the question.
3. Verify by asking an agent to use such a program: no “Always allow” option appears.
