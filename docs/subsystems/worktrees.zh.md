# Git 工作树

[English](worktrees.md) | 中文

实验性的 [`orsus-experimental-worktree`](../../packages/experimental/worktree/README.zh.md) 服务提供 `ctx.worktrees`。其消费方 [`create_worktree`](../../packages/experimental/tool-worktree/README.zh.md) 创建新的 Git 分支与检出目录，再通过[工作目录服务](working-directory.zh.md)选中它。[Git 工作树可选 bundle](../../packages/experimental/tool-worktree/README.zh.md#use-this-package)通过 GUI 插件管理器一起加载这两个包。它随安装提供，但默认关闭；显式组合也可以挂载这两个包。

## 创建与保留

调用方 Session 的当前目录决定源仓库。创建操作在分配检出目录前，将请求的本地提交、分支或标签固定为具体提交；省略时选择 `HEAD`。每个名称必须对应新分支与未使用的检出路径。操作既不获取缺失对象，也不复制源检出目录中的暂存、未暂存、未跟踪或被忽略文件。

默认目标为 `<current checkout root>/.agents/worktrees/<name>`。`repositoryRoot` 是调用方当前检出目录的顶层目录；因此，链接检出目录会在自身内部保存工作树父目录。仅当服务的分配操作创建了配置指定的父目录时，服务才会写入内容为 `*` 加换行符的 `.gitignore`。已有文件与忽略规则保持不变。调用方 Session 的现有沙箱策略必须允许写入目标目录与共享 Git 管理目录。Git 初始化成功后才改变工作目录。

通过 `working_directory({ cd: path })` 离开时，会保留检出目录与分支。取消或失败也可能留下部分产物；错误会指出它们的位置。服务销毁时会中止待完成操作并等待它们结束。[包 README](../../packages/experimental/worktree/README.zh.md)拥有配置与 Git 要求。

## 请求与结果

请求只选择新名称与本地版本。结果标识创建的检出目录与确切提交；它不会改变 Session 的原始项目或写权限。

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

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.zh.md)

Source: [`packages/experimental/worktree/src/index.ts`](../../packages/experimental/worktree/src/index.ts)
<!-- END GENERATED cordis-surface -->
