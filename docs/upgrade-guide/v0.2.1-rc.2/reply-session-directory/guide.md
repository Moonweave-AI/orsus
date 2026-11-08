---
kind: upgrade-guide
description: "ReplyRuntime.openSession replaces positional arguments with explicit Session directory selection."
---

# Explicit reply and task Session directories

English | [中文](guide.zh.md)

## Change

Custom `ReplyRuntime` implementations and callers must replace `openSession(mountWorkspaceId, existingSessionId)` with `openSession({ mountWorkspaceId, existingSessionId, unmountedCwd })`. A new unmounted worker dispatched by an ordinary conversation inherits that conversation's immutable directory. An explicit mount takes priority; reused Sessions retain their immutable directory. Other new Sessions use the Host default when `unmountedCwd` is null. Logical project identities grant no filesystem access, and current permission presets and sandbox rules still apply.

## Migration

1. Update custom implementations and calls using the [reply runtime](../../../../packages/api/space-controller/src/reply.ts) to the object argument. Pass a trusted initiating Session directory as `unmountedCwd`, or explicit `null` for the Host default; never derive it from model text or a logical project identifier.
2. Preserve mount precedence and the reused Session's directory. Keep the canonical directory check when reusing a mounted Session.
3. Verify that a new unmounted worker uses its initiating conversation's directory, an explicit mount uses its selected workspace, and reuse leaves the existing directory unchanged. Existing Session logs and workspace data need no migration.
