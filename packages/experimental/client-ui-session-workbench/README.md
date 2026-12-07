---
description: "Session right-sidebar workbench: Start launcher, Git Review, Workspace Files editor, and parallel Side Question chat."
kind: "package-reference"
---

# `@moonweaveai/cantilune-experimental-client-ui-session-workbench`

English | [中文](README.zh.md)

## Summary

Dual-face Host and Client experimental plugin providing the Session right-sidebar workbench (`Start`, `Review`, `Open File`, and `Side Question`) alongside existing `Terminal` and `Browser` tabs.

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

### Host HTTP Routes

All routes are registered on `ctx.connection.fetch.register` and require authenticated requests. All filesystem and Git operations confine target paths strictly within the Session's resolved workspace `cwd`.

- `POST /api/workbench.file`: UTF-8 `write`, `create`, `mkdir`, and `delete` inside `cwd`. For a Session bound to an isolated environment, `write` and `create` go through the environment's helper connection, and `mkdir` and `delete` answer 501.
- `GET /api/workbench.environment?sessionId=...`: the environment the Session's Agent is bound to (id, provider, operating system, workspace path, where user terminals run, and supported file operations), or `environment: null` for the Host world. A bound Agent whose lease ended, and a Session whose log or resident charter names an isolated environment but has no live Agent or binding, answer 503 with code `environment-not-running`; the Files and Terminal tabs then show that the environment is not running and never list Host files.
- `GET /api/workbench.environment.list?sessionId=...&path=...` and `GET /api/workbench.environment.read?sessionId=...&path=...`: directory listing and UTF-8 file text (at most 4 MiB) inside the bound environment's workspace. Paths are confined to that workspace; a Session in the Host world answers 409.
- `GET /api/workbench.git.status?sessionId=...`: Branch, upstream, ahead/behind, and staged/unstaged/untracked status with `--numstat` counts.
- `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`: Structured unified diff hunks and raw diff output.
- `POST /api/workbench.git.act`: Stage, unstage, stage-all, unstage-all, and discard actions.
- `GET /api/workbench.proxy?url=...`: Bounded HTTP(S) HTML preview proxy for Browser tab fallback.

### Client Slots and Tabs

- `sidebar.right.tab.guide` chain replacement (`StartGuide`) with URL/file search bar, six-entry launcher, and live Session sections (`Subagents`, `Side Questions`, `Background Tasks`).
- `review` tab (`ReviewTab`) with unified/split diff modes, staging controls, and inline Comment-to-Chat.
- `files` tab (`WorkspaceFilesTab`) with workspace directory browsing, file creation/editing, and `⌘S` save. In a Session bound to an isolated environment it lists and edits the environment's workspace (for example `/workspace`), names the provider and path in its toolbar, and hides folder creation and deletion; it lists nothing until the environment lookup answers and shows the refusal instead of Host files when the environment is unreachable.
- `sidebar.right.pane.tab.context` line for the `terminal` kind (`EnvironmentContext`) that states whether the Terminal tab runs in the bound environment or still on the Host.
- `side-chat` tab (`SideChatTab`) hosting a parallel DSH Session in the same workspace with promotion to main view.
- `sidebar.right.tab.document.actions` `Edit` button opening previewed workspace files in the `files` editor.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half serves the routes from [`src/index.ts`](src/index.ts), with path confinement in [`src/cwd.ts`](src/cwd.ts), environment routes in [`src/environment.ts`](src/environment.ts), file operations in [`src/files.ts`](src/files.ts), Git commands in [`src/git.ts`](src/git.ts), and the preview proxy in [`src/proxy.ts`](src/proxy.ts). The Client half registers the slots and tabs from [`src/client/index.ts`](src/client/index.ts).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Packages overview](../../README.md) lists the package groups.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `ctx.conversation.send`, `ReviewTab` submits inline comments formatted as `<path>` or `<path>:<line>` plus the comment text as ordinary user messages, and `SideChatTab` hosts a parallel Session whose messages reach the model through normal user submission; this package registers no system prompts or tools.

#### KV Cache effect

None directly; submitted review comments append ordinary user turns without rewriting earlier prompt tokens, and Side Question runs in an independent Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Size limit** — File writes and the preview proxy each cap content at 4 MiB.
- **Preview proxy** — The proxy serves HTML previews only and is a fallback for pages that refuse embedding.
- **Environment files** — Folder creation and deletion are unavailable inside an environment because the helper protocol has no such operations. A Session without a live Agent reads the Host workspace only when neither its log nor its resident charter names an isolated environment; the Terminal tab runs in the environment only when the Agent's realm mounts the environment's subprocess provider, which the context line reports.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
