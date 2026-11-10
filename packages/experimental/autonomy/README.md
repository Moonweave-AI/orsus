---
description: "Autonomy matrix enforcement for resident agents: tool action classes, the tools/pre-execute gate, and out-of-level actions as inbox drafts or approvals."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-autonomy

English | [中文](README.zh.md)

## Summary

`ctx.autonomy` applies a resident's charter autonomy matrix to each tool call. The effective level is the lowest of the charter, duty, and task limits for that action class. Untrusted input caps the level at L1. The policy rejects at L0, drafts at L1, requests approval at L2, runs and reports at L3, and runs at L4. The tool executor rechecks the policy before dispatch.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose it when residents act on their own and a human must stay in control of external sends, merges, deployments, spending, and workforce changes. Calls from Agents that are not live residents, and agent-less calls, pass through unchanged. Charter amendments that raise a level above the policy caps (external send, merge/deploy, and spend at L2; workforce at L1) are rejected by the resident package, not here.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-autonomy'
  config:
    mergeDeployPatterns:
      - '\bgit\b[^;&|\n]*?\b(?:push|merge)\b'
      - '\bdeploy\b'
```

| Field | Default | Meaning |
|---|---|---|
| `mergeDeployPatterns` | git push/merge, `gh pr merge`/`release`/`workflow run`, package publish, `docker push`, `kubectl apply/rollout/delete`, `terraform apply`, `deploy` | Case-insensitive regular expressions. A shell command matching one is `merge-deploy`. An invalid expression fails at load with `AutonomyConfigInvalid`. |

The plugin requires `tools`, `residentCharters`, and `workingDirectory`.

### Using the service

`ctx.autonomy` is an `AutonomyService`:

| Method | Purpose |
|---|---|
| `declare(toolName, actionClass)` | Gives a tool its action class; the disposer removes it. |
| `registerClassifier(classifier)` | Classifies dynamically, for example an MCP server's class from the app center; asked before declarations. |
| `registerWriteScope(resolver)` | Adds directories beyond the Session worktree that residents may write. |
| `registerInbox(port)` | Provides `postDraft` and `postReport`; at most one provider, else `AutonomyInboxConflict`. |
| `bindTurn(session, turn)` | Sets the duty (`{ id, autonomy }`) and task override of the Session's current turn. |
| `noteInput(session, trust)` | Records the trust of an input; `untrusted` caps at L1 until a `verified` input arrives. |
| `classify(agent, toolName, input, charter)` | Returns `{ kind: 'class', actionClass }` or `{ kind: 'scope-violation', reason }`. |
| `evaluate(agent, toolName, input, charter)` | Returns every level that produced the effective level. |
| `inbox()` | Returns the registered inbox port, if any. |

<a id="understand-the-implementation"></a>
## Understand the implementation

### Classification

An out-of-scope path in a built-in tool always denies the call. For the action class, dynamic classifiers take priority (latest first), followed by declarations and built-ins.

| Calls | Class |
|---|---|
| `write`, `edit`, `str_replace_editor` (not `view`) inside the permitted directories | `write-domain` |
| The same outside them, or without a readable path | scope violation |
| `bash`, `pwsh` matching a merge/deploy pattern with a permitted working directory | `merge-deploy` |
| Other shell commands with a permitted working directory | `write-domain` |
| Shell commands with a working directory outside the permitted directories | scope violation |
| `read`, `read_image`, `grep`, `glob`, `web_search`, `web_fetch`, `str_replace_editor view` | `read` |
| `todo_write` | `task` |
| Everything else, including MCP tools without a declared class | `external-send` |

The permitted directories are the Session worktree plus the directories from `registerWriteScope`. A missing shell `workdir` uses the Session worktree. The path check is lexical. Symlinks and directory changes inside a command require sandbox enforcement. The merge/deploy patterns match shell text and can miss indirect commands or flag a commit message that mentions push or merge.

### Levels

The effective level is `min(charter.autonomy[class], duty level, task override)`; while a turn carries untrusted input the result is at most 1. A scope violation uses no level.

| Level | Result |
|---|---|
| L0 | Tool error `AUTONOMY_L0`; nothing runs. |
| L1 | `postDraft` stores the attempted action; the tool error `AUTONOMY_DRAFTED` names the draft id. Without an inbox, or when it fails, the error is `AUTONOMY_NO_INBOX` or `AUTONOMY_DRAFT_FAILED`. |
| L2 | The policy requests approval through the approval service. The executor requires an `allowed-once` grant for the current charter revision, duty, class, and level. |
| L3 | When a call reaches dispatch, `postReport` receives the action and its final error status after `tools/result`. A report failure is logged. Without an inbox the call waits for approval as at L2. |
| L4 | The call runs. |

The prepended `tools/pre-execute` policy handles drafts and approvals. The executor guard can deny a call even if another listener allows it. Each nested tool call inside `run_code` is checked separately from the outer transport.

### Seams

The inbox port is the consumer side of the human-inbox package. A provider calls `registerInbox`. The duty package calls `bindTurn` and `noteInput` when it opens a turn, because it knows the duty and the event trust; without those calls the effective level is the charter level, untrusted input is not detected, and a duty is not applied. Tool packages call `declare` for their own tools. Each registration returns a disposer that affects only that registration, even when another registration reuses the same value.

<a id="further-exploration"></a>
## Further Exploration

- [`resident`](../resident/README.md) owns the charter, action classes, and policy caps.
- [`duty`](../duty/README.md) admits the turns this package limits.

<a id="model-experience"></a>
## Model Experience

### Tool denials

#### What the model sees

A rejected call returns a tool error that names the tool, its action class, and the level, or the out-of-scope path. A drafted call says it was saved as an inbox draft with its id and that it did not run. An approval-gated call waits for the human; if refused, the model sees the refusal text. Arguments that claim approval have no effect.

#### Token effect

None until a call is rejected; each rejection adds one short tool error.

#### KV Cache effect

No prompt text is added, so the cached prefix is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog:

- **No inbox provider yet** — The `human-inbox` package (P2-B6) must call `registerInbox`; until then L1 denies and L3 asks for approval.
- **Turn context is not bound by the duty package yet** — `bindTurn` and `noteInput` have no caller in `duty`, so duty and task levels and the untrusted cap apply only when a caller binds them.
- **Domain scopes are not resolved to paths** — Charter `domains` name Space pages and project objects. Only the Session worktree and registered resolvers define writable directories.
- **Tool declarations** — Tools other than the built-in names (for example memory and resident tools) are `external-send` until their packages call `declare`.
- **State is in memory** — Turn context and untrusted flags are per Host process and are not persisted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
