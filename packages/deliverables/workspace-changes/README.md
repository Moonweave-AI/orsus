---
description: "Summarize each top-level turn's changed files from git working-tree snapshots and whole-file captures around file-tool edits, announce them with a workspace/changes Session event, and serve the summary and per-file comparisons while the Session lives; configuration, repository requirement, and coverage rules."
kind: "package-reference"
---

# @moonweaveai/orsus-workspace-changes

English | [中文](README.zh.md)

## Summary

This plugin summarizes which files each top-level turn changed, with per-file line counts, and serves each listed file's turn-start and turn-end comparison. It diffs git snapshots of the working tree and copies every file a file tool edits before its first edit and at turn end. Without a repository or git, only file-tool edits are listed. The Session log receives one `workspace/changes` event naming the turn and, for a turn with a snapshot, one `workspace/restore-point` event that a restore can return to; summaries, comparisons, and snapshots stay on the Host until the Session is disposed. The Web card renders them.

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

The shipped Web bundle mounts this plugin. Mount it in any composition with the `subprocess` capability and a git executable on the Host:

```yaml
- name: '@moonweaveai/orsus-workspace-changes'
  config:
    maxFiles: 500
```

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `30000` | Milliseconds one git command may run before the turn's record is abandoned |
| `outputMaxBytes` | `8388608` | Bytes of git output retained per command; a larger diff listing abandons the record |
| `maxFiles` | `500` | Maximum files carried by one summary; `total` still reports the complete count |
| `maxFileBytes` | `2097152` | Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison; a larger file gets no comparison, and one captured around a file-tool edit is also listed without counts |
| `diffTimeoutMs` | `100` | Milliseconds a line comparison may run before it degrades to whole-file replacement |
| `maxConcurrentCommands` | `4` | Git programs running at the same time across all Sessions; a further one waits |

This plugin requires the `subprocess` and `fs` services. Every Session with a working directory and no subagent origin is recorded; subagent Sessions are not. The first turn of a live Session takes a snapshot when it starts. A later turn takes one only before its first tool call that is not attested to read or search, or before a file-tool edit, so a turn that only reads runs no git program and announces no restore point; a change made without any tool call in such a turn is not listed. Snapshots are written through a private index into a temporary object directory owned by the Session, with the repository's own object store attached as a read-only alternate; the repository's index, objects, work tree, and refs stay untouched, and the user's earlier uncommitted changes never enter a summary. Session disposal removes the directory. Nested repositories and submodules inside the working directory are recorded as gitlinks, so their internal changes do not appear. A working directory outside any git repository takes no snapshots. Without git — or, on macOS, with only the developer-tools stub at `/usr/bin/git` — no repository is located either, and the plugin logs that once. Either way the summary lists the file-tool edits alone, as described next, with the working directory as the workspace; shell edits are absent.

After a `write`, `edit`, or mutating `str_replace_editor` call resolves its target and obtains its mutation guard, the recorder copies that exact file before the mutation into the Session's temporary directory, once per path per turn, and copies it again at turn end; the copies are named by the SHA-1 of their bytes, so identical content is stored once. This needs no git. Repository discovery and display paths retain the original project; file captures follow the operation's resolved target even after the Session changes directories. Paths the snapshots cover keep their git counts; the copies serve the other paths — files matching an ignore pattern, files outside the repository, and every file-tool edit when there is no snapshot — with counts from a line comparison of the two copies, so repeated edits to one file count once and a shell edit after a file-tool edit is included. A path whose content is unchanged at turn end is not listed. A copy larger than `maxFileBytes` is not stored: the file is listed with `oversized` and no counts, and a path whose both sides are that large is listed too, since unread content is never known to be unchanged. A path whose only difference is a missing final newline compares as unchanged, while git still counts that line. Files under `/tmp` or the platform temporary directory are excluded unless they lie inside the repository. Changes made only through shell commands outside the snapshot coverage are not recorded.

Each file carries a durable `path` — relative to the working directory inside it, absolute elsewhere — and a `display` path used for ordering and labels: the relative path, a `../` path for repository files above the working directory, a `~` path under the home directory, otherwise the absolute path. Files sort by `display` in code-unit order, which lists parent and absolute paths before the working directory's own files. The `workspace/changes` event carries only the turn number; `ctx.workspaceChanges.summary(sessionId, seq)` returns the summary the event with that sequence announced, or undefined once the Session is disposed or when this Host process never recorded it. `ctx.workspaceChanges.diff(sessionId, seq, index, signal)` compares the listed file at that index: hunks with three context lines from the two snapshot trees or the two copies, `binary` for a side git reported as binary or that holds a NUL byte, `oversized` for a side larger than `maxFileBytes`. A line comparison that runs longer than `diffTimeoutMs` degrades to one hunk replacing every line, marked `coarse`. A conversation reopened after a Host restart therefore has no card, and no comparison, for its earlier turns.

Every top-level turn that has a git snapshot also announces a restore point when it stops: the recorder appends an ignorable `workspace/restore-point` event whose own sequence names the state before that turn's first change and whose `cutSeq` is the last event before the turn, so a `fork` cut at `cutSeq` branches the conversation from the same point. `ctx.workspaceChanges.restorePoints(sessionId)` lists the points this Host still holds, and a Session without a snapshot announces none. The event never reaches the model.

`ctx.workspaceChanges.restore(sessionId, point, authority, signal)` returns the workspace to a point, as "revert all" does. Every file the snapshots show changed since then is rewritten to its earlier content or deleted, and files outside snapshot coverage that a file tool edited are copied back from their pre-edit captures. The current state is saved first as a `before-restore` point, so restoring that point undoes the restore, and a `workspace/restored` event records the point, the saved point, the file counts, and the approval. A restore is refused while a turn runs (`busy`), for a point the Host does not hold (`unknown-point`), and unless the authority holds (`unapproved`): `{ kind: 'owner' }` is the owner's own confirmed call, and `{ kind: 'approval', id }` needs an `approval/asked` for the tool `workspace/restore` with the reason `restoreApprovalReason(point)` and an `allowed-once` decision in that Session's log; one approval authorizes one restore. Tool effects are never re-run, and edits the user made between the point and the restore are reverted too. After a restore the live Agent receives a `workspace-restored` notice in its log, which reaches the model with the next request and starts no turn. Restoring a `before-restore` point is refused (`changed`) when files were edited after the restore that saved it. When the state a restore left cannot be recorded after its files were written, the restore still appends `workspace/restored` and logs a warning, and restoring its `before-restore` point then overwrites later edits.

A tool result whose `meta.testRun` holds non-negative integer `passed` and `failed`, and optionally `skipped` and a `command` string, publishes a test run. The turn's summary carries the last one as `tests` together with the result's event sequence, so a review can show "18 tests passed" and open the run's output; a malformed `meta.testRun` is ignored.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One `TurnRecorder` per Session serializes its git work. The first `turn/start`, and in a later turn the first call or edit that may change files, queues the baseline: `rev-parse` locates the repository once per Session and the Session's temporary object directory is created, then `add --all --ignore-errors` into a temporary index and `write-tree` produce the tree id. The temporary index starts from the one the previous snapshot left, so git reads only files that changed since then; it starts from the repository's index in the first snapshot, after that index changed, and while the two hold different ignored paths; an unreadable file is skipped and reported through git's exit code 1, which the snapshot accepts. Each turn holds its own state object, so a record still running for an interrupted turn keeps that turn's files when the next turn starts. Every command runs with `GIT_OBJECT_DIRECTORY` pointing at the temporary directory and `GIT_ALTERNATE_OBJECT_DIRECTORIES` at the repository's objects, so committed content is read from the repository and new objects never land there. Every `tools/pre-execute` queues the baseline when the call's effect kind is neither `read` nor `search` and then waits for that queue before a tool runs, so no mutation can precede its baseline; the filesystem's `fs/write-intent` and `fs/edit-intent` waterfalls delegate the guard decision, then queue and await the capture of the resolved target before mutation, and `tool/result` events only mark that the turn has results to record. `agent/turn-stopping` records inside the turn: a second snapshot, `diff-tree -r -M --numstat` between the two trees, `check-ignore` for captured paths inside the work tree, a second copy and line comparison of each uncovered path, the appended event, and the summary kept under the event's sequence beside each listed file's two content sources, a path in a snapshot tree or a copy. A comparison is computed when asked for: `ls-tree -l` locates and sizes a snapshot side and `cat-file blob` reads it under `maxFileBytes`, copies are read from disk, and both sides go through the same line comparison with its timeout. `turn/end` records again only when tool results settled after the last record attempt, which covers aborted, failed, and steered turns without repeating a failed attempt; an empty list after an earlier record supersedes it. The repository's index is only read.

Git runs through the `subprocess` capability with a scrubbed environment, `GIT_CONFIG_COUNT=0` (ambient indexed configuration is excluded because the credential scrub removes its key entries), `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, the configured timeout, and bounded output. A failing step abandons that turn's record with a warning; the next turn starts afresh. Session disposal and plugin disposal abort queued work, forget the summaries, and remove the temporary directory.

Restore points are announced from `agent/turn-stopping` and, when that did not run, after `turn/end`, so each lands at a fixed position in the turn rather than wherever the baseline snapshot finished. A restore runs on the recorder's queue: it snapshots the current work tree as the `before-restore` point, lists every path that differs from the target tree with `diff-tree --no-renames`, deletes the paths the target lacks, and writes the rest with `checkout-index -f` from a scratch index read from the target tree under the same disabled filters and hooks as snapshots. Paths git does not cover are replayed from the earliest capture of each path in the target turn and every later one.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web deliverables](../../client/ui-deliverables/README.md) — the changed-files card that reads the served summary and opens its files.
- [Subprocess capability](../../subprocess/README.md) — the seam git runs through.
- [historical Turn changed-files card decision](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md) — snapshot design, coverage rules, the deferred shadow repository, and rejected alternatives.

<a id="model-experience"></a>
## Model Experience

### Workspace restore notice

#### What the model sees

When `ctx.workspaceChanges.restore(...)` succeeds for a live Agent, the recorder injects a `workspace-restored` notice message (`source: { kind: 'workspace-restored', form: 'notice', summary }`) telling the Agent which restore point was applied and reminding it to re-read files before relying on or editing them. The recorder registers no tool or prompt section, and only clients read its `workspace/changes` events.

#### Token effect

No tokens are added during normal turns. Each completed restore appends one short notice user message (about 30 tokens) that is included in subsequent model requests without starting a turn.

#### KV Cache effect

The restore notice is appended at the end of the conversation history, leaving the existing cached prompt prefix valid.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Summaries, snapshot trees, and captured copies live only as long as their Session in this Host process; earlier turns of a conversation reopened after a Host restart have no card and no comparison. This is the decided behavior: a card whose content the Host can no longer open is not shown.
- `core.splitIndex` still writes `sharedindex.*` files into the repository's own git directory during a snapshot.
- Snapshot git commands run no hook, filesystem monitor, filter, external diff, text conversion, or transport that repository configuration names, including in nested repositories recorded as gitlinks. A changed filtered file, such as a git-lfs file, is compared by its work-tree bytes. A listing of filters or index entries beyond the output cap abandons the turn, which can affect very large repositories. This does not cover git run by the user, an IDE, or an agent shell, nor configuration changed between the listing and the snapshot.
- Snapshots and restores follow the `core.autocrlf`, `core.eol`, and `text` settings that apply to the repository. With `core.autocrlf=true`, the default of Git for Windows, a restored text file gets CRLF line endings, as after `git checkout`, even when it had LF before.
- git 2.13 or later is required for `rev-parse --absolute-git-dir`; an unsupported repository format or another git failure abandons the turn with a warning rather than being treated as a plain directory.
- The first snapshot of a Session writes every untracked, non-ignored file of the work tree into the Session's temporary directory; a repository without a `.gitignore` that carries large build outputs costs that much temporary space until the Session is disposed.
- Edits the user makes during a turn are attributed to that turn.
- A working directory outside any git repository lists file-tool edits only, so shell edits are missing from its card; a shadow repository under the Harness home is deferred until its exclude rules can replace a missing `.gitignore` reliably.
- Outside snapshot coverage only paths a file tool names are captured: a file only a shell command changes there is absent, and a file both changed before its first file-tool call is compared from that call onward.
- Every file-tool edit copies its whole file once per turn, up to `maxFileBytes`, even for paths the snapshots also cover; the copies go with the Session's temporary directory.
- A comparison serves the listed file's complete text to the client, including ignored files, repository files above the working directory, and files outside the workspace; the summary route serves only paths and counts. A deployment that must keep such content on the Host composes this plugin out.
- A comparison that degrades to whole-file replacement carries every line of both sides, up to twice `maxFileBytes`.
- Restore points live only as long as their Session in this Host process; after a restart the log still lists them as announced, but they are not restorable and only their `cutSeq` fork remains.
- A restore reverts what the snapshots and file-tool captures can see. A file only a shell command changed outside snapshot coverage stays, a captured file larger than `maxFileBytes` is left as it is and counted as `unrestorable`, and directories that become empty are not removed.
- A restore needs a git snapshot; a Session whose working directory is outside a repository, or a Host without git, announces no restore point. A test run is read from `meta.testRun`; no built-in tool publishes one yet.
- Windows paths keep native separators in `path`; `display` is always slash-separated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
