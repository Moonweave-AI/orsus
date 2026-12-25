# Git Worktrees

English | [中文](worktrees.zh.md)

The experimental [`orsus-experimental-worktree`](../../packages/experimental/worktree/README.md) service provides `ctx.worktrees`. Its [`create_worktree`](../../packages/experimental/tool-worktree/README.md) consumer creates a new Git branch and checkout, then selects it through the [working-directory service](working-directory.md). The [Git Worktrees optional bundle](../../packages/experimental/tool-worktree/README.md#use-this-package) loads both packages through the GUI plugin manager. It ships switched off; explicit compositions can also mount the two packages.

## Creation and retention

The calling Session's current directory selects the source repository. Creation pins the requested local commit, branch, or tag before allocating the checkout; omission selects `HEAD`. Each name must identify a new branch and an unused checkout path. The operation neither fetches missing objects nor copies staged, unstaged, untracked, or ignored files from the source checkout.

The default destination is `<current checkout root>/.agents/worktrees/<name>`. `repositoryRoot` is the top-level directory of the caller’s current checkout; a linked checkout therefore contains its own pool. The service writes a `.gitignore` containing `*` and a trailing newline only when its allocation creates the configured pool directory. Existing files and ignore rules are preserved. The calling Session’s existing sandbox policy must permit writes to the destination and shared Git administration directory. Successful Git setup precedes the working-directory change.

Leaving through `working_directory({ cd: path })` retains the checkout and branch. Cancellation or failure can also retain partial artifacts; the error identifies their location. The service aborts and drains pending operations on disposal. The [package README](../../packages/experimental/worktree/README.md) owns configuration and Git requirements.

## Request and result

The request selects only the new name and local revision. The result identifies the created checkout and exact commit; it does not change the Session's original project or write permissions.

```ts type-equiv
/** A new checkout from a locally available Git commit, branch, or tag. */
interface CreateWorktreeRequest {
  /** New branch name, also used as the relative checkout directory; omission generates a name. */
  readonly name?: string | undefined
  /** Local revision to resolve before creation; omission selects HEAD. */
  readonly from?: string | undefined
}
```

```ts type-equiv
/** Committed Git baseline and resulting isolated checkout directory. */
interface CreatedWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  readonly path: string
  /** Newly created branch name. */
  readonly branch: string
  /** Resolved commit object name; repository-local replacement refs can change its checked-out content. */
  readonly baseCommit: string
  /** Canonical root of the source checkout. */
  readonly repositoryRoot: string
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworktrees--worktreeservice"></a>

### `ctx.worktrees` — `WorktreeService`

Creates and manages isolated Git worktrees under the mounted filesystem and sandbox providers.

```ts cordis-catalog
/**
 * Create a fresh branch and checkout at a pinned local revision, then enter it.
 * Existing branches or checkout paths fail. Uncommitted files stay in the source checkout.
 * Checkout disables configured clean, smudge, and process filters without changing Git config.
 * Repository-local replacement refs still apply; baseCommit reports the resolved object name.
 * The new checkout becomes current only after Git setup succeeds. Failures may retain newly
 * allocated Git/filesystem artifacts; no branch or checkout is removed automatically.
 * @param agent - caller whose current directory selects the source repository and file policy.
 * @param request - optional new name and local revision; defaults are generated name and HEAD.
 * @param signal - cancellation of lookup, creation, and working-directory publication.
 * @returns canonical checkout path, branch name, pinned commit, and source repository root.
 */
async create(agent: Agent, request: CreateWorktreeRequest = {}, signal?: AbortSignal): Promise<CreatedWorktree>

/**
 * Create an isolated Git branch and worktree checkout for a worker or fan-out run
 * WITHOUT altering any Session's current working directory.
 * @param target - Calling Agent or explicit source directory + sandbox policy.
 * @param request - Optional branch name and base Git revision.
 * @param signal - Optional cancellation signal.
 * @returns Created isolated worktree coordinates.
 */
async createDetached( target: Agent | WorktreeTarget, request: CreateWorktreeRequest = {}, signal?: AbortSignal, ): Promise<CreatedWorktree>

/**
 * Capture a structured diff summary (`filesChanged`, `insertions`, `deletions`, per-file stats,
 * and bounded unified patch) for tracked and untracked changes in an isolated worktree.
 * @param worktreePath - Absolute path of the worktree checkout.
 * @param options - Optional base commit, branch label, and calling Agent policy.
 * @param signal - Optional cancellation signal.
 * @returns Structured diff summary.
 */
async diff( worktreePath: string, options: WorktreeDiffOptions = {}, signal?: AbortSignal, ): Promise<WorktreeDiffSummary>

/**
 * Commit pending edits on a winning worktree branch (when `autoCommit !== false`) and
 * cleanly merge that branch into the source repository with `--no-ff`. On merge conflicts,
 * automatically aborts the merge so the source repository stays clean.
 * @param request - Source repository root, worktree checkout path, branch name, and commit options.
 * @param signal - Optional cancellation signal.
 * @returns Merged branch name and resulting merge commit SHA.
 */
async merge(request: WorktreeMergeRequest, signal?: AbortSignal): Promise<WorktreeMergeResult>

/**
 * Safely remove an isolated worktree checkout (`git worktree remove --force`) and
 * optionally delete its branch (`git branch -D`).
 * @param worktreePath - Absolute path of the worktree checkout to dispose.
 * @param options - Repository root, branch name, deleteBranch flag, and optional Agent policy.
 * @param signal - Optional cancellation signal.
 */
async remove( worktreePath: string, options: WorktreeRemoveOptions = {}, signal?: AbortSignal, ): Promise<void>

/**
 * List active Git worktrees registered in the source repository.
 * @param target - Calling Agent or explicit directory inside the repository.
 * @param signal - Optional cancellation signal.
 * @returns Parsed worktree entries in Git's registration order.
 */
async list(target: Agent | WorktreeTarget, signal?: AbortSignal): Promise<readonly WorktreeListEntry[]>

/**
 * The checkout a Session was moved to by {@link openForSession}.
 * @param project - project directory of the Session.
 * @param sessionId - product Session.
 * @returns the checkout folder while it exists.
 */
sessionDirectory(project: string, sessionId: string): Promise<string | undefined>

/**
 * Describe the branches of a project and the Session's worktree.
 * @param project - project directory of the Session.
 * @param sessionId - product Session.
 * @returns the current checkout and the local branches.
 */
sessionState(project: string, sessionId: string): Promise<SessionWorktreeState>

/**
 * Open a branch in its own checkout for a Session. The caller moves the Session to the returned directory.
 * @param project - project directory of the Session.
 * @param sessionId - product Session.
 * @param request - branch and whether to create it.
 * @param signal - cancellation.
 * @returns the checkout and the directory in it that matches the project directory.
 */
openForSession( project: string, sessionId: string, request: SessionWorktreeRequest, signal?: AbortSignal, ): Promise<{ readonly path: string; readonly directory: string }>

/**
 * Forget the Session's checkout; the folder stays.
 * @param project - project directory of the Session.
 * @param sessionId - product Session.
 */
leaveSession(project: string, sessionId: string): Promise<void>

/**
 * Remove the Session's checkout without losing work. The branch stays.
 * @param project - project directory of the Session.
 * @param sessionId - product Session.
 * @param removal - confirmation and facts about other Sessions.
 * @param signal - cancellation.
 * @returns success, a refusal, or a request to confirm.
 */
removeForSession( project: string, sessionId: string, removal: SessionWorktreeRemoval, signal?: AbortSignal, ): Promise<SessionWorktreeRemoved>
```

Types: [Agent](core.md)

Source: [`packages/experimental/worktree/src/index.ts`](../../packages/experimental/worktree/src/index.ts)
<!-- END GENERATED cordis-surface -->
