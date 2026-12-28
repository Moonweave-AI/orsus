---
description: "Session right-sidebar workbench: New tab page, Session summary, Git Review, Workspace Files editor, and parallel Side Question chat."
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-client-ui-session-workbench`

English | [中文](README.zh.md)

## Summary

File and review tabs keep loaded content visible after a failed operation. Dismissing its banner leaves the data and drafts intact.

Dual-face Host and Client experimental plugin providing the Session right-sidebar workbench (the new-tab page, `Review`, `Files`, and `Side chat`) alongside existing `Terminal` and `Browser` tabs. The Side Question field shows the access mode of its own Session through the composer's permission control (`conversation.side.permission`): the mode icon, with its name when the panel is wide enough, and the same mode menu.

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
- `GET /api/workbench.environment.list?sessionId=...&path=...` and `GET /api/workbench.environment.read?sessionId=...&path=...`: directory listing and UTF-8 file text (at most 4 MiB; a larger file answers 413 with code `file-too-large`) inside the bound environment's workspace. Paths are confined to that workspace; a Session in the Host world answers 409.
- `GET /api/workbench.git.status?sessionId=...`: Branch, upstream, ahead/behind, and staged/unstaged/untracked status with `--numstat` counts. Only files inside the Session's workspace folder are reported, with paths relative to it, also when the repository starts above that folder; the actions below have the same reach.
- `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`: Structured unified diff hunks and raw diff output.
- `POST /api/workbench.git.act`: Stage, unstage, stage-all, unstage-all, and discard actions. A Session without a recorded directory answers 404; the read routes above fall back to the sandbox root.
- `GET /api/workbench.snapshot.match?sessionId=...&snapshot=...`: whether restoring a snapshot would leave every workspace file as it is.
- `GET` and `POST /api/workbench.worktree`: the Session's worktree and the branches it can open; `open`, `leave`, and `remove` change it. Only the connection's owner reaches it, it is refused while a turn runs and for isolated environments, and the Session's file, Git, and snapshot routes then use the worktree. `open` with `create` and `carryFrom: <sessionId>` starts the new branch at that Session's HEAD and copies its current files, tracked or not ignored, into the worktree as uncommitted changes without changing the source folder, index, or stash list; if copying fails, the worktree and branch are removed again. A source folder that is a sparse checkout is refused.

### Host service `ctx.sessionSnapshots`

`capture(sessionId)` saves the files of a Session's workspace that Git tracks or does not ignore, and `restore(sessionId, id)` makes the workspace match a saved state and returns an id for the state it replaced. `matches(sessionId, id)` compares the workspace with a saved state and stores nothing. `sharing(sessionId)` lists other live Sessions currently mounted on the same workspace folder so callers can refuse or notify them before a restore. Each returns a typed result. A snapshot is a commit under `refs/orsus/checkpoints/`; the index, HEAD, branches, stash, and config stay as they are and no hook runs.

`capture` accepts an abort signal and file and byte limits, `release(sessionId, id)` deletes a saved state, and a restore into another checkout of the repository is refused with `workspace-changed`.

A restore writes and deletes only what differs, only inside the workspace, never through a symlink out of it, and leaves ignored files and nested repositories as they are. When a write would destroy a file that no snapshot holds, it returns `would-overwrite` and changes nothing. It is refused for a directory outside a Git work tree, a directory the repository ignores, a Session without a recorded directory, and a Session whose files are in an isolated environment. When a restore fails part way it puts the earlier files back, and returns `restore-incomplete` with their snapshot id if it cannot.

### Client Slots and Tabs

- `sidebar.right.tab.guide` chain replacement (`StartGuide`): a search bar for files and addresses, matching workspace files through the Host file search, the Files, Browser, Side chat and Terminal tools, and suggestions: the loopback address a running background task last printed, up to two changed files from the Git working tree, and a Review link with the change count on the Suggested heading's line. Typing filters the changed files; Enter opens an address in the Browser tab, the first matching file, the matching site, or else the Files tab filtered by the text.
- The Session summary button on the Conversation header shows a quiet mark while collaborating agents run, and opens the summary panel with plan, changes, collaborating agents, background processes, latest output and sources; a turn's change link shows that turn's recorded changes on the changes page; a failed Git status is shown, and edit controls need prompt access.
- `review` tab (`ReviewTab`) with unified/split diff modes, staging controls, and inline Comment-to-Chat. Discarding asks first and names what is lost: the unstaged lines of a tracked file, or the whole of an untracked one.
- `conversation.composer.project` (`ProjectSeat`): the composer footer's project name as a button that opens the `files` tool. A workspace given a title of its own is named by that title instead of its folder name.
- `files` tab (`WorkspaceFilesTab`) with workspace directory browsing, file creation/editing, and `⌘S` save; deleting a file asks first. A rename onto an existing name is refused. Upload takes several files; for names already taken it asks once whether to replace them, keep both under numbered names, or cancel those files. The editor holds the file's exact text (final newline, CRLF line ends and, for Host files, a byte order mark) from a complete read; line ends an edit inserts take the file's most frequent one. A file over the Host's `maxFileBytes` is not editable: it shows its first page read-only, or only a message when no page can be read. A save of a Host file carries the version that was read and is refused when the file changed since; environment files have no version. The open file stays while the tab is open, also when another tab or a new conversation view replaces its body; a page reload forgets them. Unsaved edits are kept per Session, file system and path until saved or discarded, across closing the file, the tab or the page; at most `drafts.maxFiles` files (default 20) and `drafts.maxBytes` bytes of storage (default 4 MiB) are stored, both set under `config` on the package's cordis.yml row. A draft over a bound stays in memory and the tab names the oldest files whose drafts would have to be discarded; they are discarded only when the member chooses that. A draft held in memory, over a bound, rejected by storage or holding a NUL character, makes leaving the page ask first. Deleting a Session keeps its drafts, because a deleted Session can be restored from the archive. A notice says when the file changed after the edit began. The tree sits on the right, and below 570px the tab shows either the tree or the open file. New file, New folder, Upload file and Refresh are in the tree's context menu (right click, the menu key or Shift+F10; a button beside the search field on touch screens); from a row they act inside that row's folder. The tree hides `.git`, opens the first folder that holds changes, and marks changed files `M`, `A` or `U` from the Git status (Host files only). The editor numbers its lines and wraps long ones. In a Session bound to an isolated environment it lists and edits the environment's workspace (for example `/workspace`), names the provider and path above the tree, and hides folder creation and deletion; it lists nothing until the environment lookup answers and shows the refusal instead of Host files when the environment is unreachable. Unsaved edits of a deleted Session are discarded; archiving keeps them.
- `sidebar.right.pane.tab.context` line for the `terminal` kind (`EnvironmentContext`) that states whether the Terminal tab runs in the bound environment or still on the Host.
- `side-chat` tab (`SideChatTab`) hosting a parallel Orsus Session in the same workspace (an unused one shows no new-session page). When the main Session belongs to an agent, the side chat answers as that agent, under its limits and with the main Session's model; if the Host refuses either, the new Session is deleted and the tab offers a retry. Reopening Side chat from the tool panel resumes the last selection recorded for that parent Session if its page has closed and no other side chat is still opening. A new tab starts a separate conversation when another open tab holds that selection. Older selections without a confirmed page remain available in history. Use Side chat history to switch by number and title, or New side chat (+) for an independent conversation. After a restart, a restored tab keeps its own selection. The local index saves only page and Session IDs. The child Session owns the conversation and also appears in regular history. An inaccessible child offers a retry without replacing its history. A one-line field asks the question and stops a running answer; the Session's model, access mode and attachments are available after `Open in main view`. `Move to conversation` puts the latest question into the main composer without sending it.
- `artifacts` tab (`ArtifactsTab`) listing the files the Session presented or changed, each opening to its current text.
- `sidebar.right.tab.document.actions` `Edit` button opening previewed workspace files in the `files` editor.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half serves the routes from [`src/index.ts`](src/index.ts), with path confinement in [`src/cwd.ts`](src/cwd.ts), environment routes in [`src/environment.ts`](src/environment.ts), file operations in [`src/files.ts`](src/files.ts), Git commands in [`src/git.ts`](src/git.ts), and snapshots in [`src/snapshots.ts`](src/snapshots.ts). The Client half registers the slots and tabs from [`src/client/index.ts`](src/client/index.ts).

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

- **Size limit** — File writes cap content at 4 MiB.
- **Snapshot content** — Ignored files, nested repositories, empty directories, and permissions other than the executable bit are not saved. Git attributes that convert or filter files apply on capture and restore.
- **Snapshot retention** — A ref under `refs/orsus/checkpoints/` stays until its owner calls `release`.
- **Other writers** — A restore does not stop background processes or other Sessions that write to the same directory; callers use `sharing(sessionId)` to refuse or notify co-located live Sessions.
- **Environment files** — Folder creation and deletion are unavailable inside an environment because the helper protocol has no such operations. A Session without a live Agent reads the Host workspace only when neither its log nor its resident charter names an isolated environment; the Terminal tab runs in the environment only when the Agent's realm mounts the environment's subprocess provider, which the context line reports.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
