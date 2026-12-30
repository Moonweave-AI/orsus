# 工作目录

[English](working-directory.md) | 中文

Session 的当前目录与执行位置由 [`orsus-working-directory`](../../packages/session/working-directory/README.zh.md) 拥有。不可变 header 标识原始项目；`working-directory/change` 记录 `{ cwd, location? }`（缺省 `location` 表示 `{ kind: 'host' }`），并同时驱动 `workingDirectory`（`string | null`）与 `workspaceLocation`（`{ location, path } | null`）线级投影。生成的[持久化目录](../persistence-catalog.zh.md) 拥有事件声明。

## 目录选择

`ctx.workingDirectory.get(session)` 与 `location(session)` 在不执行文件系统 I/O 的情况下读取日志中的值。`relocate(agent, { location, path })` 在单条持久事件中提交位置与目录切换，对远端目标不触碰宿主磁盘。`ensure(agent)` 验证宿主目录（宿主子目录消失时恢复原始项目，未定位文件夹不在本机上时抛出 `WorkingDirectoryNotOnHostError`），并在经 `registerLocationSource` 一次性修复旧版未定位日志后将非宿主 Session 委托给已注册的执行领域（`registerRealm`）。`set(agent, path)` 在 Session 所在执行世界中验证并记录请求的变更。header 没有目录的 Session 使用配置的运行时回退目录；回退目录不可用时返回错误。

变更仅影响一个 Session。相对路径文件系统操作、新启动的进程、指令发现、技能和文件补全使用当前目录。已有终端和持久 shell 保留自己的目录。沙箱可写根目录与项目归属继续绑定原始项目。

## 模型上下文

初始值与后续当前值通过必需的用户上下文快照到达模型，即使可选运行时上下文被禁用也不例外。每次已提交变更都会尝试通过普通 Agent 收件箱排入通知；取消或销毁可能丢弃尚未进入请求的通知。目录事件仍然保留，下一次获准进入的请求会收到当前值。工具运行在隔离环境中的 Agent，由经 `registerAgentDirectory` 注册的提供方给出环境目录而非宿主目录。目录上下文不进入系统提示词。[`working_directory`](../../packages/session/tool-working-directory/README.zh.md) 提供一个可选的 `cd` 参数。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's effective directory, execution location, and model-visible changes.

```ts cordis-catalog
/**
 * Read the committed directory without filesystem I/O.
 * @param session - Session whose directory is requested.
 * @returns its effective absolute directory.
 */
get(session: Session): string

/**
 * Read the Session's execution location without filesystem I/O.
 * Resolves the committed `working-directory/change` location first, then live parent
 * inheritance or registered legacy location sources when no event has recorded a location yet,
 * defaulting to `{ kind: 'host' }`.
 * @param session - Session whose execution location is requested.
 * @returns its effective {@link WorkspaceLocation}.
 */
location(session: Session): WorkspaceLocation

/**
 * Commit a `{ location, path }` relocation synchronously in one durable event without Host filesystem I/O.
 * @param agent - live or unpublished Agent owning the Session.
 * @param target - target execution location and absolute path in that location's semantics.
 * @returns the normalized committed `{ location, path }` pair.
 * @throws when the service or Agent is disposed, or when `target.path` is not absolute for `target.location`.
 */
relocate(agent: Agent, target: WorkspaceLocationValue): WorkspaceLocationValue

/**
 * Validate the current directory, delegating non-Host Sessions to their registered execution realm
 * without touching the Host filesystem, and restoring the original project on Host when a Host subdirectory disappeared.
 * For unlocated legacy Sessions, repairs the location once from registered sources before checking the Host disk.
 * @param agent - live or unpublished Agent owning the Session.
 * @param signal - cancellation for filesystem or remote-realm inspection.
 * @returns the existing directory; recovery or legacy repair is committed before fulfillment.
 * A notice failure is warned without reverting the committed state.
 * @throws WorkingDirectoryNotOnHostError when neither the directory nor the original project exists on this computer,
 *   or the remote realm's typed connection error when a non-Host target cannot be reached.
 */
ensure(agent: Agent, signal?: AbortSignal): Promise<string>

/**
 * Change one Session's directory without changing existing processes or permissions.
 * For non-Host Sessions, delegates to the registered remote realm (or resolves in POSIX syntax before realm activation)
 * without touching the Host filesystem.
 * @param agent - live or unpublished Agent owning the Session.
 * @param path - absolute path or a path relative to its current directory.
 * @param signal - cancellation before the durable change.
 * @returns the canonical absolute directory, committed before fulfillment.
 * A notice failure is warned; the next request still receives the committed directory.
 * @throws when the requested path is not an existing directory.
 */
set(agent: Agent, path: string, signal?: AbortSignal): Promise<string>

/**
 * Resolve an existing folder of this computer without changing any Session.
 * @param path - absolute folder path.
 * @param signal - cancellation of the filesystem reads.
 * @returns the canonical path of the folder.
 * @throws WorkingDirectoryNotOnHostError when this computer has no such folder.
 */
hostFolder(path: string, signal: AbortSignal): Promise<string>

/**
 * Name another directory in the model context for Agents whose tools run outside the Host, for example in an
 * isolated environment.
 * @param provider - returns the directory to name for an Agent, or undefined to name the Session directory.
 *   The first provider that returns a directory wins.
 * @returns the disposer that removes the provider.
 */
registerAgentDirectory(provider: (agent: Agent) => string | undefined): () => void

/**
 * Register a legacy location lookup source consulted once on resume or read for Sessions whose log
 * predates explicit `location` fields on `working-directory/change`.
 * @param source - returns the non-Host {@link WorkspaceLocation} owning `session`, or `undefined` when unknown.
 * @param options - pass `{ prepend: true }` to consult this source ahead of previously registered sources.
 * @returns the disposer that removes the source.
 */
registerLocationSource( source: (session: Session) => WorkspaceLocation | undefined, options?: { readonly prepend?: boolean }, ): () => void

/**
 * Register an execution realm handling `ensure` and `set` for non-Host Sessions.
 * @param provider - returns a {@link WorkingDirectoryRealm} when it owns `(agent, location)`, or `undefined`.
 * @returns the disposer that removes the realm provider.
 */
registerRealm(provider: (agent: Agent, location: WorkspaceLocation) => WorkingDirectoryRealm | undefined): () => void
```

Types: [Agent](core.zh.md) · [Session](session.zh.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
