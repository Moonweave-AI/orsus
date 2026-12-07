---
kind: upgrade-guide
description: "Project task and review execution now require the native subagent providers instead of creating ordinary root Sessions."
---

# Native project executions

English | [中文](guide.zh.md)

## Change

Project task and independent-review execution use native continuable children. Custom compositions mounting the Space Controller need the native runtime and the selected in-process provider. The shipped compositions already supply them. Task admission accepts fresh `spawn` or completed-context `fork`; an explicitly selected compatible Session retains its identity. Existing Session headers and historical evidence remain unchanged.

Internal execution records no longer appear as separate root conversation rows. Authorized search, task history, and native child navigation retain access. Existing user conversations reused for work remain ordinary conversation entries. Project ownership is retained in the separate `project_execution_sessions` storage domain.

## Migration

Background project dispatch now requires a model-capable project coordinator to record an execution-method decision. Configure `dispatchDecisionTimeoutMs` on Space Controller if the default 120000 ms does not suit the deployed model. A missing decision blocks the project; it no longer falls back to `spawn`. Retained native ancestors are recovered through their original owners automatically, within configured native depth and activation limits.

1. In custom `cordis.yml` compositions, mount `@moonweaveai/cantilune-subagent`, `@moonweaveai/cantilune-subagent-spawn-in-process` with `providerName: spawn`, and, when forks are offered, `@moonweaveai/cantilune-subagent-fork-in-process` with `providerName: fork`. Preserve your configured delegation and permission limits.
2. Route native child continuation through the existing native subagent APIs. Ordinary Session prompt and restoration APIs reject child ownership; do not rewrite headers to bypass them.
3. Dispatch a task, inspect its native parent/child link and project history, and continue the same child. Repeated admission of the same attempt must return its retained identity. An uncertain admission requires inspection of that identity, rather than starting a replacement conversation.
