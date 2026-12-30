# Working Directory

English | [中文](working-directory.zh.md)

A Session's active directory and execution location are owned by [`orsus-working-directory`](../../packages/session/working-directory/README.md). The immutable header identifies the original project; `working-directory/change` records `{ cwd, location? }` (absent `location` means `{ kind: 'host' }`) and feeds both the `workingDirectory` (`string | null`) and `workspaceLocation` (`{ location, path } | null`) wire projections. The generated [persistence catalog](../persistence-catalog.md) owns the event declaration.

## Directory selection

`ctx.workingDirectory.get(session)` and `location(session)` read the logged values without filesystem I/O. `relocate(agent, { location, path })` commits a location and directory transition in one durable event without touching the Host disk for remote targets. `ensure(agent)` validates Host directories (restoring the original project when a Host subdirectory disappeared, or throwing `WorkingDirectoryNotOnHostError` when an unlocated folder is absent on this computer) and delegates non-Host Sessions to their registered execution realm (`registerRealm`) after repairing legacy unlocated logs once through `registerLocationSource`. `set(agent, path)` validates and records a requested change in the Session's active world. Sessions without a header directory use the configured runtime fallback; an unavailable fallback produces an error.

Changes are local to one Session. Relative filesystem operations, newly started processes, instruction discovery, skills, and file completion use the active directory. Existing terminals and persistent shells retain their own directories. Sandbox writable roots and project membership remain anchored to the original project.

## Model context

The initial value and subsequent current values reach the model as required user-context snapshots, even when optional runtime context is disabled. Each committed change attempts to queue a notice through the ordinary Agent inbox; cancellation or disposal can discard notices before request admission. The directory event survives, and the next admitted request receives the current value. For an Agent whose tools run in an isolated environment, a provider registered with `registerAgentDirectory` names the environment directory instead of the Host directory. Directory context never enters the system prompt. [`working_directory`](../../packages/session/tool-working-directory/README.md) exposes one optional `cd` argument.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
