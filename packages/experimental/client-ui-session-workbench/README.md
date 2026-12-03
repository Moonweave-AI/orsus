# `@moonweaveai/dsh-experimental-client-ui-session-workbench`

Dual-face Host and Client experimental plugin providing the Session right-sidebar workbench (`Start`, `Review`, `Open File`, and `Side Question`) alongside existing `Terminal` and `Browser` tabs.

## Host HTTP Routes

All routes are registered on `ctx.connection.fetch.register` and require authenticated requests. All filesystem and Git operations confine target paths strictly within the Session's resolved workspace `cwd`.

- `POST /api/workbench.file`: UTF-8 `write`, `create`, `mkdir`, and `delete` inside `cwd`.
- `GET /api/workbench.git.status?sessionId=...`: Branch, upstream, ahead/behind, and staged/unstaged/untracked status with `--numstat` counts.
- `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`: Structured unified diff hunks and raw diff output.
- `POST /api/workbench.git.act`: Stage, unstage, stage-all, unstage-all, and discard actions.
- `GET /api/workbench.proxy?url=...`: Bounded HTTP(S) HTML preview proxy for Browser tab fallback.

## Client Slots and Tabs

- `sidebar.right.tab.guide` chain replacement (`StartGuide`) with URL/file search bar, six-entry launcher, and live Session sections (`Subagents`, `Side Questions`, `Background Tasks`).
- `review` tab (`ReviewTab`) with unified/split diff modes, staging controls, and inline Comment-to-Chat.
- `files` tab (`WorkspaceFilesTab`) with workspace directory browsing, file creation/editing, and `⌘S` save.
- `side-chat` tab (`SideChatTab`) hosting a parallel DSH Session in the same workspace with promotion to main view.
- `sidebar.right.tab.document.actions` `Edit` button opening previewed workspace files in the `files` editor.
