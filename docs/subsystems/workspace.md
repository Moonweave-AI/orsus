# Workspaces

English | [中文](workspace.zh.md)

A workspace is the persistent record of a directory the user works in: a stable id over a canonical path, a display title, and the ordered account of sessions that belong to it. The subsystem is one package ([orsus-workspace](../../packages/workspace/workspace), `ctx.workspaceRegistry`) — an optional host-side capability, not part of the agent-loop spine, and invisible to models (no tools, no prompt text, no session events). It stores its records through the [storage domain form](storage.md) and validates session membership against [`SessionHeader.cwd`](persistence.md#sessionheader--metadata-beside-the-log), so `storageDomain` and `sessionPersistence` are mandatory startup dependencies: an unavailable persistence peer leaves the plugin pending rather than being mistaken for an empty history. Design record: [domain KV storage Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md); bootstrap and GUI ordering: [Workspace UI product-flow Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md).

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## Unified Data Tree

The [Data Tree service](../../packages/workspace/data-tree/README.md) separates stable source identities from current locations, immutable body versions, named references, snapshots, and durable change receipts. [Space and Session adapters](../../packages/workspace/data-sources/README.md) preserve existing authorities; the [mounted-file adapter](../../packages/workspace/data-files/README.md) retains system-managed identities and exact checkpoint bytes without requiring Git.

Hosts supply fresh `DataAccess` scopes and authority callbacks. Every read, history lookup, receipt replay, retained snapshot, and queued mutation checks current permissions. Page-body versions and complete metadata state revisions remain distinct. Source providers declare capabilities; a retained digest alone never establishes readable bytes. Snapshot coverage, consistency, and recoverability are independent fields.

The content tool provider exposes bounded query, read, resolve, change, history, snapshot, and observation operations. Native task dispatch and candidate submission verify exact page evidence through this service while the Team ledger remains the authority for task acceptance. Retention providers protect task inputs, candidates, and accepted evidence. Session messages reference their original append-only log; hidden context is not copied into the data catalog.

## Project Graph

The [Project Graph service](../../packages/workspace/project-graph/README.md) supplies one authorized projection for the workbench and native Agent tools. `ProjectGraphAccess` carries trusted actor, delegated page and exact-version access; no graph relation grants access. `ProjectGraphNode` and `ProjectGraphEdge` identify current domain records and typed relations. Nodes may carry a Data Tree reference without copying source bodies.

[Query types](../../packages/workspace/project-graph/src/types.ts) define bounded overview/search, expansion, path, inspect, changes, next-work and checkpoint requests. `ProjectGraphResult` includes observed source watermarks, a scoped graph revision, limited nodes/edges, continuation and refresh indicators. Provider contributions use `ProjectGraphSource` and currently readable owner pages. Task state, independent decisions and milestone acceptance remain with the existing owners; graph revisions never authorize mutations. Checkpoints retain project metadata only, with explicit observed consistency and metadata-only recovery.

## Product spaces

Background project dispatch obtains a durable Agent-authored spawn, fork, or compatible Session-reuse choice before reserving a task attempt. No missing or ambiguous choice defaults to spawn. Cold native ancestors resume through native admission while preserving the original parent chain and descendant result return. `NativeAgencyExecution` carries the calling Session and an explicit `spawn` or `fork` mode; an existing Session selects continuation instead. Project admission reserves a durable execution identity before calling the native subagent manager. `SpaceBindingsValue.executionSessionIds` supplies authorized internal execution IDs for sidebar grouping, independently of inaccessible IDs. Scoped helpers inherit application permissions and revalidate the delegating scope before tool use. See the [execution adapter](../../packages/api/space-controller/README.md) for recovery and ownership.

`ctx.spaceRegistry` owns page trees, typed properties, immutable revisions, references, permissions, agent identities, task agreements, and execution records in the domain store. `ctx.spaceController` exposes these operations to the client and runs agent work through the existing session service. `SessionBinding.identityHistory` provides ordered assignment sequences and readable agent names and avatars; inaccessible or deleted historical agents appear as null. Their public request and record types are defined in [space types](../../packages/workspace/space/src/public-types.ts) and [controller types](../../packages/api/space-controller/src/types.ts); persistence and authorization behavior belong to the [ledger package](../../packages/workspace/space/README.md), while session execution belongs to the [controller package](../../packages/api/space-controller/README.md).

Pages provide the navigation and document identity for content and tasks. Agents retain their own identity, explicit work-set permissions, and separate conversations for each interacting principal. Opening an agent conversation does not grant access to surrounding pages. Task creation publishes its agreement and assigned agent with the page; retries retain the same request identity. Editing a title compares the displayed title, property definitions compare the schema revision, and property values compare the value loaded by the editor. Prose revisions retain typed blocks, while mounted and binary documents retain their source-specific writers and previews.

Logical projects share their organization page identity and retain independent resource bindings; several projects can associate with the same task page. `ProjectOverview` derives authorized task and attention identities, current human and AI participation, and mapped stage progress. `TaskRelations` identifies project links, a primary project, and task dependencies. `StructuredPlanState` retains immutable plan versions, explicit phase and milestone task mappings, draft/active status, activation history, and milestone acceptance evidence. Their request and record types are defined in [project and task plan types](../../packages/workspace/space/src/workstreams.ts); writes compare aggregate revisions, retain durable request identities, and check current page permissions.

`RunRecord` retains monotonic control revisions, exact input revision pins, an optional [execution resource](../../packages/workspace/space/src/run-resources.ts), and candidate artifact references with source versions, digests, and review evidence. Candidate submission and runtime completion remain independent of task acceptance. [Native command receipts](../../packages/workspace/space/src/native-command-spec.ts) distinguish reserved outcomes from committed exact JSON results; unresolved operations require inspection and are never repeated automatically. [The ledger README](../../packages/workspace/space/README.md) defines durability and authorization behavior.

`SpaceRecordRunRequest` identifies a record, authorizing actor, displayed revision, and optional selected ranges; its preview ID approves the previously displayed request. `SpaceRecordRunValue` returns either a review preview or the started run. The ledger's `RecordRunPreparation` also supplies the held attempt's `RecordExecutionSnapshot`: immutable body, properties, objective, acceptance criteria, agent instructions, model, and permission preset. That snapshot survives session restoration. Rework closes a submitted attempt without accepting its output, while another attempt receives a new confirmation.

`SpaceProjectPathRequest` identifies a linked project mount and a relative file or directory path. `SpaceProjectDirectoryValue` returns its immediate children; browsing does not recursively enumerate the project. `SpaceProjectFileValue` returns the original file for its matching editor or preview. `SpaceProjectSaveRequest` carries the edited text and expected file digest, `SpaceProjectCreateRequest` carries the text of a new file that must not replace an existing entry, and `SpaceProjectSavedValue` returns the committed file identity. These operations retain mount containment and actor authorization; selecting a project reference does not import the file into the page ledger.

### Logical work requests and views

The [workstream types](../../packages/workspace/space/src/workstreams.ts) define project, plan, and task-relation requests and authorized views:

| Type | Fields and semantics |
|---|---|
| `ProjectApplyRequest` | `spaceId`, trusted `actorId`, `requestId`, and `action` identify one creation, update, resource binding change, archive, or restoration. Existing projects supply `projectId` and `expectedRevision`; `project`, `resource`, and `resourceId` carry the action-specific fields. |
| `ProjectOverview` | Project metadata, `projectId`, title, authorized `taskIds` and `attentionTaskIds`, complete `taskCounts`, current `participants` with explicit or actual task roles, and separate human/AI `participantCounts`. `phases` and `milestones` report mapped task IDs, counts, and current states; milestones retain historical acceptance instants. `progress` counts currently valid milestone acceptances with a nullable ratio. Internal retry receipts are omitted. |
| `PlanApplyRequest` | `ownerPageId`, `actorId`, `requestId`, and `expectedRevision` identify the project or task aggregate. `action` creates, revises, adopts, or activates a draft, or accepts a milestone. `plan`, `milestoneId`, and `basis` carry the data for those operations. `taskSelection` carries the reviewed draft version and selected phase IDs for `adopt_task_draft`. |
| `StructuredPlanState` | Owner, level, aggregate revision, immutable versions with explicit draft/active/superseded status, selected draft and active versions, activation history, and milestone acceptance evidence. Internal retry receipts are omitted. |
| `StructuredPlanRequestReceipt` | Exact request identity, recorded actor, argument digest, and committed aggregate revision. Explicit recovery reads check current page read access and return only the caller's own receipt. |
| `TaskRelationsRequest` | `taskPageId`, `actorId`, `requestId`, and `expectedRevision`, with optional `projectIds`, `primaryProjectId`, and `dependencyTaskIds`. Omitted sets retain their values; empty sets remove their links, and a null primary project clears the selection. |
| `TaskRelations` | Space and task identities, relation revision, associated project IDs, nullable primary project, and dependency task IDs. Internal retry receipts are omitted. |

Agent-authored task drafts require explicit selection. `adopt_task_draft` checks the current draft version, then creates a new active version with the selected phases in their original order. Dependencies and plan items tied to removed phases are omitted. An empty selection discards the current draft and preserves the previously active version.

### Queued writes and command requests

The [page and space preconditions](../../packages/workspace/space/src/mutation.ts), [run preconditions](../../packages/workspace/space/src/run-resources.ts), and [command request](../../packages/workspace/space/src/native-command-spec.ts) retain separate concurrency identities:

| Type | Fields and semantics |
|---|---|
| `PageWritePreconditions` | Optional opaque `expectedStateRevision` covers complete page metadata and its body pointer. Optional synchronous `authorize` rechecks current authority after acquiring the page write queue. |
| `SpaceWritePreconditions` | Optional `expectedRevision` compares the logical space counter, independently of the settings-only revision. Optional `authorize` rechecks current space authority inside the serialized write. |
| `RunWritePreconditions` | Optional `expectedRevision` compares the native attempt's monotonic control revision. Optional `authorize` rechecks current authority inside the run queue before control, submission, acceptance, or artifact registration. |
| `NativeCommandRequest` | Trusted `spaceId`, `actorId`, `operation`, and `requestId`, plus lossless JSON `input`. A pending receipt precedes execution; an exact committed result can replay only under current authorization. Changed arguments conflict, and an unresolved reservation never authorizes automatic repetition. |

### Versioned acceptance

Historical decisions remain immutable; current applicability is derived separately. The [Space ledger](../../packages/workspace/space/README.md) owns atomic acceptance, replay, and retention.

| Type | Purpose |
|---|---|
| `RunRevalidationPreconditions` | Fixed candidates, reviewed inputs, and the expected predecessor decision for a successor acceptance. |
| `AcceptanceEvent`, `AcceptanceConsumerId` | Durable decision notification and stable consumer identity; each consumer acknowledges its own durable processing. |
| `DeliveryBaselineId`, `DeliveryBaselineRecord` | Immutable project plan, business task scope, accepted decisions, input pins, and output pins. |
| `DeliveryAcceptanceId`, `DeliveryAcceptanceRecord` | Independent final verification bound to exactly one delivery baseline. |
| `ProjectDeliveryState` | Selected candidate and accepted baseline summaries; equality does not independently establish current working-content validity. |

### Execution resources and candidate inputs

The [run resource types](../../packages/workspace/space/src/run-resources.ts) distinguish execution selection from unaccepted evidence:

| Type | Fields and semantics |
|---|---|
| `RunExecutionResource` | `projectId` and `bindingId` select an associated logical project or existing binding. Nullable `mountId` and `workspaceId` grant no directory when absent. Optional `resourceRef` preserves a selected resource's type, object identity, and version; null selects the logical project, while absence retains legacy data. |
| `RunArtifactInput` | `kind` selects page, file, experiment, or changeset evidence; `pageId`, `revisionId`, and `version` identify existing immutable content. Nullable `evidence` and optional `sourceRef` retain the submission explanation and provider/locator label. Registration creates a candidate, without verifying a scientific claim or accepting the task. |

### Native capability composition

`OrsusToolGroup` names the `space`, `content`, `work`, and `agency` providers. `OrsusExecution` supplies their typed, authenticated operation callbacks. The [native tool registry](../../packages/workspace/workspace-tools/README.md) installs active selected providers into one exact Agent; Loader withdrawal removes a provider's registrations from existing installations, and re-enablement restores their selected groups.

## Identity

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` is a [branded id](core.md#branded-ids). Path identity is separate: `realpathNormalize` (`fs.realpath`; trailing slashes, `..`, and symlinks resolved) is the uniqueness canon of Host directories, and SSH and agent computer paths are normalized as POSIX paths without reading the remote disk — workspace paths are stored canonicalized, uniqueness is equality of location and canonical path (a symlink to an owned Host directory collides, the same path on two devices does not), and attach-time session cwd checks go through the same canon.

## The workspace entity

Consumers see only the `Workspace` interface; the implementation stays package-private.

```ts type-equiv
/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Execution location backing this Workspace (Host, SSH host, or Agent Computer). */
  readonly location: WorkspaceLocation

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
```

Ownership truth is the record's ordered `sessionIds`, never derived from session cwd. Membership validates the recorded header cwd against the workspace path; an existing candidate remains owned when its fully qualified cwd fails resolution or directory stat with `ENOENT`. This preserves missing-directory and dangling-symlink accounts without admitting new sessions. Failed writes reject (`insertSessionBefore` account errors as `WorkspaceMoveInvalidError`, storage failures as plain errors); every accepted mutation stamps `updatedAt` and durably prunes candidates that no longer pass the membership check.

## The registry: `ctx.workspaceRegistry`

`WorkspaceRegistry` ([signatures](#ctxworkspaceregistry--workspaceregistry)) owns registration and resolution. `create(path, title?)` requires a fully qualified path, canonicalizes it, rejects a nonexistent path (the original `ENOENT`) or a non-directory, returns the existing entity unchanged when the canonical path is already owned, and otherwise creates a record with `title ?? defaultWorkspaceTitle(path)` prepended to the durable registry order (different canonical paths may share a display title, and a path with no final segment uses its root spelling). `get(id)` and the ordered `list()` are synchronous cache reads; `resolveByPath(path)` applies the same fully qualified realpath canon without creating. `delete(id)` removes only the registration, order entry, and session account — the directory, user files, live sessions, and persisted logs are never touched, so those sessions become Ungrouped ([reference](../../packages/workspace/workspace/README.md)); unknown ids return `false`. Create and delete persist a pending-mutation marker before their two writes (record + order) can diverge; startup resolves exactly the marked mutation — by deleting the marked table row, which completes an interrupted delete and rolls back an interrupted create (the registration is re-creatable, so rollback is the safe direction) — and an unmarked order/table mismatch fails loud as corruption.

Sessions get their cwd at create time from whoever creates them, not from this registry — the API gateway resolves a new session's cwd from the chosen workspace's `path` (falling back to an explicit or default cwd), creates the session so the cwd lands in its immutable [`SessionHeader`](persistence.md#sessionheader--metadata-beside-the-log), then calls `attachSession`, which re-validates that stored header cwd against the workspace path. On the first successful start, the registry bootstraps history from persisted headers alone (`id`, `cwd`, `createdAt` — never event bodies), grouping sessions with a valid canonical cwd into per-directory workspaces, newest first; the initialized marker is written last so an interrupted bootstrap resumes safely. The bootstrap is one-time: cwd-less legacy sessions stay Ungrouped, and sessions created afterwards join a workspace only through `attachSession`.

## Default Workspace initialization

The controller's `initializeDefault` takes no request: it owns the fixed `default-workspace` directory name, resolves the Documents location, and asks the registry to initialize once. The registry accepts a directory resolver, derives the initial title from the requested directory's final segment rather than the canonical one, and commits the registration with its durable identity. No language reaches the Host — browser consumers label a Workspace still carrying that automatic title through the controller's `workspaceDisplayTitle`, so only the on-screen name follows the reader's language. [First-use behavior and configuration](../../packages/api/workspace-controller/README.md#first-use-workspace) describe reuse and failure handling.

## Session pinning

The controller's [transport types](../../packages/api/workspace-controller/src/types.ts) define `WorkspacePinSessionRequest` and `WorkspaceUnpinSessionRequest`, each carrying one `sessionId`. Both operations return `WorkspacePinValue`: the complete `pinnedSessionIds` array of Session ids, most recently pinned first. Pinning requires a known, unarchived Session; unpinning an id that is not pinned succeeds without changing the set. Archiving removes the Session's pin in the same durable write, and unarchiving does not restore it.

`WorkspaceDeleteSessionRequest` identifies the Session by `sessionId`. An active Session requires `stopActivity: true`. After deletion, `WorkspaceDeleteSessionValue` returns `deletedSessionId` and the remaining `archivedSessionIds`.

## Archive admission

Archiving is a registry-global durable set, and the registry refuses to hide running work behind it. The rule is a capability seam over two Host events the package declares and dispatches ([events](#workspace-events)): `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop it. Each provider registers on the root like any listener, so the package knows no agent, job, or schedule vocabulary; the families are keys of a merge-extensible map.

```ts type-equiv
/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
interface SessionActivityKindMap {}
```

`SessionActivityKind` is `keyof SessionActivityKindMap`, so a program that compiled no provider sees no key at all. The shipped keys live in client-importable type modules: `turn` in the Agent registry's `types.ts`, `job` in the job registry seam's `view.ts`, `subagent` in the Subagent runtime's `control-types.ts`, `schedule` in the Schedule plugin's `types.ts`; a consumer that renders the families imports those modules for its cases and keeps a generic line for any other key. A provider answers the waterfall by prepending its `SessionActivity` entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely.

```ts type-equiv
/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}
```

`SessionActivityItem` carries the family-specific `id` (a session, job, or schedule id) and an optional display `label`. `archiveSession(sessionId)` asks the waterfall once, after the existence check, and rejects a non-empty answer with `WorkspaceActiveSessionError` (`sessionId`, `activity`) without writing; the controller maps it to the `workspace/session-active` error, whose details carry the same two fields. `archiveSession(sessionId, { stopActivity: true })` — the `ArchiveSessionOptions` field the transport request exposes as `stopActivity` — skips the check, writes the archive, then dispatches `workspace/session-stop`; a rejecting provider is logged and the archive stays, and the stopped work is never awaited to settlement. An already archived id neither asks nor stops. The shipped providers, what they stop, and the `agent/pre-step` gate that keeps an archived Session from running a model step are documented with the [registry package](../../packages/workspace/workspace/README.md#api-behavior); the decision record is the [archive-stops-running-work Agent Note](../../.agents/notes/implemented/feature/2026-09-21-archive-stops-running-session-work.md).

## Consumers

[`orsus-workspace-controller`](../../packages/api/workspace-controller) serves workspace CRUD to GUI clients over `ctx.workspaceRegistry`, and [`orsus-session-controller`](../../packages/api/session-controller) performs the create-session-then-attach flow above. [orsus-agent-instructions](../../packages/context/agent-instructions) is **not** a consumer despite the name: it discovers AGENTS.md-style instruction files under an agent's own cwd and never touches `ctx.workspaceRegistry` — the shared word refers to the user's working directory, not to this registry's entities.

<a id="native-feed-authorization"></a>
## Native feed authorization views

The [feed collector](../../packages/workspace/feed-collector/README.md#use-this-package) owns provider verification, grant storage and retained-item access. Its exported client views contain display identities and expiring attempts, not passwords or session credentials. An attempt identifier or completed widget signal does not establish a connected account. Registration and additional identity checks require first-party completion and do not replace an existing grant. Cancellation before a replacement commits preserves the existing grant; an uncertain commit outcome requires an authoritative connection recheck.

| Types | Meaning and source |
|---|---|
| `MaimaiNativeAuthorizationState`, `MaimaiNativeAuthorization`, `MaimaiNativeConnection`, `MaimaiNativeCompletion` | [Maimai types](../../packages/workspace/feed-collector/src/maimai-native-types.ts) define a branded local attempt, expiry, SMS/challenge status and optional image or official Yidun challenge. A connection contains the verified display account. Completion distinguishes a connected account from registration or verification requirements. |
| `YangshipinNativeAuthorizationState`, `YangshipinNativeAuthorization`, `YangshipinNativeChallengeAnswer`, `YangshipinNativeConnection`, `YangshipinNativeCompletion` | [Yangshipin types](../../packages/workspace/feed-collector/src/yangshipin-native-types.ts) separate the expiring local attempt from the official Tencent widget's ticket and random-string answer. Authorization omits the phone and native credentials; connection exposes only the verified account label. Additional first-party requirements remain distinct from connected completion. |
| `BeRealNativeAuthorizationState`, `BeRealNativeAuthorization`, `BeRealNativeConnection`, `BeRealNativeCompletion` | [BeReal types](../../packages/workspace/feed-collector/src/bereal-native-types.ts) expose a branded attempt, expiry, challenge/SMS status and public Prelude SDK configuration. SDK signals only permit the explicit SMS request. Connection requires verified existing-account identity; registration and pending identity verification are separate completion states, without automatic registration or posting. |
| `DoubanNativeConnection`, `LizhiNativeConnection` | [Douban](../../packages/workspace/feed-collector/src/audio-douban-native-types.ts) and [Lizhi](../../packages/workspace/feed-collector/src/audio-lizhi-native-types.ts) return the verified native `actor` and display `account`. OAuth callbacks, transient passwords and issued service credentials remain Host-owned. |
| `AppleNewsNativeConnection`, `AppleNewsEditorialCacheConnection` | [Local News states](../../packages/workspace/feed-collector/src/apple-news-local-types.ts) distinguish consent, platform support, permissions, missing stores and read/format failures. [Editorial states](../../packages/workspace/feed-collector/src/apple-news-cache-types.ts) additionally report `ambiguous-cache`. Saved Stories, direct channel caches, followed-channel caches and editorial caches have independent consent; none identifies an Apple cloud account or proves the active News region. |
| `WechatSetupCandidateId`, `WechatSetupState` | [WeChat setup types](../../packages/workspace/feed-collector/src/wechat-onboarding-types.ts) use opaque discovered account IDs without exposing paths or keys. `ready` reports candidates; optional `connected` requires the actual reader's matching account key. `configured-not-connected` means configuration committed without a verified runtime connection. Missing supported credentials remain unavailable; ordinary WeChat sign-in alone does not provide them. |
| `PlatformAccountConnection` | The [legacy view](../../packages/workspace/feed-collector/src/types.ts) contains only a source ID and saved account label for credential cleanup. It is unverified and never authorizes private collection, native search or retained reads. |

The Host injects `AppleNewsNativeFeedProvider`, `AppleNewsCachedChannelProvider`, `AppleNewsCachedFollowingProvider` and `AppleNewsEditorialCacheProvider` through their [Saved](../../packages/workspace/feed-collector/src/apple-news-native-provider.ts), [channel](../../packages/workspace/feed-collector/src/apple-news-cache-provider.ts), [following](../../packages/workspace/feed-collector/src/apple-news-following-cache-provider.ts) and [editorial](../../packages/workspace/feed-collector/src/apple-news-editorial-cache-provider.ts) protocols. These definitions are not named catalog-entrypoint exports; they remain injectable package-owned interfaces. The controller uses their revocable account keys for manual and scheduled collection and retained-item visibility. The [package reference](../../packages/workspace/feed-collector/README.md#use-this-package) owns native scope and failure behavior.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdatatree--datatree"></a>

### `ctx.dataTree` — `DataTree`

Durable source-neutral catalog, exact references, bounded snapshots, and individually receipted writes.

```ts cordis-catalog
/**
 * Register one authoritative source kind. Duplicate kinds reject. The owner attaches the disposer to ctx.effect;
 * disposal removes the registration and waits for already admitted operations before releasing the provider.
 * @param adapter - Source provider whose permissions are checked on every call.
 * @returns asynchronous disposer for this exact registration.
 */
register(adapter: DataAdapter): () => Promise<void>

/**
 * Register durable task, candidate, acceptance, and other external fixed-reference roots. Providers enumerate only
 * currently authorized metadata; the service checks each returned target again before using or counting it.
 * @param provider - Current external retention roots for the trusted caller.
 * @returns disposer which removes this provider and drains admitted requests before releasing its dependencies.
 */
registerRetentionRoots(provider: (access: DataAccess) => Promise<readonly DataReference[]>): () => Promise<void>

/**
 * Register a rebuildable authoritative reference projection. Query results are deduplicated with manually retained index
 * entries and reauthorized at both endpoints; providers cannot grant access by returning a record.
 * @param provider - Currently observed source references for one logical target.
 * @returns disposer that removes the provider and drains admitted queries before releasing source dependencies.
 */
registerBacklinks(provider: (access: DataAccess, target: DataTarget) => Promise<readonly DataBacklink[]>): () => Promise<void>

/**
 * Resolve current or exact historical metadata. A fixed version is never replaced with current metadata.
 * @param access - Trusted, fresh caller permissions.
 * @param reference - Logical object and current or pinned selection.
 * @returns metadata or an explicit permission, source, identity, or version failure.
 */
resolve(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>>

/**
 * Find the identity of the object currently at a source path, so a path-addressed Host write can continue its history.
 * @param access - Trusted caller permissions covering the scope root and the located object.
 * @param scope - Scope root of a source that resolves paths.
 * @param path - Slash-separated path below that root, in the source's own spelling.
 * @returns current metadata of the located object, or a permission, source, or unsupported failure.
 */
locate(access: DataAccess, scope: DataTarget, path: string): Promise<DataResult<DataObject>>

/**
 * List one source container level; permissions are rechecked for every returned child.
 * @param access - Trusted caller permissions.
 * @param target - Container identity.
 * @param options - Finite page size and optional source cursor; omission starts at the first page.
 * @returns bounded metadata with truthful completeness and an opaque cursor.
 */
query(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataObject>>>

/**
 * Read exact source bytes with finite offset and byte budget. Snapshot retention never bypasses current authorization.
 * @param access - Trusted caller permissions.
 * @param reference - Current or exact version selection.
 * @param options - Explicit byte offset and maximum bytes.
 * @returns bounded content or a typed failure; truncated source reads retain their total byte count.
 */
read(access: DataAccess, reference: DataReference, options: DataReadOptions): Promise<DataResult<DataContent>>

/**
 * Retain one exact source version through its adapter without copying bytes into execution metadata.
 * Unsupported capture and exceeded source budgets remain explicit failures.
 * @param access - Current exact-version reader and source scopes.
 * @param reference - Pinned version actually observed by the caller.
 * @returns Retained source metadata, or a precise availability or capture failure.
 */
retain(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>>

/**
 * Query source revisions without treating observed digests as retained content.
 * @param access - Trusted caller permissions.
 * @param target - Stable object identity.
 * @param options - Finite page size and optional cursor.
 * @returns available and metadata-only versions, or an explicit failure.
 */
history(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataVersion>>>

/**
 * Apply an ordered request with a durable intent before each source write. Reusing a request with different fields rejects.
 * Interrupted writes require adapter reconciliation; the coordinator never blindly replays an ambiguous operation.
 * @param access - Fresh trusted identity and scope permissions.
 * @param request - Stable request id and ordered source operations; partial completion remains durable.
 * @param limits - Request budget of a Host caller that bounded the content itself; omission uses the configured budget.
 * A receipt larger than the response budget omits content and object metadata.
 * @returns durable receipt or an admission failure. Receipt status describes actual source progress.
 */
apply(access: DataAccess, request: DataChangeRequest, limits?: DataChangeLimits): Promise<DataResult<DataChangeReceipt>>

/**
 * Capture a fixed bounded scope, optionally retaining exact bytes. Verified means the enumerated source revisions were
 * reread unchanged after capture; it does not promise a transaction across sources. Missing children and exceeded budgets
 * produce a partial snapshot. requireVerified returns a conflict when verification fails, without publishing a snapshot.
 * @param access - Trusted caller permissions used throughout capture.
 * @param request - Explicit roots and finite metadata/content budgets.
 * @returns a durable snapshot whose coverage, consistency, and recoverability are independent facts.
 */
snapshot(access: DataAccess, request: DataSnapshotRequest): Promise<DataResult<DataSnapshot>>

/**
 * Read retained snapshot metadata and bytes after reauthorizing every member and root. Unauthorized members are removed
 * and completeness is downgraded; a revoked root refuses the entire read.
 * @param access - Current trusted caller permissions.
 * @param snapshotId - Durable capture identity.
 * @returns the currently authorized snapshot view or an explicit failure.
 */
getSnapshot(access: DataAccess, snapshotId: DataSnapshotId): Promise<DataResult<DataSnapshot>>

/**
 * Observe durable invalidations after a sequence; watch notifications require source re-reading before deletion claims.
 * @param access - Current trusted caller permissions.
 * @param target - Scope root; events for its exact scope are filtered by object permissions.
 * @param options - Exclusive sequence and finite page size.
 * @returns permission-filtered events and a next sequence cursor when more events remain.
 */
observe(access: DataAccess, target: DataTarget, options: { readonly after: number; readonly limit: number }): Promise<DataResult<DataPage<DataChangeEvent>>>

/**
 * Resolve a named pointer after checking its current target permissions.
 * @param access - Current trusted permissions.
 * @param refId - Durable named pointer id.
 * @returns the authorized pointer or an explicit miss/denial.
 */
getRef(access: DataAccess, refId: string): Promise<DataResult<DataRef>>

/**
 * Create or replace a named pointer using an exact revision. Accepted pointers identify evidence and never complete a task.
 * @param access - Current trusted permissions; write permission on all referenced roots is required.
 * @param input - Exactly one reference or snapshot target with its pointer metadata.
 * @param expectedRevision - Zero for creation, otherwise the currently observed pointer revision.
 * @returns durable pointer or a conflict; existing state remains unchanged on rejection.
 */
updateRef(access: DataAccess, input: Omit<DataRef, 'revision' | 'updatedAt' | 'updatedBy'>, expectedRevision: number): Promise<DataResult<DataRef>>

/**
 * Add or replace a rebuildable backlink after checking current read permissions on both endpoints and write permission
 * on the owning source. The index does not confer access or pin a dynamic target.
 * @param access - Trusted caller permissions.
 * @param backlink - Stable index record and its reference endpoints.
 * @returns the durable index entry or a permission failure.
 */
putBacklink(access: DataAccess, backlink: DataBacklink): Promise<DataResult<DataBacklink>>

/**
 * Query the currently authorized part of the rebuildable backlink index.
 * @param access - Current trusted permissions for the target and each source.
 * @param target - Exact logical target identity.
 * @param options - Finite page size and optional numeric index cursor.
 * @returns visible backlinks and an explicit observed index state; absence never establishes no references exist.
 */
backlinks(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataBacklink> & { readonly indexState: 'observed' }>>

/**
 * Plan unreferenced catalog versions for review. Every snapshot, pinned backlink, named reference, and recent observation
 * protects its versions. Registered external roots protect task inputs and candidate/accepted evidence. Source-owned
 * and retained content remain protected unconditionally; only obsolete metadata-only observations are candidates.
 * This method deletes neither retained bytes nor user files.
 * @param access - Trusted permissions, rechecked for every candidate.
 * @param options - Minimum retention timestamp and bounded result limit.
 * @returns permission-filtered candidates and protected version count; no purge side effects occur.
 */
retentionPlan(access: DataAccess, options: { readonly before: number; readonly limit: number }): Promise<DataResult<{ readonly candidates: readonly DataVersion[]; readonly protectedCount: number }>>
```

Source: [`packages/workspace/data-tree/src/index.ts`](../../packages/workspace/data-tree/src/index.ts)

<a id="ctxdesktopfeedprovider--desktopfeedprovider"></a>

### `ctx.desktopFeedProvider` — `DesktopFeedProvider`

Desktop Host collection and explicit native authorization. Only the Electron shell opens sign-in windows.

```ts cordis-catalog
/** Open a dedicated trusted Douban login window and observe its first-party callback.
 * @param url - Exact bundled native public-client authorization URL.
 * @param signal - Owner cancellation and authorization deadline.
 * @returns Callback navigation observed by that window, or null when it closes without authorization.
 */
authorizeDouban?(url: string, signal?: AbortSignal): Promise<string | null>

/**
 * List operations that the shell can run for this Host generation.
 * @returns The shell's advertised sources and capabilities.
 */
catalog(): readonly DesktopFeedSource[]

/**
 * Identify the retained browser session that authorizes an operation.
 * @param source - Source advertised by the shell.
 * @param flow - Read operation whose session authorizes access.
 * @param signal - Cancellation of the lookup. Omission uses the provider lifetime.
 * @param scope - Native command whose credential authorizes access. Omission selects the flow reader.
 * @param resource - Selected instance origin for an instance flow. Omit for fixed providers.
 * @returns Opaque account scope, or null when this flow has no verified browser identity.
 */
accountKey(source: FeedSourceId, flow: FeedFlow, signal?: AbortSignal, scope?: DesktopFeedNativeScope, resource?: string): Promise<string | null>

/**
 * Collect the selected feed through a shell adapter.
 * @param source - Source advertised by the shell.
 * @param flow - Read operation advertised for the source.
 * @param input - Resource required by the operation, omitted for fixed feeds.
 * @param signal - Cancellation of the read. Omission uses the provider lifetime.
 * @param expectedAccountKey - Account scope already selected by the Host, when the flow is private.
 * @returns The collected snapshot or a collection status. Cancellation rejects.
 */
read(source: FeedSourceId, flow: FeedFlow, input?: string, signal?: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult>

/**
 * Search the provider through the shell adapter.
 * @param source - Source with an advertised native search.
 * @param query - Text submitted to the source's fixed search operation.
 * @param signal - Cancellation of the search. Omission uses the provider lifetime.
 * @param expectedAccountKey - Account scope selected by the Host for private search.
 * @returns Raw bounded items for Host retention, or a collection status. Cancellation rejects.
 */
search(source: FeedSourceId, query: string, signal?: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult>

/**
 * Retrieve a Host-retained item through its provider detail adapter.
 * @param source - Source of the Host-retained item.
 * @param flow - Flow that supplied the retained item.
 * @param item - Trusted selector fields from the retained result.
 * @param signal - Cancellation of the read. Omission uses the provider lifetime.
 * @param expectedAccountKey - Account scope of the retained item for private detail.
 * @returns Detail returned by the fixed source operation, or a collection status. Cancellation rejects.
 */
readItem(source: FeedSourceId, flow: FeedFlow, item: DesktopFeedDetailItem, signal?: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult>
```

Types: [DesktopFeedDetailItem](../../packages/workspace/feed-collector/README.md#use-this-package) · [DesktopFeedNativeScope](../../packages/workspace/feed-collector/README.md#use-this-package) · [DesktopFeedReadResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [DesktopFeedSource](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedFlow](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSourceId](../../packages/workspace/feed-collector/README.md#use-this-package)

Source: [`packages/workspace/feed-collector/src/desktop-provider.ts`](../../packages/workspace/feed-collector/src/desktop-provider.ts)

<a id="ctxdirectorypicker--directorypicker-abstract-seam"></a>

### `ctx.directoryPicker` — `DirectoryPicker` (abstract seam)

Abstract directory-picking service. Subclass, implement `capability()`, and load the subclass as a plugin — it registers as `ctx.directoryPicker` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior). The capability object must be stable for the service lifetime: consumers may capture it across calls.

```ts cordis-catalog
/**
 * The backend's interaction capability.
 * @returns the discriminated capability consumers switch on.
 */
abstract capability(): DirectoryPickerCapability
```

Source: [`packages/host/directory-picker/src/index.ts`](../../packages/host/directory-picker/src/index.ts)

<a id="ctxdirectorypickercontroller--directorypickercontroller"></a>

### `ctx.directoryPickerController` — `DirectoryPickerController`

Host service backing the generated `ctx.remote.directoryPicker` namespace. The seam it exports is abstract and therefore never a Loader entry of its own, so this controller carries the wire verbs: one composed backend serves either the native chooser or the browse primitives, and a verb the composition cannot serve is refused rather than approximated.

```ts cordis-catalog
/**
 * Open the host's OS chooser for a Remote caller.
 * @param signal - caller lifetime; abort terminates the chooser.
 * @returns the chosen absolute path, or null when the operator cancels.
 */
@Remote('pick') async pick(signal: AbortSignal): Promise<string | null>

/**
 * List available browse targets (`This Computer`, SSH hosts, Agent Computers) from memory for a Remote caller.
 * @param signal - caller lifetime; abort stops target discovery.
 * @returns ordered target descriptors with `defaultPath` and `connection`.
 */
@Remote('listTargets') async listTargets(signal: AbortSignal): Promise<readonly DirectoryPickerTarget[]>

/**
 * Stream target updates whenever available devices, background overlay probes, or connection states change.
 * @param signal - cancels the subscription.
 * @returns initial memory snapshot followed by updated target snapshots on each change.
 */
@Remote({ mode: 'stream' }) async *followTargets(signal: AbortSignal): AsyncIterable<readonly DirectoryPickerTarget[]>

/**
 * List one directory level for a Remote caller's in-app browser.
 * @param path - absolute directory to list; absent lists the target's home/default root directory.
 * @param location - optional target location (Host, SSH host, or Agent Computer).
 * @param options - optional `{ fresh?: boolean }` flag bypassing kept listings when `fresh === true`.
 * @param signal - caller lifetime; abort stops the backend's scan instead of
 *   letting it outlive a disconnected caller.
 * @returns the level's listing with its ancestry and kept-listing freshness metadata.
 */
@Remote('list') async list( path: string | undefined, location: WorkspaceLocation | undefined, options: DirectoryListOptions | undefined, signal: AbortSignal, ): Promise<DirectoryListing>

/**
 * Create one child directory for a Remote caller's in-app browser.
 * @param path - absolute existing parent directory.
 * @param name - single non-blank path segment.
 * @param location - optional target location (Host, SSH host, or Agent Computer).
 * @returns the created directory's absolute path.
 */
@Remote('createDirectory') async createDirectory(path: string, name: string, location?: WorkspaceLocation): Promise<string>
```

Source: [`packages/api/workspace-controller/src/directory-picker.ts`](../../packages/api/workspace-controller/src/directory-picker.ts)

<a id="ctxfeedcontroller--feedcontroller"></a>

### `ctx.feedController` — `FeedController`

Serve the catalog and coalesce bounded reads of the same public stream.

```ts cordis-catalog
/** List the Host owner's saved subscriptions and latest outcomes.
 * @returns Saved subscriptions.
 */
@Remote async listSubscriptions(): Promise<FeedSubscriptionList>

/** Save a supported subscription for automatic refresh.
 * @param request - Source, flow, optional resource, and enabled state.
 * @returns Resolution after durable storage.
 */
@Remote async upsertSubscription(request: FeedSubscriptionRequest): Promise<void>

/** Remove a saved subscription.
 * @param request - Subscription identity.
 * @returns Whether a subscription was removed.
 */
@Remote async removeSubscription(request: FeedSubscriptionRequest): Promise<boolean>

/** List candidate sources and the subset of their flows available to read.
 * @returns Registry rows with collection availability.
 */
@Remote catalog(): FeedSource[]

/** Read a stream that does not require a caller-supplied resource.
 * @param source - Catalog source identifier.
 * @param flow - A flow type advertised for this source.
 * @returns The bounded snapshot, or the absence or failure of its adapter.
 */
@Remote async read(source: FeedSourceId, flow: FeedFlow): Promise<FeedReadResult>

/** Read a caller-selected feed over HTTPS. Caller-selected public hosts require address pinning.
 * @param source - Catalog source that accepts the selected resource.
 * @param flow - Flow type advertised by the source.
 * @param input - Selected resource accepted by the adapter.
 * @returns A bounded snapshot or a classified collection failure. Publisher views are display only.
 */
@Remote async readInput(source: FeedSourceId, flow: FeedFlow, input: string): Promise<FeedReadResult>

/** Search the owner's collected feeds, one platform, or a public index for one source.
 * @param request - Text, explicit search mode, and the source and selection applicable to that mode.
 * @returns Search hits or an explicit unavailable or failed outcome.
 */
@Remote async search(request: FeedSearchRequest): Promise<FeedSearchResult>

/**
 * Search across all subscribed/collected snapshots and, when local matches are sparse or live mode is requested,
 * concurrently query enabled public live adapters and free public discovery with graceful degradation.
 * @param request - Free-text query, optional mediaType/source filter, limit, and live flag.
 * @param signal - Optional caller cancellation signal.
 * @param authorization - Optional model tool authorization context.
 * @returns Deduplicated, ranked cross-source search hits with rich media metadata.
 */
async searchAcrossSources( request: FeedCrossSourceSearchRequest, signal: AbortSignal = this.invocationSignal(), authorization?: FeedModelAuthorization, ): Promise<FeedSearchResult>

/** Read a retained item visible to the Host owner.
 * @param ref - Reference returned by a feed read or search.
 * @returns Retained body or summary coverage, or unavailable when the item is no longer visible.
 */
@Remote async readItem(ref: FeedItemRef): Promise<FeedItemResult>

/** Get the Host owner's connected Mastodon identity.
 * @returns Connected account identity, or null.
 */
@Remote async mastodonConnection(): Promise<MastodonConnection | null>

/** Open a Mastodon authorization attempt for the Host owner.
 * @param site - HTTPS Mastodon instance origin.
 * @param reconnect - Whether to replace the existing connection.
 * @returns Browser authorization view, or null.
 */
@Remote async beginMastodon(site: string, reconnect?: boolean): Promise<MastodonAuthorization | null>

/** Finish a Mastodon authorization attempt for the Host owner.
 * @param id - Pending authorization identifier.
 * @param code - Code shown by the authorization page.
 * @returns Connected account identity, or null.
 */
@Remote async finishMastodon(id: MastodonAttemptId, code: string): Promise<MastodonConnection | null>

/** Complete the Host owner's Mastodon authorization after the browser callback.
 * @param id - Pending authorization identifier.
 * @returns Verified account, pending consent, or a classified failure.
 */
@Remote async finishMastodonResult(id: MastodonAttemptId): Promise<FeedAccountResult<MastodonConnection>>

/** Revoke the Host owner's Mastodon connection.
 * @returns Whether the connection is removed.
 */
@Remote async disconnectMastodon(): Promise<boolean>

/** List issuer accounts connected by the Host owner.
 * @returns Connected accounts. The access token stays on the broker.
 */
@Remote async issuerConnections(): Promise<IssuerConnection[]>

/** Start issuer consent for the Host owner.
 * @param provider - Issuer application id.
 * @param hint - Account handle or supported server origin required before consent.
 * @returns Browser authorization view, or null.
 */
@Remote async beginIssuer(provider: IssuerProviderId, hint?: string): Promise<IssuerAuthorization | null>

/** Begin issuer consent for the owner, preserving provider and connection failures.
 * @param provider - Issuer application.
 * @param hint - Account hint when required by the issuer.
 * @param reconnect - Whether to replace the existing connection.
 * @returns Consent URL or a classified failure.
 */
@Remote async beginIssuerResult(provider: IssuerProviderId, hint?: string, reconnect?: boolean): Promise<FeedAccountResult<IssuerAuthorization>>

/** Confirm the broker stored the issuer session.
 * @param state - Pending state from {@link beginIssuer}.
 * @returns Connected account, or null.
 */
@Remote async finishIssuer(state: string): Promise<IssuerConnection | null>

/** Finish a pending issuer consent attempt for the owner.
 * @param state - Pending authorization state.
 * @returns Connected account, the next verification page, or a classified failure.
 */
@Remote async finishIssuerResult(state: string): Promise<IssuerCompletionResult>

/** Remove one issuer connection for the Host owner.
 * @param provider - Issuer application id.
 * @param mode - Feishu workspace authorization when the selected resource uses OpenAPI.
 * @returns Whether the connection is removed.
 */
@Remote async disconnectIssuer(provider: IssuerProviderId, mode?: 'workspace'): Promise<boolean>

/** Saved mailbox address for the Host owner.
 * @param provider - Fixed mailbox provider, or GMX for older clients.
 * @returns The address, or null.
 */
@Remote async mailboxConnection(provider?: MailboxProviderId): Promise<MailboxConnection | null>

/** Store a mailbox app password for the Host owner.
 * @param address - Mailbox address.
 * @param password - App password. It is stored in credentials and not returned.
 * @param provider - Fixed mailbox provider, or GMX for older clients.
 * @returns The stored address, or null.
 */
@Remote async connectMailbox(address: string, password: string, provider?: MailboxProviderId): Promise<MailboxConnection | null>

/** Store a validated mailbox app password for the owner.
 * @param address - Mailbox address.
 * @param password - App password.
 * @param provider - Fixed mailbox provider, or GMX for older clients.
 * @returns Connected identity or a classified failure.
 */
@Remote async connectMailboxResult(address: string, password: string, provider?: MailboxProviderId): Promise<FeedAccountResult<MailboxConnection>>

/** Remove the Host owner's mailbox app password.
 * @param provider - Fixed mailbox provider, or GMX for older clients.
 * @returns Whether the credential is gone.
 */
@Remote async disconnectMailbox(provider?: MailboxProviderId): Promise<boolean>

/** Read the verified Lizhi FM identity without its native service credentials.
 * @returns Safe account identity or a classified owner-access failure.
 */
@Remote async lizhiNativeConnection(): Promise<FeedAccountResult<LizhiNativeConnection | null>>

/** Verify the owner's registered Lizhi account and native subscription session before saving a grant.
 * @param countryCode - Country calling code without a plus prefix.
 * @param phone - National phone number.
 * @param password - Transient provider password; neither password nor digest is stored.
 * @param reconnect - Preserve the current grant until a replacement is verified.
 * @param signal - Owner cancellation before the credential commit.
 * @returns Verified account, or a classified failure retaining the previous grant.
 */
@Remote async connectLizhiNative(countryCode: string, phone: string, password: string, reconnect: boolean, signal: AbortSignal): Promise<FeedAccountResult<LizhiNativeConnection>>

/** Revoke the local Lizhi grant and hide retained private subscription updates.
 * @returns Whether revocation was persisted; unknown outcomes require a connection recheck.
 */
@Remote async disconnectLizhiNative(): Promise<FeedAccountResult<boolean>>

/** Read the verified Douban FM account without native music credentials.
 * @returns Safe display identity or a classified owner-access failure.
 */
@Remote async doubanNativeConnection(): Promise<FeedAccountResult<DoubanNativeConnection | null>>

/** Sign in through the trusted Desktop window and verify the native music account before saving it.
 * @param reconnect - Preserve the current grant until a replacement is verified.
 * @param signal - Owner cancellation, propagated to the dedicated authorization window.
 * @returns Verified account; closing or cancelling retains the previous grant.
 */
@Remote async connectDoubanNative(reconnect: boolean, signal: AbortSignal): Promise<FeedAccountResult<DoubanNativeConnection>>

/** Revoke only the local Douban FM grant and hide its retained private queue and saved songs.
 * @returns Whether revocation was persisted; unknown mutation outcomes require a connection recheck.
 */
@Remote async disconnectDoubanNative(): Promise<FeedAccountResult<boolean>>

/** Read the verified Yangshipin account without native access tokens.
 * @returns Confirmed display identity or a classified owner-access failure.
 */
@Remote async yangshipinNativeConnection(): Promise<FeedAccountResult<YangshipinNativeConnection | null>>

/** Request an SMS code for the owner's mainland-China phone number.
 * @param countryCode - Supported native calling code, 86.
 * @param phone - Owner-entered national phone number.
 * @param reconnect - Preserve the current grant until another account is verified.
 * @returns Expiring attempt, accepted SMS request, or the required official interactive challenge.
 */
@Remote async beginYangshipinNative(countryCode: string, phone: string, reconnect?: boolean): Promise<FeedAccountResult<YangshipinNativeAuthorization>>

/** Submit the official interactive challenge result through the original SMS request.
 * @param state - Active native authorization identifier.
 * @param answer - Ticket and random value produced by the official widget, never manually entered.
 * @returns Accepted code request or another provider challenge; delivery is never retried automatically.
 */
@Remote async answerYangshipinNativeChallenge(state: YangshipinNativeAuthorizationState, answer: YangshipinNativeChallengeAnswer): Promise<FeedAccountResult<YangshipinNativeAuthorization>>

/** Verify the owner-entered SMS code and persist only a complete current-account grant.
 * @param state - Active native authorization identifier.
 * @param code - Owner-entered SMS verification code.
 * @returns Verified connection or an explicit first-party registration/verification requirement.
 */
@Remote async finishYangshipinNative(state: YangshipinNativeAuthorizationState, code: string): Promise<FeedAccountResult<YangshipinNativeCompletion>>

/** Cancel a pending Yangshipin attempt while retaining the connected account.
 * @param state - Exact pending authorization identifier.
 * @returns Whether the attempt was cancelled before its credential commit.
 */
@Remote async cancelYangshipinNative(state: YangshipinNativeAuthorizationState): Promise<FeedAccountResult<boolean>>

/** Revoke the local Yangshipin grant and fence private followed-channel snapshots.
 * @returns Whether no grant remains, or a classified storage/access failure.
 */
@Remote async disconnectYangshipinNative(): Promise<FeedAccountResult<boolean>>

/** Read the verified BeReal native account without access tokens.
 * @returns Current confirmed account or a classified owner-access failure.
 */
@Remote async beRealNativeConnection(): Promise<FeedAccountResult<BeRealNativeConnection | null>>

/** Prepare a first-party interactive BeReal verification challenge; this action sends no SMS.
 * @param phone - Owner-entered E.164 phone number.
 * @param reconnect - Allow replacing the saved account only after successful verification.
 * @returns Expiring verification attempt and official widget configuration.
 */
@Remote async beginBeRealNative(phone: string, reconnect?: boolean): Promise<FeedAccountResult<BeRealNativeAuthorization>>

/** Submit the official widget result and request one SMS for that attempt.
 * @param state - Active local authorization identifier.
 * @param validation - Result returned by the official interactive widget.
 * @returns Accepted OTP request or a classified failure; failed delivery is never automatically repeated.
 */
@Remote async completeBeRealNativeChallenge(state: BeRealNativeAuthorizationState, validation: string): Promise<FeedAccountResult<BeRealNativeAuthorization>>

/** Verify an SMS code and commit only the provider-confirmed existing account.
 * @param state - Active local authorization identifier.
 * @param code - User-entered six-digit SMS code.
 * @returns Connected account or a registration requirement; no account is created automatically.
 */
@Remote async finishBeRealNative(state: BeRealNativeAuthorizationState, code: string): Promise<FeedAccountResult<BeRealNativeCompletion>>

/** Cancel one uncommitted BeReal attempt while retaining the saved account.
 * @param state - Exact attempt to cancel.
 * @returns Whether that attempt was cancelled before its credential commit.
 */
@Remote async cancelBeRealNative(state: BeRealNativeAuthorizationState): Promise<FeedAccountResult<boolean>>

/** Revoke the local BeReal native grant and fence retained private posts.
 * @returns Whether no grant remains; storage errors do not claim disconnection.
 */
@Remote async disconnectBeRealNative(): Promise<FeedAccountResult<boolean>>

/** Check the owner's local Saved Stories grant without reading Apple cloud identity.
 * @returns The last verified local state, or a classified access/storage failure.
 */
@Remote async appleNewsLocalConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Authorize the fixed macOS user's native Saved Stories store after an explicit owner action.
 * @returns Connection or permission state; no OS privacy setting is changed.
 */
@Remote async connectAppleNewsLocal(): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Revoke the owner's local Saved Stories grant and fence its retained snapshots.
 * @returns Whether the revocation was saved, or a classified failure.
 */
@Remote async disconnectAppleNewsLocal(): Promise<FeedAccountResult<boolean>>

/** Read the independent cached editorial-list authorization without inferring the active News region.
 * @returns Local consent, native availability or explicitly ambiguous cached configuration.
 */
@Remote async appleNewsEditorialCacheConnection(): Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>>

/** Authorize uniquely identifiable cached editorial lists, independently of all other local News scopes.
 * @param signal - Owner cancellation before the grant commit.
 * @returns Local cached-list consent or typed permission/ambiguity failure.
 */
@Remote async connectAppleNewsEditorialCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>>

/** Revoke only editorial-cache consent and hide retained Top Stories and configured Trending summaries.
 * @returns Whether the independent revocation was saved; unknown outcomes require a connection recheck.
 */
@Remote async disconnectAppleNewsEditorialCache(): Promise<FeedAccountResult<boolean>>

/** Read the independent local following-cache grant without claiming an Apple cloud login.
 * @returns Current local following-cache authorization and native-store availability.
 */
@Remote async appleNewsFollowingCacheConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Authorize native following membership and selected cached channel metadata independently of other News scopes.
 * @param signal - Owner cancellation before the grant commit.
 * @returns Verified local-store consent or an explicit permission/availability state.
 */
@Remote async connectAppleNewsFollowingCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Revoke only the local following-cache consent and hide its retained channel snapshots.
 * @returns Whether revocation was persisted; storage uncertainty requires a connection recheck.
 */
@Remote async disconnectAppleNewsFollowingCache(): Promise<FeedAccountResult<boolean>>

/** Read only the separate local News channel-cache authorization state.
 * @returns Current OS cache grant state; Saved Stories authorization does not grant this scope.
 */
@Remote async appleNewsCacheConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Authorize fixed-container cached channel stories after an explicit owner action.
 * @param signal - Owner cancellation before the cache authorization commits.
 * @returns Verified cache permission state, without reading Apple cloud account identity or modifying Saved Stories consent.
 */
@Remote async connectAppleNewsCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsNativeConnection>>

/** Revoke only the local cached-channel consent.
 * @returns Whether that grant is gone; the separate Saved Stories authorization is preserved.
 */
@Remote async disconnectAppleNewsCache(): Promise<FeedAccountResult<boolean>>

/** Read the verified native Maimai connection without credentials.
 * @returns Owner-safe account identity or a classified failure.
 */
@Remote async maimaiNativeConnection(): Promise<FeedAccountResult<MaimaiNativeConnection | null>>

/** Request one SMS code after an explicit owner action.
 * @param countryCode - Phone calling code without a plus sign.
 * @param phone - National phone number.
 * @param reconnect - Keep the previous grant until replacement succeeds.
 * @returns Expiring OTP or provider challenge view; delivery is never retried automatically.
 */
@Remote async beginMaimaiNative(countryCode: string, phone: string, reconnect?: boolean): Promise<FeedAccountResult<MaimaiNativeAuthorization>>

/** Submit the owner's image challenge text through the original OTP attempt.
 * @param state - Opaque active attempt identifier.
 * @param answer - User-entered image text, never a technical verification token.
 * @returns Updated delivery or challenge view. Widget completion uses completeMaimaiNativeWidget.
 */
@Remote async answerMaimaiNativeChallenge(state: MaimaiNativeAuthorizationState, answer: string): Promise<FeedAccountResult<MaimaiNativeAuthorization>>

/** Submit the official widget's completed verification to the native OTP attempt.
 * @param state - Opaque active attempt identifier.
 * @param validation - Result emitted by the official interactive widget, never manually entered.
 * @returns Updated delivery or challenge view; the provider verifies the widget result before accepting delivery.
 */
@Remote async completeMaimaiNativeWidget(state: MaimaiNativeAuthorizationState, validation: string): Promise<FeedAccountResult<MaimaiNativeAuthorization>>

/** Cancel one pending OTP attempt while preserving the saved native account.
 * @param state - Opaque attempt being closed.
 * @returns Whether that attempt was active and cancelled.
 */
@Remote async cancelMaimaiNative(state: MaimaiNativeAuthorizationState): Promise<FeedAccountResult<boolean>>

/** Verify the owner-entered SMS code and persist only a complete existing-account grant.
 * @param state - Opaque active attempt identifier.
 * @param code - Numeric SMS verification code.
 * @returns Connection or a first-party registration/verification requirement; neither requirement saves a grant.
 */
@Remote async finishMaimaiNative(state: MaimaiNativeAuthorizationState, code: string): Promise<FeedAccountResult<MaimaiNativeCompletion>>

/** Cancel pending native Maimai work and clear its local grant.
 * @returns Whether the credential is gone, or a classified failure. Browser and issuer grants are independent.
 */
@Remote async disconnectMaimaiNative(): Promise<FeedAccountResult<boolean>>

/** Discover local WeChat account candidates through the bundled provider.
 * @param signal - Client cancellation, forwarded to fixed-location discovery.
 * @returns Safe account candidates or an actionable state. Only the Host owner can enumerate local accounts.
 */
@Remote async discoverWechatFeedAccounts(signal: AbortSignal): Promise<WechatSetupState>

/** Authorize one discovered local WeChat account without accepting paths, helper hashes or developer settings.
 * @param candidate - Opaque candidate from the active provider's discovery.
 * @param signal - Client cancellation; the provider owns its configuration commit point.
 * @returns Verified connection or an actionable state. Preflight failures preserve settings; committed selections may be disconnected.
 */
@Remote async connectWechatFeedAccount(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState>

/** List the Host owner's legacy, unverified saved account names for cleanup.
 * @returns Legacy saved account names without passwords; these do not indicate sign-in.
 */
@Remote async platformConnections(): Promise<PlatformAccountConnection[]>

/** Reject unsupported generic password sign-in without changing legacy saved credentials.
 * @param source - Catalog source identifier.
 * @param account - Username, email, phone, or handle for the platform.
 * @param password - Password or token for the platform.
 * @returns Unavailable for valid input; use the platform browser or provider authorization flow.
 */
@Remote async connectPlatformAccount( source: FeedSourceId, account: string, password: string, ): Promise<FeedAccountResult<PlatformAccountConnection>>

/** Remove the Host owner's saved platform account and password.
 * @param source - Catalog source identifier.
 * @returns Whether the credential is gone.
 */
@Remote async disconnectPlatformAccount(source: FeedSourceId): Promise<boolean>
```

Types: [AppleNewsEditorialCacheConnection](workspace.md#native-feed-authorization) · [AppleNewsNativeConnection](workspace.md#native-feed-authorization) · [BeRealNativeAuthorization](workspace.md#native-feed-authorization) · [BeRealNativeAuthorizationState](workspace.md#native-feed-authorization) · [BeRealNativeCompletion](workspace.md#native-feed-authorization) · [BeRealNativeConnection](workspace.md#native-feed-authorization) · [DoubanNativeConnection](workspace.md#native-feed-authorization) · [FeedAccountResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedCrossSourceSearchRequest](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedFlow](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedItemRef](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedItemResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedModelAuthorization](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedReadResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSearchRequest](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSearchResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSource](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSourceId](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSubscriptionList](../../packages/workspace/feed-collector/README.md#use-this-package) · [FeedSubscriptionRequest](../../packages/workspace/feed-collector/README.md#use-this-package) · [IssuerAuthorization](../../packages/workspace/feed-collector/README.md#use-this-package) · [IssuerCompletionResult](../../packages/workspace/feed-collector/README.md#use-this-package) · [IssuerConnection](../../packages/workspace/feed-collector/README.md#use-this-package) · [IssuerProviderId](../../packages/workspace/feed-collector/README.md#use-this-package) · [LizhiNativeConnection](workspace.md#native-feed-authorization) · [MailboxConnection](../../packages/workspace/feed-collector/README.md#use-this-package) · [MailboxProviderId](../../packages/workspace/feed-collector/README.md#use-this-package) · [MaimaiNativeAuthorization](workspace.md#native-feed-authorization) · [MaimaiNativeAuthorizationState](workspace.md#native-feed-authorization) · [MaimaiNativeCompletion](workspace.md#native-feed-authorization) · [MaimaiNativeConnection](workspace.md#native-feed-authorization) · [MastodonAttemptId](../../packages/workspace/feed-collector/README.md#use-this-package) · [MastodonAuthorization](../../packages/workspace/feed-collector/README.md#use-this-package) · [MastodonConnection](../../packages/workspace/feed-collector/README.md#use-this-package) · [PlatformAccountConnection](workspace.md#native-feed-authorization) · [WechatSetupCandidateId](workspace.md#native-feed-authorization) · [WechatSetupState](workspace.md#native-feed-authorization) · [YangshipinNativeAuthorization](workspace.md#native-feed-authorization) · [YangshipinNativeAuthorizationState](workspace.md#native-feed-authorization) · [YangshipinNativeChallengeAnswer](workspace.md#native-feed-authorization) · [YangshipinNativeCompletion](workspace.md#native-feed-authorization) · [YangshipinNativeConnection](workspace.md#native-feed-authorization)

Source: [`packages/workspace/feed-collector/src/index.ts`](../../packages/workspace/feed-collector/src/index.ts)

<a id="ctxmessagecontroller--messagecontroller"></a>

### `ctx.messageController` — `MessageController`

The runtime owns authorization, storage, and source jobs; this service owns the Remote methods.

```ts cordis-catalog
/** Authorizes a paused source without accepting executable paths from the browser.
 * @param source - accepted source identifier.
 * @param epoch - current native connection shown by the settings page.
 */
@Remote async authorizeSource(source: string, epoch: NativeMessageEpoch): Promise<void>

/** Authorizes the accepted native storage only after a user presses its settings action.
 * @param home - accepted storage directory shown by the settings form.
 * @param sha256 - accepted native executable digest shown by the settings form.
 */
@Remote async authorizeCredentials(home: string, sha256: string): Promise<void>

/**
 * Read runtime availability and configured source health without reading message bodies.
 * @returns current source states, counts, last-success times, and refusal codes.
 */
@Remote status(): Promise<CaptureSnapshot>

/**
 * Observe source health independently of model Sessions and source worker lifetimes.
 * @param signal - browser observation or Remote withdrawal lifetime.
 * @returns complete content-free snapshots until cancelled.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<CaptureSnapshot>

/**
 * Request a bounded historical sweep without granting new accounts or changing automatic capture intent.
 * @param source - configuration name of an already authorized source.
 * @param epoch - current native connection shown by the settings page.
 * @returns after the request is admitted; completion appears in status.
 */
@Remote async sync(source: string, epoch: NativeMessageEpoch): Promise<void>

/**
 * Cancel an admitted historical sweep; continuous capture remains controlled by accepted source settings.
 * @param source - configuration name of the authorized source.
 * @param epoch - current native connection shown by the settings page.
 * @returns after pending work is cancelled and a one-shot reader exits.
 */
@Remote async cancelSync(source: string, epoch: NativeMessageEpoch): Promise<void>

/**
 * Prepare, start, stop, or inspect the profile-owned QQ provider.
 * @param account - account accepted by the QQ provider configuration.
 * @param action - fixed provider operation; QQ sending and arbitrary URLs are unavailable.
 * @param epoch - current native connection shown by the settings page.
 * @returns content-free provider status or an ephemeral login QR image.
 */
@Remote async qq(account: string, epoch: NativeMessageEpoch, action: 'prepare' | 'start' | 'stop' | 'status' | 'login'): Promise<string>

/**
 * Store the provider signature-service token in the native OS credential store.
 * @param account - account accepted by the QQ provider configuration.
 * @param token - write-only masked input; never part of settings or a response.
 * @param epoch - current native connection shown by the settings page.
 * @returns after native credential storage confirms the write; provider validation is reported by login status.
 */
@Remote async qqAuthorize(account: string, epoch: NativeMessageEpoch, token: string): Promise<void>

/**
 * List the configured WeChat accounts.
 * @returns each authorized WeChat source with its capture health.
 */
@Remote wechatAccounts(): Promise<WechatAccount[]>

/**
 * Read the recently active conversations of one account.
 * @param account - account already granted by the message runtime.
 * @param options - kind and text filter, continuation, and page size from 1 to 1000.
 * @returns conversations with their newest message; names and text are untrusted.
 */
@Remote wechatConversations( account: string, options: { kind?: WechatContactKind; search?: string; cursor?: string; limit: number }, ): Promise<WechatConversationPage>

/**
 * Read one conversation newest first.
 * @param account - account already granted by the message runtime.
 * @param conversationId - conversation inside the grants.
 * @param options - continuation and page size from 1 to 1000.
 * @returns messages; names and text are untrusted.
 */
@Remote wechatMessages(account: string, conversationId: string, options: { cursor?: string; limit: number }): Promise<WechatMessagePage>

/**
 * Read the contact list of one account.
 * @param account - account already granted by the message runtime.
 * @param options - kind and text filter, continuation, and page size from 1 to 1000.
 * @returns one contact page with totals by kind.
 */
@Remote wechatContacts( account: string, options: { kind?: WechatContactKind; search?: string; cursor?: string; limit: number }, ): Promise<WechatContactPage>

/**
 * Read the facts and members of one group.
 * @param account - account already granted by the message runtime.
 * @param conversationId - group conversation inside the grants.
 * @param options - continuation and page size from 1 to 1000.
 * @returns the group, or a null group when none is stored, with one member page.
 */
@Remote wechatGroup(account: string, conversationId: string, options: { cursor?: string; limit: number }): Promise<WechatGroupPage>

/**
 * Read a stored image attachment.
 * @param account - account already granted by the message runtime.
 * @param mediaId - attachment id from a message.
 * @returns a PNG, JPEG, GIF or WebP image within imageMaxBytes, else null.
 */
@Remote wechatImage(account: string, mediaId: string): Promise<{ mediaType: string; base64: string } | null>

/**
 * Follow one account's stored changes. A read that fails before the first marker, or a withdrawn account grant,
 * ends the stream with an error; other later failures are retried at the next check.
 * @param account - account already granted by the message runtime.
 * @param signal - browser observation or Remote withdrawal lifetime.
 * @returns the current marker, then each changed marker until cancelled.
 */
@Remote({ mode: 'stream' }) async *wechatFollow(account: string, signal: AbortSignal): AsyncIterable<WechatChangeMarker>

/**
 * Discover local WeChat accounts through the optional onboarding provider.
 * @param signal - client cancellation.
 * @returns candidates, or an unavailable state with its reason.
 */
@Remote async wechatDiscover(signal: AbortSignal): Promise<WechatSetupState>

/**
 * Connect one discovered account.
 * @param candidate - opaque candidate from discovery.
 * @param signal - client cancellation before the provider commits its configuration.
 * @returns the connection state, or an unavailable state with its reason.
 */
@Remote async wechatConnect(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState>

/** Begin a bounded native text import for an already authorized account.
 * @param account - target account, also required in the archive header.
 * @param records - exact archive row count.
 * @param epoch - accepted native connection.
 * @returns opaque staging job ID; no messages are committed yet.
 */
@Remote async beginImport(account: string, records: number, epoch: NativeMessageEpoch): Promise<MessageImportJobId>

/** Stage complete JSONL rows without committing records.
 * @param job - native staging job ID.
 * @param lines - complete rows within the native page limit.
 * @param epoch - native connection which created the job.
 */
@Remote async appendImport(job: MessageImportJobId, lines: string, epoch: NativeMessageEpoch): Promise<void>

/** Commit a complete archive; the target's collectors must be paused.
 * @param account - authorized target account.
 * @param job - native staging job ID.
 * @param epoch - native connection which created the job.
 */
@Remote async finishImport(account: string, job: MessageImportJobId, epoch: NativeMessageEpoch): Promise<void>

/** Discard uncommitted import rows; committed messages are unaffected.
 * @param job - native staging job ID.
 * @param epoch - native connection which created the job.
 */
@Remote async cancelImport(job: MessageImportJobId, epoch: NativeMessageEpoch): Promise<void>

/**
 * Stream an immutable account-scoped JSONL snapshot; cancellation releases the native memory snapshot.
 * @param account - account already granted by the message runtime.
 * @param signal - browser download or Remote lifetime.
 * @param epoch - current native connection shown by the settings page.
 * @returns a header followed by every captured message, with no credentials or raw inbox envelopes.
 */
@Remote({ mode: 'stream' }) async *exportMessages(account: string, epoch: NativeMessageEpoch, signal: AbortSignal): AsyncIterable<string>

/**
 * Delete authorized local records only after all capture for the account is paused.
 * @param account - account already granted by the runtime.
 * @param confirmation - exact account confirmation entered in the settings page.
 * @param epoch - current native connection shown by the settings page.
 * @returns after deletion and consumer revocation commit; original client databases are not accessed.
 */
@Remote async deleteMessages(account: string, confirmation: string, epoch: NativeMessageEpoch): Promise<void>
```

Types: [CaptureSnapshot](../../packages/experimental/messages/README.md#use-this-package) · [MessageImportJobId](../../packages/experimental/messages/README.md#use-this-package) · [NativeMessageEpoch](../../packages/experimental/messages/README.md#use-this-package) · [WechatAccount](../../packages/experimental/messages/README.md#use-this-package) · [WechatChangeMarker](../../packages/experimental/messages/README.md#use-this-package) · [WechatContactKind](../../packages/experimental/messages/README.md#use-this-package) · [WechatContactPage](../../packages/experimental/messages/README.md#use-this-package) · [WechatConversationPage](../../packages/experimental/messages/README.md#use-this-package) · [WechatGroupPage](../../packages/experimental/messages/README.md#use-this-package) · [WechatMessagePage](../../packages/experimental/messages/README.md#use-this-package) · [WechatSetupCandidateId](workspace.md#native-feed-authorization) · [WechatSetupState](workspace.md#native-feed-authorization)

Source: [`packages/experimental/api-messages/src/index.ts`](../../packages/experimental/api-messages/src/index.ts)

<a id="ctxnativeprojectruns--nativeprojectruns"></a>

### `ctx.nativeProjectRuns` — `NativeProjectRuns`

Event-driven project scheduler; startup reuses retained authority, while status reads never admit work.

```ts cordis-catalog
/**
 * Read retained automatic verification admission without starting work.
 * @param projectId - logical project identity.
 * @returns current admission facts; a valid delivery receipt takes precedence over execution admission failures.
 */
autoState(projectId: string): NativeAutoVerificationState | null

/**
 * Reserve a bounded continuation of the exact project-owned producer after a truncated model response.
 * @param runId - actual native attempt.
 * @param turn - durable Session terminal turn.
 * @param reason - actual terminal reason.
 * @returns true when continuation delivery or its visible failure was handled durably.
 */
continueProducerTurn(runId: string, turn: number, reason: TurnEndReason): Promise<boolean>

/**
 * Read one persisted project execution without starting work.
 * @param id - durable project execution identity.
 * @returns recorded execution state.
 */
get(id: string): ProjectRunRecord

/**
 * List project executions owned by the current reader.
 * @param projectId - readable logical project.
 * @param actorId - current reader and recorded authorizer.
 * @returns authorized execution history, newest first.
 */
list(projectId: string, actorId: string): ProjectRunRecord[]

/**
 * Authorize bounded resubmission only by an exact failed reviewer of the retained accepted source version.
 * @param id - original project execution and unchanged attempt budget.
 * @param taskId - task retained in that delegation's review scope.
 * @param reviewerAgentId - originally authorized independent member.
 * @param reviewId - exact rejected revalidation with no unknown pending decision.
 */
assertReviewRecoveryAuthorization(id: string, taskId: string, reviewerAgentId: string, reviewId: string): void

/**
 * Recheck the persisted project delegation before every independent decision.
 * @param id - project execution.
 * @param taskId - reviewed task.
 * @param reviewerAgentId - independently executing member.
 * @param admittedReviewId - exact retained review allowed to finish while a sibling blocks scheduling.
 */
assertReviewAuthorization(id: string, taskId: string, reviewerAgentId: string, admittedReviewId?: string): void

/**
 * Start a bounded project execution after the ordinary caller has validated user authority.
 * Historical generated verification tasks are excluded from the admitted business task set.
 * @param input - project, reviewer, delivery member and stable command key.
 * @param authorization - trusted current conversation scope.
 * @param authorize - current caller permission checked before durable admission.
 * @returns durable execution, with no assumed completion.
 */
async startProject(input: { projectId: string; reviewerAgentId: string; deliveryAgentId: string; requestId: string }, authorization: NativeProjectAuthorization, authorize: () => void): Promise<ProjectRunRecord>

/**
 * Control an existing project execution; cancellation stops its current workers, without undoing prior effects.
 * Startup, scheduling recovery, and explicit resume reconcile known historical generated tasks after current checks pass.
 * @param id - selected execution.
 * @param action - explicit lifecycle command.
 * @param expectedRevision - observed durable revision.
 * @param authorize - current caller permission.
 * @returns committed state.
 */
async control(id: string, action: 'pause' | 'resume' | 'cancel', expectedRevision: number, authorize: () => void): Promise<ProjectRunRecord>
```

Types: [NativeAutoVerificationState](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TurnEndReason](session.md)

Source: [`packages/api/space-controller/src/project-run.ts`](../../packages/api/space-controller/src/project-run.ts)

<a id="ctxnativereviews--nativereviewcontroller"></a>

### `ctx.nativeReviews` — `NativeReviewController`

Independent review admission and decisions; no ordinary conversation receives review authority.

```ts cordis-catalog
/**
 * Reconcile one exact committed acceptance before dependent scheduling and durable acknowledgment.
 * Manual decisions are unaffected; unmatched native decisions reject without granting approval.
 * @param event - Trusted notification committed atomically with its immutable receipt.
 * @returns completion after matching native review state is durably approved; repeated delivery is idempotent.
 */
async reconcileCommittedAcceptance(event: AcceptanceEvent): Promise<void>

/**
 * Read retained background admission progress without starting review work.
 * @param taskId - Task whose latest automatic submission is requested.
 * @returns Current submitted attempt progress, or latest retained progress when no submission remains; null before automatic inspection.
 */
autoState(taskId: string): NativeAutoReviewState | null

/**
 * Count reviews occupying automatic admission capacity.
 * @returns Number of retained reviews still starting, reviewing, or committing a decision.
 */
activeCount(): number

/**
 * Read one persisted independent review.
 * @param id - review identity.
 * @returns detached persisted review, when present.
 */
get(id: string): NativeReviewRecord | undefined

/**
 * List the retained independent reviews of one task.
 * @param taskId - task identity.
 * @returns detached retained independent review attempts for the task.
 */
list(taskId: string): NativeReviewRecord[]

/**
 * Find the review assigned to one exact reviewer Session.
 * @param sessionId - reviewer Session identity.
 * @returns its detached independent review receipt, including a terminal decision when present.
 */
forSession(sessionId: string): NativeReviewRecord | undefined

/**
 * Identify current criteria and the selected immutable evidence for bounded review admission.
 * @param taskId - Reviewed task.
 * @param sourceRunId - Retained execution attempt, including an ended accepted attempt.
 * @param authorizer - Trusted current evidence reader.
 * @param projectId - Associated project whose criteria apply.
 * @returns Digest shared by reviewers of this exact evidence version.
 */
baselineVersion(taskId: string, sourceRunId: string, authorizer: string, projectId: string): string

/**
 * Check a retained verdict against the exact selected evidence without creating a review or approval.
 * @param id - retained review whose findings may authorize scoped correction.
 * @returns whether current requirements, exact candidate evidence, and readable digests still match.
 */
reviewMatchesSelectedCandidate(id: NativeReviewId): boolean

/**
 * Start one bounded independent reviewer over the task's selected immutable evidence.
 * @param request - Trusted caller and requested independent member.
 * @param authorize - Current initiating scope checked before and after queued admission.
 * @returns Detached durable review receipt; replay never starts a second Session.
 */
async request(request: NativeReviewRequest, authorize: () => void): Promise<NativeReviewRecord>

/**
 * Resume a rejected read-only revalidation decision in its original Session under a new explicit bounded authorization.
 * Each unique request consumes one remaining admission for this project authority and exact evidence version.
 * Unknown decisions, changed evidence or authority, and exhausted admission or continuation policy reject without granting work.
 * @param id - Failed independent revalidation whose prior decision did not commit.
 * @param requestId - Durable explicit recovery identity; replay never grants another continuation.
 * @param authorize - Current owner or retained project recovery authority.
 * @returns Detached review with a durable continuation reservation; previous counts and evidence remain intact.
 */
async resumeRejectedDecision(id: string, requestId: string, authorize: () => void): Promise<NativeReviewRecord>

/**
 * Resolve only source observations frozen in the candidate of this authorized reviewer Session.
 * @param sessionId - actual readonly independent reviewer.
 * @returns detached original producer observations; no source root or working-version authority is granted.
 */
producerEvidenceReads(sessionId: string): readonly TaskEvidenceRead[]

/**
 * Record metadata from a successful exact read by the actual independently authorized reviewer Session.
 * Validation obtains fresh synchronous authority after the queue wait; the scope ends before durable persistence.
 * @param sessionId - trusted tool caller, never a producer identity supplied by model arguments.
 * @param observation - returned source metadata and optional exact capture, without content bytes.
 * @param call - committed tool-call identity and tool name supplied by the execution pipeline.
 * @param readIndex - position within this tool call's successful source reads.
 * @returns stable read identity; replay requires identical observed facts and never changes the candidate.
 */
async recordEvidenceRead(sessionId: string, observation: NativeReadObservation, call: OrsusCallContext, readIndex: number): Promise<NativeReviewReadId>

/**
 * Query actual successful reviewer reads without changing producer evidence or the review version.
 * @param id - retained independent review identity.
 * @param actorId - current review authorizer and exact evidence reader.
 * @returns detached readable observations; legacy reviews have no fabricated read history.
 */
observedReads(id: string, actorId: string): readonly NativeReviewRead[]

/**
 * Validate review authority once during one synchronous metadata observation; no grant crosses an async continuation.
 * Any Space, review, Session-permission or service change invalidates reuse; exact pin and page ACL checks remain live.
 * @param sessionId - Actual independent reviewer Session.
 * @param read - Synchronous observation callback, without model or tool execution.
 * @returns The callback result; exceptions propagate after the observation scope is released.
 */
withReadObservation<T>(sessionId: string, read: () => T): T

/**
 * Resolve one fixed readable input of the current independent review.
 * @param sessionId - Reviewer Session.
 * @param pageId - Allowed input.
 * @param revisionId - Explicit admitted version, or the candidate/admission baseline when omitted.
 * @returns Fixed readable revision.
 */
readRevision(sessionId: string, pageId: string, revisionId?: string): RevisionRecord & { id: string }

/**
 * Commit a decision only from its exact independent reviewer Session and fixed evidence.
 * Valid findings persist independently of execution budgets and never dispatch a producer.
 * @param sessionId - Actual calling Session, never supplied by model JSON.
 * @param args - Validated decision, current task revision, and structured findings.
 * @param signal - Calling tool cancellation.
 * @returns Decision and retained review identity.
 */
async decideForSession(sessionId: string, args: OrsusArguments<'reviewDecide'>, signal: AbortSignal): Promise<JsonValue>

/**
 * Cancel an independent review under current cancellation authority.
 * @param id - review identity.
 * @param authorize - current project or caller cancellation authority.
 */
async cancel(id: string, authorize: () => void): Promise<void>
```

Types: [NativeAutoReviewState](../../packages/api/space-controller/README.md#teams-requests-and-results) · [NativeReadObservation](../../packages/workspace/workspace-tools/README.md#use-this-package) · [NativeReviewRead](../../packages/api/space-controller/README.md#independent-review) · [NativeReviewReadId](../../packages/api/space-controller/README.md#independent-review) · [OrsusCallContext](../../packages/workspace/workspace-tools/README.md#use-this-package) · [TaskEvidenceRead](../../packages/workspace/space/README.md#access-and-durable-writes)

Source: [`packages/api/space-controller/src/native-review.ts`](../../packages/api/space-controller/src/native-review.ts)

<a id="ctxorsustools--orsustoolregistry"></a>

### `ctx.orsusTools` — `OrsusToolRegistry`

Own native group availability independently from each authenticated Agent scope. Group providers are ordinary Loader plugins; they contribute no global tools.

```ts cordis-catalog
/**
 * Activate one group for existing and future selected Agent installations.
 * Provider disposal removes its tools from every live installation.
 * @param group - Unique semantic group owned by the calling plugin.
 * @returns Provider-owned disposer that withdraws that group.
 */
register(group: OrsusToolGroup): () => Promise<void>

/**
 * Read currently active providers in semantic group order.
 * @returns Groups whose Loader-owned provider is active.
 */
groups(): readonly OrsusToolGroup[]

/**
 * Install active selected groups for one authenticated Agent. Disabled groups
 * stay absent; subsequent provider enablement or HMR updates this same scope.
 * Callers must dispose the installation before releasing its trusted callbacks.
 * @param agent - Exact Agent owning all tool registrations and cleanup.
 * @param execution - Trusted application operations retaining current authorization.
 * @param groups - Explicit selected groups; omission selects all four providers.
 * @param audit - ledger that receives exactly one row per executed catalog operation; omitted, operations are not recorded.
 * @returns Agent-owned disposer removing this installation and its registrations.
 */
install(agent: Agent, execution: OrsusExecution, groups: readonly OrsusToolGroup[] = GROUPS, audit?: OrsusOperationAudit): () => Promise<void>
```

Types: [Agent](core.md)

Source: [`packages/workspace/workspace-tools/src/index.ts`](../../packages/workspace/workspace-tools/src/index.ts)

<a id="ctxprojectgraph--projectgraph"></a>

### `ctx.projectGraph` — `ProjectGraph`

Replaceable query service. Task-owner compare-and-set is the only write; other mutations remain with Space owners.

```ts cordis-catalog
/** Register current metadata from an owning business module; callers own the returned disposer with ctx.effect.
 * @param name - Unique source name, also used for its watermark.
 * @param source - Synchronous metadata observation; must check record and exact-evidence authorization.
 * @returns Disposer removing these facts from subsequent graph reads.
 */
registerSource(name: string, source: ProjectGraphSource): () => void

/** Read initial project, phase, milestone and attention-task metadata under current permissions.
 * @param access - Trusted current caller scope.
 * @param request - Full-project metadata filters, response limits and continuation.
 * @returns Fresh projection metadata and a bounded initial graph page.
 */
overview(access: ProjectGraphAccess, request: ProjectGraphOverviewRequest = {}): Promise<ProjectGraphResult>

/** Traverse visible adjacent relations without crossing filtered nodes.
 * @param access - Trusted current caller scope.
 * @param request - Focus, direction, kinds, depth and complete-result limits.
 * @returns Bounded neighborhood; cursors are bound to the entire query.
 */
expand(access: ProjectGraphAccess, request: ProjectGraphExpandRequest): Promise<ProjectGraphResult>

/** Inspect one visible node and immediate relations.
 * @param access - Trusted current caller scope.
 * @param request - Node and response limits.
 * @returns Current node metadata and its bounded one-hop neighborhood.
 */
inspect(access: ProjectGraphAccess, request: ProjectGraphInspectRequest): Promise<ProjectGraphResult>

/** Find a shortest visible relation path within the configured hop limit.
 * @param access - Trusted current caller scope.
 * @param request - Endpoints, relation filter and limits.
 * @returns Path nodes and edges, or empty arrays when no visible path exists.
 */
path(access: ProjectGraphAccess, request: ProjectGraphPathRequest): Promise<ProjectGraphResult>

/** Compare currently readable metadata with a retained observation from the same actor and scope.
 * @param access - Trusted current caller scope.
 * @param request - Previously observed revision and response limits.
 * @returns Added or updated visible nodes. Removed identities are suppressed because current visibility cannot authorize them.
 */
changes(access: ProjectGraphAccess, request: ProjectGraphChangesRequest): Promise<ProjectGraphResult>

/** Explain task readiness from current domain facts; dispatch still performs its authoritative checks.
 * @param access - Trusted current caller scope.
 * @param options - Complete result limits.
 * @returns Task candidates with unmet dependencies and explicit dispatch obligations.
 */
executionNext(access: ProjectGraphAccess, options: ProjectGraphOptions = {}): Promise<ProjectGraphResult>

/** Create or read an idempotent metadata-only project checkpoint after current authorization.
 * @param access - Trusted current caller scope.
 * @param request - Existing checkpoint id, or stable request id and title for creation.
 * @returns Durable observed watermarks; no file snapshot, execution resume, or rollback is implied.
 */
checkpoint(access: ProjectGraphAccess, request: ProjectGraphCheckpointRequest): Promise<ProjectGraphResult>

/**
 * Replace the task owner when the agreement revision still matches.
 * The agreement stores one owner principal; a successful write is the sole owner at that instant.
 * @param access - Trusted current caller scope.
 * @param request - Task page, expected agreement revision, and the next owner.
 * @returns The agreement revision after the write.
 */
setTaskOwner(access: ProjectGraphAccess, request: ProjectGraphSetTaskOwnerRequest): Promise<number>

/**
 * Agreement revision currently stored for a visible task.
 * @param access - Trusted current caller scope.
 * @param taskPageId - Task page.
 * @returns The current agreement revision, or 1 when none is stored.
 */
taskRevision(access: ProjectGraphAccess, taskPageId: string): number

/**
 * Principals who authored a candidate on the task, plus the current owner and assignee.
 * @param access - Trusted current caller scope.
 * @param taskPageId - Task page.
 * @returns Unique principal ids, sorted.
 */
candidateAuthors(access: ProjectGraphAccess, taskPageId: string): readonly string[]

/**
 * Whether a principal may accept the task: they must not have authored any candidate on it.
 * @param access - Trusted current caller scope.
 * @param request - Task page and the principal offering acceptance evidence.
 * @returns authors and whether the actor is independent of them.
 */
independentAcceptance(access: ProjectGraphAccess, request: ProjectGraphIndependentAcceptanceRequest): ProjectGraphIndependentAcceptance

/**
 * Refuse an acceptor who authored any candidate on the task.
 * @param access - Trusted current caller scope.
 * @param taskPageId - Task page.
 * @param acceptorId - Principal who would accept the task.
 */
assertIndependentReviewer(access: ProjectGraphAccess, taskPageId: string, acceptorId: string): void
```

Source: [`packages/workspace/project-graph/src/index.ts`](../../packages/workspace/project-graph/src/index.ts)

<a id="ctxspacecontroller--spacecontroller"></a>

### `ctx.spaceController` — `SpaceController`

Remote namespace `space`. Disk writes happen on this host, which owns the mounted directory.

```ts cordis-catalog
/**
 * List spaces visible to the requested actor.
 * @param request - actor whose memberships determine visibility.
 * @returns stored spaces and their active member counts.
 */
@Remote('listSpaces') listSpaces(request: { readonly actorId: string | null; readonly includeArchived?: boolean }): SpaceListValue

/** Read a bounded current project overview.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphOverview') graphOverview(request: ProjectGraphOverviewRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Expand a bounded neighborhood of authorized project relationships.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphExpand') graphExpand(request: ProjectGraphExpandRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Inspect one authorized graph node.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphInspect') graphInspect(request: ProjectGraphInspectRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Find a bounded visible relationship path.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphPath') graphPath(request: ProjectGraphPathRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Read changes since a retained scoped graph observation.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphChanges') graphChanges(request: ProjectGraphChangesRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Explain candidate work and current execution blockers.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphExecutionNext') graphExecutionNext(request: ProjectGraphOptions & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** Retain or read a metadata-only project checkpoint.
 * @param request - Project identity and bounded query.
 * @returns current authorized graph records and source revision watermarks. */
@Remote('graphCheckpoint') graphCheckpoint(request: ProjectGraphCheckpointRequest & { readonly spaceId: string; readonly projectId: string }) : Promise<ProjectGraphResult>

/** List independently authorized data roots.
 * @param request - Active logical space.
 * @returns independently browsable source roots.
 */
@Remote('dataRoots') dataRoots(request: { readonly spaceId: string }): { items: { name: string; target: DataTarget }[] }

/** List one authorized data container.
 * @param request - Container and finite page.
 * @returns authorized children and continuation. */
@Remote('dataQuery') dataQuery( request: { readonly target: DataTarget; readonly limit: number; readonly cursor?: string }, ): Promise<DataResult<DataPage<DataObject>>>

/** Read an exact bounded byte window.
 * @param request - Exact reference and byte window.
 * @returns bytes or an explicit unavailable result. */
@Remote('dataRead') dataRead( request: { readonly reference: DataReference; readonly offset: number; readonly maxBytes: number }, ): Promise<DataResult<DataContent>>

/** Resolve an authorized object reference.
 * @param request - Exact reference.
 * @returns current authorized metadata without substituting a newer version. */
@Remote('dataResolve') dataResolve(request: { readonly reference: DataReference }): Promise<DataResult<DataObject>>

/** List authorized source versions.
 * @param request - Object and finite history page.
 * @returns source versions and availability. */
@Remote('dataHistory') dataHistory( request: { readonly target: DataTarget; readonly limit: number; readonly cursor?: string }, ): Promise<DataResult<DataPage<DataVersion>>>

/** Retain bounded evidence with explicit consistency.
 * @param request - Bounded roots and consistency requirement.
 * @returns retained snapshot with per-entry outcomes. */
@Remote('dataSnapshot') dataSnapshot(request: DataSnapshotRequest & { readonly spaceId: string }): Promise<DataResult<DataSnapshot>>

/** Apply idempotent source changes.
 * @param request - Idempotent source-native changes under the current product principal.
 * @returns durable partial or complete receipt. */
@Remote('dataApply') dataApply(request: DataChangeRequest & { readonly spaceId: string }): Promise<DataResult<DataChangeReceipt>>

/**
 * Record explicit human navigation without modifying page content.
 * @param request - page opened by the current desktop actor.
 * @returns the recorded page id.
 */
@Remote('visitPage') async visitPage(request: { readonly pageId: string readonly principalId: string }): Promise<{ pageId: string }>

/**
 * Create a space.
 * @param request - title and optional directory workspace.
 * @returns the stored space.
 */
@Remote('createSpace') async createSpace(request: SpaceCreateRequest): Promise<SpaceValue>

/**
 * Rename a space.
 * @param request - space and title.
 * @returns the stored space.
 */
@Remote('renameSpace') async renameSpace(request: SpaceRenameRequest): Promise<SpaceValue>

/**
 * Change the directory a space mounts.
 * @param request - space and workspace id, or null to clear it.
 * @returns the stored space.
 */
@Remote('setMount') async setMount(request: SpaceMountRequest): Promise<SpaceValue>

/**
 * Read one space.
 * @param request - space id.
 * @returns the durable projection.
 */
@Remote('snapshot') async snapshot(request: SpaceSnapshotRequest): Promise<SpaceSnapshotValue>

/**
 * Read one space again as differences from a view the caller holds, so a change sends only what moved.
 * @param request - space, viewer, and the cursor of the held view.
 * @returns a new cursor with the differences, or with the whole view when the cursor is unknown.
 */
@Remote('snapshotChanges') async snapshotChanges(request: SpaceSnapshotChangesRequest): Promise<SnapshotUpdate>

/**
 * Apply logical project metadata as the authenticated local space owner.
 * @param request - project operation, stable request identity, and displayed revision.
 * @returns the committed authorized project overview.
 */
@Remote('applyProject') async applyProject(request: Omit<ProjectApplyRequest, 'actorId'> & { readonly actorId?: string }): Promise<{ project: ProjectOverview }>

/** Open the bound planner's native Session and admit a retry-safe kickoff turn.
 * @param request - Project, selected agent and creation request identity.
 * @returns Native Session identity.
 */
@Remote('startProjectPlanning') async startProjectPlanning( request: { projectId: string; agentId: string; requestId: string; actorId?: string }, ): Promise<{ sessionId: string }>

/** Find the retained planning conversation after reloading the project.
 * @param request - Project page to inspect.
 * @returns Authorized planning Session identity if one exists.
 */
@Remote('getProjectPlanningSession') async getProjectPlanningSession(request: { projectId: string; actorId?: string }): Promise<{ sessionId: string | null }>

/**
 * Ask the assigned Agent to save a task draft for the local owner to review.
 * @param request - exact task, current assignee, displayed plan revision, and retry identity.
 * @param signal - cancellation before prompt admission.
 * @returns the native task planning Session, without starting a task run.
 */
@Remote('startTaskPlanning') async startTaskPlanning(request: { taskId: string; plannerId: string; expectedRevision: number; requestId: string; actorId?: string }, signal: AbortSignal): Promise<{ sessionId: string }>

/** Publish the selected draft milestones and create their approved task pages.
 * @param request - Immutable draft, selection, displayed revision and retry identity.
 * @returns Current plan after adoption.
 */
@Remote('adoptProjectPlan') async adoptProjectPlan(request: { projectId: string expectedRevision: number draftVersion: number milestoneIds: readonly string[] taskBlueprintIds: readonly string[] requestId: string actorId?: string }): Promise<{ plan: StructuredPlanState }>

/**
 * Apply a formal plan lifecycle operation as the authenticated local space owner.
 * @param request - plan owner page, operation, and displayed plan revision.
 * @returns immutable plan versions and their activation and acceptance facts.
 */
@Remote('applyStructuredPlan') async applyStructuredPlan(request: Omit<PlanApplyRequest, 'actorId'> & { readonly actorId?: string }): Promise<{ plan: StructuredPlanState }>

/**
 * Replace task project links or predecessor tasks as the authenticated local space owner.
 * @param request - task, explicit association sets, and displayed relation revision.
 * @returns the committed authorized task relations.
 */
@Remote('relateTask') async relateTask(request: Omit<TaskRelationsRequest, 'actorId'> & { readonly actorId?: string }): Promise<{ relations: TaskRelations }>

/**
 * Queue an explicit product location for the next ordinary conversation request.
 * The selection grants no native permissions and never changes an execution work set.
 * @param request - Live root Session and an explicitly selected logical location.
 * @returns The location queued for the next prompt.
 */
@Remote('selectConversationContext') selectConversationContext(request: { readonly sessionId: string readonly spaceId: string readonly projectId?: string | null readonly pageId?: string | null }): { spaceId: string; projectId: string | null; pageId: string | null }

/**
 * Read actual review progress and independent candidates for the local product owner.
 * @param request - task whose submitted attempt is being inspected.
 * @returns candidates and retained review outcomes, newest first.
 */
@Remote('nativeReviewState') nativeReviewState(request: { readonly taskId: string }): SpaceReviewState

/**
 * Authorize an independent AI reviewer from the local task surface.
 * @param request - submitted task, distinct reviewer, and stable admission identity.
 * @returns retained review admission; approval is decided later by its scoped reviewer.
 */
@Remote('requestNativeReview') async requestNativeReview(request: { readonly taskId: string readonly reviewerAgentId: string readonly requestId: string readonly evidence?: 'selected' | 'working' readonly expectedCandidateId?: string }): Promise<SpaceReviewState>

/**
 * Inspect project executions without starting or accepting work.
 * @param request - project selected by the local product owner.
 * @returns bounded-role candidates and retained project execution states.
 */
@Remote('nativeProjectState') nativeProjectState(request: { readonly projectId: string }): SpaceProjectExecutionState

/**
 * Start or control project execution from an explicit local product action.
 * @param request - selected role identities for start, or current execution identity and revision for control.
 * @returns current project execution states; no submission is accepted merely by starting.
 */
@Remote('controlNativeProject') async controlNativeProject(request: { readonly projectId: string readonly action: 'start' | 'pause' | 'resume' | 'cancel' readonly reviewerAgentId?: string readonly deliveryAgentId?: string readonly requestId: string readonly projectRunId?: string readonly expectedRevision?: number }): Promise<SpaceProjectExecutionState>

/**
 * Create a page.
 * @param request - page fields.
 * @returns the page and its first revision.
 */
@Remote('createPage') async createPage(request: SpacePageCreateRequest): Promise<SpacePageValue>

/**
 * Update page fields that are not the body.
 * @param request - page id and fields.
 * @returns the stored page.
 */
@Remote('updatePage') async updatePage(request: SpacePageUpdateRequest): Promise<SpacePageMutationValue>

/**
 * Save prose in the ledger.
 * @param request - page, expected head, and text.
 * @returns the new revision.
 */
@Remote('saveText') async saveText(request: SpaceSaveTextRequest): Promise<SpaceRevisionValue>

/**
 * Write a mounted file on this host, then append a revision.
 * A digest that no longer matches the file is a conflict and does not write. The write is a Data
 * Tree edit receipted under `actorId`, so the file keeps its identity and history;
 * `space-project/save-failed` reports an `absent` or `unknown` outcome as in `saveProject`.
 * @param request - page, expected head, and text.
 * @returns the new revision.
 */
@Remote('saveMount') async saveMount(request: SpaceSaveMountRequest): Promise<SpaceRevisionValue>

/**
 * Read a bounded page of historical metadata under the viewer's current grants.
 * @param request - page, actor, and exclusive sequence cursor; omission starts at the latest revision.
 * @returns metadata without historical text or blocks, plus the next cursor.
 */
@Remote('pageRevisions') pageRevisions(request: { readonly pageId: string; readonly actorId: string; readonly beforeSequence?: number | null }): PageRevisionsPage

/**
 * Page historical task outputs without replacing fixed evidence with working copies.
 * @param request - task, current actor and optional history cursor.
 * @returns authorized exact output versions with a bounded continuation cursor.
 */
@Remote('taskOutputHistory') taskOutputHistory(request: { readonly taskId: string; readonly actorId: string; readonly cursor?: string | null }): TaskOutputHistoryPage

/**
 * Read grouped current or historical reference registrations after current permission checks.
 * @param request - target page and explicit reader.
 * @returns visible source groups.
 */
@Remote('referenceSources') referenceSources(request: { readonly pageId: string; readonly actorId: string; readonly history: boolean }): readonly ReferenceSourceGroup[]

/**
 * Read stable project verification targets under the authenticated actor's access.
 * @param request - logical project identity.
 * @returns authorized targets without executing or scheduling verification.
 */
@Remote('verificationTargets') verificationTargets(request: { readonly projectId: string; readonly actorId: string }): readonly VerificationTargetView[]

/**
 * Read a bounded page of retained verification cases and exact report references.
 * @param request - target identity and optional continuation cursor.
 * @returns authorized historical cases without changing their acceptance.
 */
@Remote('verificationHistory') verificationHistory(request: { readonly targetId: string; readonly actorId: string; readonly cursor?: string; readonly limit?: number }): VerificationHistory

/**
 * Read recorded step progress and provider-reported usage for the current Work viewer's attempt.
 * @param request - task, attempt, and the viewer selected on the trusted local product session.
 * @param signal - cancellation of this observation.
 * @returns attempt metrics, or null when the viewer or recorded Session range cannot supply them.
 * @throws {RemoteError} if the caller is external, the read fails, or it is cancelled.
 */
@Remote('taskRunMetrics') async taskRunMetrics(request: { readonly taskId: string; readonly runId: string; readonly actorId: string }, signal: AbortSignal): Promise<SpaceTaskRunMetrics | null>

/**
 * Load one historical body only after the reader requests its details.
 * @param request - page, exact revision, and current viewing person.
 * @returns the retained authorized revision; unavailable and forbidden revisions fail identically.
 */
@Remote('pageRevision') pageRevision(request: { readonly pageId: string; readonly revisionId: string; readonly actorId: string }): { revision: RevisionRecord & { id: string } }

/**
 * Read the body a renderer should show.
 * @param request - page id.
 * @returns text, bytes, or a reason not to inline the file.
 */
@Remote('readBody') async readBody(request: SpacePageRequest & { readonly revisionId?: string }): Promise<SpaceBodyValue>

/**
 * Read a comment attachment's fixed revision under the viewer's current permission.
 * @param request - attachment page, immutable revision, and viewing principal.
 * @returns the authorized text or original file bytes with any available preview.
 */
@Remote('readCommentAttachment') async readCommentAttachment(request: { readonly pageId: string; readonly revisionId: string; readonly actorId: string }): Promise<SpaceBodyValue>

/**
 * Upload one file under a discussion page using comment permission.
 * @param request - explicit file bytes, display metadata, and the authorizing commenter.
 * @returns the attachment's immutable page/revision reference and display metadata.
 */
@Remote('uploadCommentAttachment') async uploadCommentAttachment(request: { readonly pageId: string readonly actorId: string readonly fileName: string readonly mediaType: string readonly data: string }): Promise<{ pageId: string; revisionId: string; title: string; mediaType: string }>

/**
 * Delete a page. A mounted file's bytes stay on disk.
 * @param request - page id.
 * @returns whether a page was stored.
 */
@Remote('deletePage') async deletePage(request: SpacePageRequest & { readonly trashOnly?: boolean }): Promise<SpaceDeletedValue>

/**
 * Store an authorized comment and any explicitly selected mention or attachment.
 * @param request - comment fields.
 * @returns the comment and whether a mention was found.
 */
@Remote('addComment') async addComment(request: SpaceCommentRequest): Promise<SpaceCommentValue>

/**
 * Create or update an agent and its page.
 * @param request - agent settings.
 * @returns the stored agent.
 */
@Remote('upsertAgent') async upsertAgent(request: SpaceAgentRequest): Promise<SpaceAgentValue>

/**
 * Delete an agent and its page. The session it already started stays.
 * @param request - agent id.
 * @returns whether an agent was stored.
 */
@Remote('deleteAgent') async deleteAgent(request: SpaceAgentIdRequest): Promise<SpaceDeletedValue>

/**
 * Move a task.
 * @param request - page, status, and actor.
 * @returns the stored page.
 */
@Remote('transitionTask') async transitionTask(request: SpaceTransitionRequest): Promise<SpacePageOnlyValue>

/**
 * Store an avatar image.
 * @param request - media type and base64 payload.
 * @returns the blob id.
 */
@Remote('putBlob') async putBlob(request: SpaceBlobRequest): Promise<SpaceBlobIdValue>

/**
 * Read an avatar image.
 * @param request - blob id.
 * @returns the bytes, or null when the blob is gone.
 */
@Remote('blob') blob(request: SpaceBlobReadRequest): SpaceBlobValue | null

/**
 * Adopt one project file as a page without copying its bytes.
 * @param request - space, relative path, and title.
 * @returns the page and its first revision.
 */
@Remote('adopt') async adopt(request: SpaceAdoptRequest): Promise<SpacePageValue>

/**
 * List project files and mark those that are already pages.
 * @param request - space id.
 * @returns relative paths and page ids.
 */
@Remote('project') async project(request: SpaceProjectRequest): Promise<SpaceProjectValue>

/**
 * Browse one linked project directory without creating workspace pages.
 * @param request - authorized mount and directory; an empty path selects its root.
 * @returns bounded direct entries and whether additional entries were omitted.
 */
@Remote('browseProject') async browseProject(request: SpaceProjectPathRequest): Promise<SpaceProjectDirectoryValue>

/**
 * Read one project source directly, retaining its original bytes and exact loaded digest.
 * @param request - authorized mount and file path.
 * @param signal - cancels a superseded file preview.
 * @returns bounded content, an optional Office preview, and the save precondition.
 */
@Remote('readProject') async readProject(request: SpaceProjectPathRequest, signal?: AbortSignal): Promise<SpaceProjectFileValue>

/**
 * Hand an unchanged project file to the native desktop only after an explicit user gesture.
 * @param request - current actor, mount-relative file, loaded digest and open/reveal action.
 * @param signal - gesture lifetime; cancellation stops validation and native handoff.
 * @returns native acknowledgment without disclosing the Host path to the browser.
 */
@Remote('openProjectPath') async openProjectPath(request: SpaceProjectOpenRequest, signal: AbortSignal): Promise<SpaceProjectOpenValue>

/**
 * Download an authorized project's original file without the inline preview size limit.
 * @param request - current actor, linked mount, relative file and loaded source digest.
 * @param signal - transfer cancellation.
 * @returns bounded byte frames; completion requires an unchanged source and current authorization.
 */
@Remote({ mode: 'stream' }) downloadProject(request: SpaceProjectPathRequest & { readonly expectedDigest: string }, signal: AbortSignal): AsyncIterable<SpaceProjectDownloadFrame>

/**
 * Save an existing UTF-8 project source only while its loaded digest still matches. The write is a
 * Data Tree edit: the file keeps its identity, history and checkpoints, and the receipt names the
 * authorized actor. Without a source that resolves and writes project files, the save is refused.
 * `space-project/save-failed` reports `absent` when the text was not published and `unknown` when
 * the file or its history may have changed.
 * @param request - authorized source, loaded digest, and complete replacement text.
 * @returns the committed bytes' digest and size; no page is created.
 */
@Remote('saveProject') async saveProject(request: SpaceProjectSaveRequest): Promise<SpaceProjectSavedValue>

/**
 * Create a new UTF-8 project file without replacing any existing entry. Authorization and the byte
 * limit match `saveProject`. The text rules are stricter: besides NUL, creation refuses unpaired
 * surrogates and control characters that would make the file unreadable as text. The parent
 * directory must exist, and symbolic links in the parent path and `.git` entries are refused.
 * Authorization is checked again immediately before the file is published. A concurrent writer in
 * the project can change the staged file before publication, so the returned digest can differ from
 * the file on disk; the next save with that digest then reports a conflict.
 * @param request - authorized mount, new relative file path, and complete text.
 * @returns the committed bytes' digest and size, usable as the next save precondition; no page is created.
 */
@Remote('createProjectFile') async createProjectFile(request: SpaceProjectCreateRequest): Promise<SpaceProjectSavedValue>

/**
 * Upload one file into a linked project without replacing any existing entry. Authorization, path admission and
 * publication match `createProjectFile`; the bytes are not interpreted, so binary files are accepted up to the
 * configured upload limit.
 * @param request - authorized mount, new relative file path, and base64 of the complete bytes.
 * @returns the committed bytes' digest and size; no page is created.
 */
@Remote('uploadProjectFile') async uploadProjectFile(request: SpaceProjectUploadRequest): Promise<SpaceProjectSavedValue>

/**
 * Create a new directory inside a writable linked project without replacing any existing entry.
 * @param request - authorized mount and new relative directory path.
 * @returns confirmation after the directory exists.
 */
@Remote('createProjectDirectory') async createProjectDirectory(request: SpaceProjectPathRequest): Promise<{ created: true }>

/**
 * Rename a file or directory in a linked project, or move it to another directory of the same project, without replacing
 * anything. Mounted-file pages at or below the old path follow it, and `space/changed` with reason `project-file-renamed`
 * names the old and new paths so open editor tabs rewrite their identity.
 * @param request - authorized mount, current path in `relativePath`, and the new path in `to`.
 * @returns the moved paths and how many pages were re-pointed.
 */
@Remote('renameProjectPath') async renameProjectPath(request: SpaceProjectRenameRequest): Promise<SpaceProjectRenamedValue>

/**
 * Delete a file or directory of a linked project by moving it to the host user's trash, where the person can restore it.
 * Mounted-file pages keep their history and stop resolving to a file. A directory leaves with everything inside it.
 * @param request - authorized mount and the entry's relative path.
 * @returns the name the entry has inside the trash.
 */
@Remote('deleteProjectPath') async deleteProjectPath(request: SpaceProjectPathRequest): Promise<SpaceProjectTrashedValue>

/**
 * Resolve an authorized page, source file, or conversation without materializing a copied page.
 * @param request - caller and durable target, with a revision or digest for selected content.
 * @returns exact target bytes and validated selection for display or an explicit quote.
 */
@Remote('resolveContentReference') async resolveContentReference(request: SpaceResolveContentReferenceRequest): Promise<SpaceResolvedContentReference>

/**
 * Discover readable pages and sessions, or browse exact page blocks, project children, and messages.
 * @param request - current caller, search text, and optional parent to browse without recursive filesystem scans.
 * @returns bounded authorized references and an explicit truncation flag.
 */
@Remote('referenceCandidates') async referenceCandidates(request: SpaceReferenceCandidatesRequest): Promise<SpaceReferenceCandidatesValue>

/**
 * Search page titles and head text.
 * @param request - space and query.
 * @returns hits.
 */
@Remote('search') async search(request: SpaceSearchRequest): Promise<SpaceSearchValue>

/**
 * Grant an agent access to a page.
 * @param request - page, agent, and level.
 * @returns after the grant is stored.
 */
@Remote('grant') async grant(request: SpaceGrantRequest): Promise<{ granted: true }>

/**
 * Remove an agent grant.
 * @param request - page and agent.
 * @returns whether a grant was stored.
 */
@Remote('revoke') async revoke(request: SpaceRevokeRequest): Promise<{ revoked: boolean }>

/**
 * Record a space member.
 * @param request - space, principal, and role.
 * @returns after the member is stored.
 */
@Remote('setMember') async setMember(request: SpaceMemberRequest): Promise<{ recorded: true }>

/**
 * Copy an older revision forward. A mounted page also writes the retained text to its file through
 * the same Data Tree edit and failure reports as `saveMount`.
 * @param request - page and revision.
 * @returns the new head.
 */
@Remote('restore') async restore(request: SpaceRestoreRequest): Promise<SpaceRevisionValue>

/**
 * Move a page to the trash.
 * @param request - page id.
 * @returns the stored page.
 */
@Remote('trashPage') async trashPage(request: SpacePageRequest): Promise<SpacePageOnlyValue>

/**
 * Restore a trashed page.
 * @param request - page id.
 * @returns the stored page.
 */
@Remote('untrashPage') async untrashPage(request: SpacePageRequest): Promise<SpacePageOnlyValue>

/**
 * Copy a page under a new id.
 * @param request - page id.
 * @returns the copy.
 */
@Remote('duplicatePage') async duplicatePage(request: SpacePageRequest): Promise<SpacePageValue>

/**
 * Archive or reopen a space.
 * @param request - space id and archive flag.
 * @returns the stored space.
 */
@Remote('setArchived') async setArchived(request: { readonly spaceId: string; readonly archived: boolean }): Promise<SpaceValue>

/**
 * Soft-delete a space by archiving it and sweeping its expired trash.
 * @param request - space id to delete.
 * @returns the archived space record and deleted flag.
 */
@Remote('deleteSpace') async deleteSpace(request: { readonly spaceId: string }): Promise<SpaceValue & { readonly deleted: true }>

/** Restore a soft-deleted Space to the status it had before deletion.
 * @param request - Local owner's Space.
 * @returns Restored Space.
 */
@Remote('restoreDeletedSpace') async restoreDeletedSpace(request: { readonly spaceId: string }): Promise<{ space: SpaceSnapshot['space'] }>

/**
 * Move a task page to the trash.
 * @param request - task page id.
 * @returns the trashed task page.
 */
@Remote('trashTask') async trashTask(request: SpacePageRequest): Promise<SpacePageOnlyValue>

/**
 * Restore a trashed task page.
 * @param request - task page id.
 * @returns the restored task page.
 */
@Remote('untrashTask') async untrashTask(request: SpacePageRequest): Promise<SpacePageOnlyValue>

/**
 * Permanently delete a task page.
 * @param request - task page id.
 * @returns whether the task page was deleted.
 */
@Remote('purgeTask') async purgeTask(request: SpacePageRequest): Promise<SpaceDeletedValue>

/**
 * Archive or restore a project page.
 * @param request - project page id and target archived state.
 * @returns the updated project page.
 */
@Remote('archiveProject') async archiveProject(request: { readonly pageId: string readonly archived: boolean readonly expectedRevision: number readonly requestId: string }): Promise<{ project: ProjectOverview }>

/**
 * Create a Space member with a legacy password or a temporary email credential.
 * @param request - inviting actor, member identity, role, and initial password.
 * @returns the member without its password.
 */
@Remote('inviteMember') async inviteMember(request: { readonly spaceId: string readonly actorId: string | null readonly name: string readonly role: 'owner' | 'admin' | 'member' | 'guest' readonly password: string readonly email?: string }): Promise<{ member: Pick<CredentialRecord, 'spaceId' | 'principalId' | 'name' | 'role' | 'email'> & { id: string } }>

/**
 * Verify an email invitation without issuing a token.
 * @param request - Space, invitee address, and temporary password.
 * @returns the confirmation needed to show the password replacement form.
 */
@Remote('verifyInvitation') verifyInvitation(request: { readonly spaceId: string; readonly email: string; readonly password: string }): { verified: true }

/**
 * Authenticate a Space member, replacing the temporary password first when required.
 * @param request - Space, login name or email, current password, and optional replacement.
 * @returns the authenticated member and token.
 */
@Remote('login') async login(request: { readonly spaceId: string readonly name: string readonly password: string readonly replacement?: string }): Promise<{ token: string principalId: string role: CredentialRecord['role'] name: string }>

/**
 * Resolve a space login token without returning credential material.
 * @param request - token from login.
 * @returns the member, or null.
 */
@Remote('whoami') whoami(request: { readonly token: string }): { member: { spaceId: string principalId: string role: CredentialRecord['role'] name: string } | null }

/**
 * Restore a retained producer Session without admitting a turn or extending its work set.
 * @param sessionId - existing producer Session; the project owner rechecks authorization before continuation.
 */
async restoreProducerSession(sessionId: string): Promise<void>

/** Continue an explicitly authorized retained execution through its native owner.
 * @param sessionId - Existing execution identity.
 * @param message - Durable continuation instruction from the owning project or reviewer.
 */
async continueExecution(sessionId: string, message: import('@moonweaveai/orsus-llm').UserMessage): Promise<void>

/**
 * Open the AI member's own conversation without borrowing a task session or implicit page access.
 * @param request - AI member and the person allowed to interact with it.
 * @returns the real, live Session identity, restored from storage when necessary.
 */
@Remote('openAgentConversation') async openAgentConversation(request: { readonly agentId: string; readonly actorId: string }): Promise<{ sessionId: string }>

/**
 * Start a confined session against the task agreement and pinned input revisions.
 * @param request - task and the pages this attempt may read.
 * @returns the run and work set.
 */
@Remote('startRun') async startRun(request: { readonly taskPageId: string readonly ownerPrincipalId: string readonly actorId?: string readonly sessionId?: string | null readonly readablePageIds: readonly string[] readonly toolPreset: string readonly pinRanges?: readonly { pageId: string start: number end: number unit: string blockId?: string expectedRevisionId?: string }[] }): Promise<{ run: RunRecord & { id: string }; workSet: WorkSetRecord & { id: string } }>

/**
 * Review the current record and explicitly authorize its fixed inputs for execution.
 * @param request - record, authorizer, loaded body head, and the preview being confirmed.
 * @returns the exact review or the real task attempt started on that same page.
 */
@Remote('prepareRecordRun') async prepareRecordRun(request: SpaceRecordRunRequest): Promise<SpaceRecordRunValue>

/**
 * Read real conversation choices without opening or replacing their agents.
 * @param request - AI member, conversation owner, and whether Work needs directory compatibility.
 * @returns persisted session titles and current execution availability.
 */
@Remote('taskSessions') async taskSessions(request: { readonly agentId: string readonly actorId: string readonly forExecution?: boolean }): Promise<SpaceTaskSessionsValue>

/**
 * Execute a held durable attempt through the ordinary session and goal lifecycle.
 * @param started - persisted run and its fixed work set.
 * @param execution - Task agreement, AI configuration, and optional trusted directory for a new unmounted Session.
 * @param existingSessionId - idle authorized conversation, or null for a new session.
 * @returns the admitted native run; throws after recording execution failure.
 */
async executeHeldRun(started: { run: RunRecord & { id: string }; workSet: WorkSetRecord & { id: string } }, execution: { title: string objective: string acceptanceCriteria: string /** Member note from the last rework request; named in the attempt's first message. */ reworkNote?: string owner: Pick<AgentRecord, 'instructions' | 'instructionsRevision' | 'modelId'> | undefined unmountedCwd?: string initiatorSessionId?: string | null mode?: 'spawn' | 'fork' }, existingSessionId: string | null): Promise<{ run: RunRecord & { id: string }; workSet: WorkSetRecord & { id: string } }>

/**
 * Submit the current attempt for independent acceptance.
 * @param request - run id.
 * @returns the submitted run.
 */
@Remote('submitRun') async submitRun(request: { readonly runId: string }): Promise<{ run: RunRecord & { id: string } }>

/**
 * Purge retained pages whose trash period has expired.
 * @param request - space and the instant used to expire trash older than the configured retention.
 * @returns how many pages were purged.
 */
@Remote('sweepTrash') async sweepTrash(request: { readonly spaceId: string; readonly now: string; readonly all?: boolean }): Promise<{ purged: number }>

/**
 * Ask the people who manage a page for access the caller lacks. The request and its notice carry no page title.
 * @param request - Space, page, requester, wanted level and an optional note.
 * @returns the open request.
 */
@Remote('requestPageAccess') async requestPageAccess(request: SpaceAccessRequestRequest): Promise<{ request: AccessRequestRecord & { readonly id: string } }>

/**
 * Say whether a member only reads one page, Session, or file, and whether their request is waiting.
 * @param request - Space, target and member.
 * @returns the member's standing.
 */
@Remote('accessState') accessState(request: SpaceAccessStateRequest): { viewOnly: boolean; pending: boolean }

/**
 * List the open access requests the actor can decide, each with the page title that only deciders see.
 * @param request - Space and deciding human.
 * @returns open requests, oldest first.
 */
@Remote('listAccessRequests') listAccessRequests( request: SpaceAccessRequestListRequest, ): { requests: readonly (AccessRequestRecord & { readonly id: string; readonly pageTitle: string })[] }

/**
 * Approve or deny an open access request. Only a human who manages the page decides, never an agent and never the requester.
 * @param request - request, deciding human, outcome and the granted level.
 * @returns the closed request.
 */
@Remote('decideAccessRequest') async decideAccessRequest(request: SpaceAccessDecisionRequest): Promise<{ request: AccessRequestRecord & { readonly id: string } }>

/**
 * Withdraw the caller's own open access request.
 * @param request - request and its requester.
 * @returns the withdrawn request.
 */
@Remote('withdrawAccessRequest') async withdrawAccessRequest(request: SpaceAccessWithdrawRequest): Promise<{ request: AccessRequestRecord & { readonly id: string } }>

/**
 * List the template pages the actor can read.
 * @param request - Space and reader.
 * @returns template pages, newest first.
 */
@Remote('listTemplates') listTemplates( request: { readonly spaceId: string; readonly actorId: string }, ): { pages: readonly (PageRecord & { readonly id: string })[] }

/**
 * Attribute each block of a prose page to the principal whose revision last changed it.
 * @param request - readable page and reader.
 * @returns one entry per block of the head revision.
 */
@Remote('pageBlockAuthors') pageBlockAuthors(request: { readonly pageId: string; readonly actorId: string }): { authors: readonly BlockAuthor[] }

/**
 * Store a page property with value comparison and execute configured database triggers.
 * @param request - page, property, next text, actor, and displayed value.
 * @returns the stored outcome or pending edit preview.
 */
@Remote('setProperty') async setProperty(request: { readonly pageId: string readonly propertyId: string readonly text: string readonly actorId: string readonly expectedText: string | null readonly previewId?: string | null }): Promise<PropertyValueResult>

/**
 * Execute the configured operation for a database button.
 * @param request - row, button property, and invoking principal.
 * @returns whether all configured operations were queued.
 */
@Remote('executePropertyButton') async executePropertyButton(request: { readonly pageId: string readonly propertyId: string readonly actorId: string }): Promise<{ queued: true }>

/**
 * Resolve a stale write using the selected conflict action.
 * @param request - conflict and the chosen outcome.
 * @returns the page that holds the caller's text, if one was written.
 */
@Remote('resolveConflict') async resolveConflict(request: { readonly conflictId: string readonly choice: 'keep' | 'append' | 'copy' readonly authorId: string }): Promise<{ pageId: string | null }>

/**
 * Make one person or Agent the task assignee as the authenticated local space owner.
 * The Space's edit confirmation policy applies as it does to other assignee edits.
 * @param request - task, next assignee or null, the task revision and page head read by the caller, and a confirmed preview.
 * @returns the acknowledged task revision, or the preview that must be confirmed first.
 */
@Remote('assignTask') async assignTask(request: { readonly pageId: string readonly assigneePrincipalId: string | null readonly expectedRevision: number readonly expectedHeadId: string readonly previewId?: string | null }): Promise<{ revision: number; previewId: null } | { revision: null; previewId: string }>

/**
 * Replace the task agreement used by future runs.
 * @param request - task agreement with the revision read by the caller.
 * @returns the stored objective and acknowledged agreement revision.
 */
@Remote('saveTask') async saveTask(request: { readonly pageId: string readonly expectedRevision: number readonly objective?: string readonly acceptanceCriteria?: string readonly priority?: number | null readonly budget?: { currency: string amount: number } | null readonly collaboratorIds?: readonly string[] readonly outputPageId?: string | null readonly cancelReason?: string | null readonly reopenReason?: string | null readonly failedChecks?: readonly { code: string message: string }[] }): Promise<{ objective: string revision: number }>

/**
 * Replace the prose blocks using an expected head revision.
 * @param request - blocks that replace the prose head.
 * @returns the new revision id.
 */
@Remote('editBlocks') async editBlocks(request: { readonly pageId: string readonly expectedHeadId: string readonly blocks: readonly ProseBlock[] readonly previewId?: string | null readonly authorId: string }): Promise<{ revisionId: string; previewId: null } | { revisionId: null; previewId: string }>

/**
 * Record acceptance by an authorized principal other than the assignee.
 * @param request - run, acceptor, and basis.
 * @returns the acceptance.
 */
@Remote('acceptRun') async acceptRun(request: { readonly runId: string readonly acceptedBy: string readonly basis: string readonly ruleId?: string | null }): Promise<{ acceptance: AcceptanceRecord & { id: string } }>

/**
 * Create database properties and the initial saved view.
 * @param request - database page and properties.
 * @returns the database and its first view.
 */
@Remote('defineDatabase') async defineDatabase(request: { readonly pageId: string readonly actorId: string readonly properties: readonly { name: string type: 'text' | 'number' | 'select' | 'date' | 'person' | 'checkbox' }[] }): Promise<{ database: DatabaseRecord view: ViewRecord & { id: string } }>

/**
 * Create or update a named view without replacing other views.
 * A kind without a registered validator is refused, and `config` is validated against its kind; omitting `config`
 * keeps the stored configuration of an unchanged kind, and changing the kind resets it to null.
 * The verified Space form editor owns saved form configuration.
 * @param request - view fields.
 * @returns the stored view.
 */
@Remote('saveView') async saveView(request: { readonly titleName?: string | null readonly titleIcon?: string | null readonly actorId: string readonly showAssignee?: boolean readonly chartType?: 'bar' | 'line' | 'donut' readonly chartPropertyId?: string | null readonly spaceId: string readonly databasePageId: string readonly viewId?: string readonly name: string readonly kind: string readonly config?: ViewConfig | null readonly filterPropertyId: string | null readonly filterEquals: string | null readonly sortPropertyId: string | null readonly sortDirection?: 'asc' | 'desc' readonly groupPropertyId?: string | null }): Promise<{ view: ViewRecord & { id: string } }>

/**
 * Remove a saved view from an authorized database.
 * @param request - database, view, and acting member.
 * @returns whether the view was removed.
 */
@Remote('deleteView') async deleteView(request: { readonly databasePageId: string readonly viewId: string readonly actorId: string }): Promise<{ deleted: boolean }>

/**
 * Create a database row from submitted form values.
 * @param request - database, title, and cell text.
 * @returns the new row.
 */
@Remote('submitForm') async submitForm(request: { readonly databasePageId: string readonly title: string readonly values: readonly { propertyId: string text: string }[] readonly actorId: string | null }): Promise<{ page: PageRecord & { id: string } }>

/**
 * Record a page use. Passing a session id also appends `page/used` when that session is live.
 * @param request - citation fields.
 * @returns the stored citation.
 */
@Remote('cite') async cite(request: { readonly spaceId: string readonly sessionId: string | null readonly pageId: string | null readonly revisionId: string | null readonly relativePath: string | null readonly purpose: 'read' | 'search-hit' | 'input' | 'output-check' readonly includedInPrompt: boolean readonly range?: { start: number end: number unit: string } | null }): Promise<{ citation: CitationRecord & { id: string } }>

/**
 * Agents assigned to conversations visible to the requesting person.
 * @param request - person whose private conversations and readable tasks are selected.
 * @returns session bindings.
 */
@Remote('bindings') async bindings(request: { readonly actorId: string }): Promise<SpaceBindingsValue>

/**
 * Replace the task plan and its dependency graph.
 * @param request - plan items and the tasks they wait on.
 * @returns the new plan revision.
 */
@Remote('savePlan') async savePlan(request: { readonly taskPageId: string readonly items: readonly { title: string weight: number countable: boolean parentIndex: number | null orderKey: string }[] readonly dependsOn: readonly string[] }): Promise<{ planRevision: number }>

/**
 * Accept one plan item against the current plan revision.
 * @param request - plan item to accept.
 * @returns the item id.
 */
@Remote('acceptPlanItem') async acceptPlanItem(request: { readonly itemId: string readonly acceptedBy: string }): Promise<{ itemId: string }>

/**
 * Remove a plan item from progress accounting with an explanation.
 * @param request - plan item to drop from the denominator.
 * @returns the item id.
 */
@Remote('dropPlanItem') async dropPlanItem(request: { readonly itemId: string }): Promise<{ itemId: string }>

/**
 * Cancel the task and stop its active session attempt.
 * @param request - task and a non-blank reason.
 * @returns the page id.
 */
@Remote('cancelTask') async cancelTask(request: { readonly pageId: string readonly reason: string readonly actorId: string }): Promise<{ pageId: string }>

/**
 * Reopen an accepted task with a recorded explanation.
 * @param request - done task and a non-blank reason.
 * @returns the page id.
 */
@Remote('reopenTask') async reopenTask(request: { readonly pageId: string readonly reason: string }): Promise<{ pageId: string }>

/**
 * Change the principals permitted to discover a page.
 * @param request - who may see the page in lists.
 * @returns the stored-change receipt.
 */
@Remote('setAudience') async setAudience(request: { readonly pageId: string readonly audience: 'space' | 'private' | 'team' readonly actorId: string | null }): Promise<{ stored: true }>

/**
 * Replace a comment body while preserving its anchor.
 * @param request - comment text.
 * @returns the comment id.
 */
@Remote('editComment') async editComment(request: { readonly commentId: string readonly body: string readonly actorId: string readonly expectedBody: string }): Promise<{ commentId: string }>

/**
 * Resolve or reopen the discussion containing a comment.
 * @param request - comment identity, desired state, and authorized principal.
 * @returns the root discussion identity.
 */
@Remote('resolveComment') async resolveComment(request: { readonly commentId: string; readonly resolved: boolean; readonly actorId: string }): Promise<{ commentId: string }>

/**
 * Delete comment content while retaining its child replies.
 * @param request - comment identity and current author or administrator.
 * @returns the retained comment identity.
 */
@Remote('deleteComment') async deleteComment(request: { readonly commentId: string; readonly actorId: string }): Promise<{ commentId: string }>

/**
 * Store foreground and optional background colors in page presentation metadata.
 * @param request - block color.
 * @returns the stored-change receipt.
 */
@Remote('setBlockColor') async setBlockColor(request: { readonly pageId: string readonly blockId: string readonly color: string readonly backgroundColor?: string }): Promise<{ stored: true }>

/**
 * Mark or archive the selected inbox notices.
 * @param request - mark or archive inbox rows.
 * @returns how many changed.
 */
@Remote('markNotices') async markNotices(request: { readonly spaceId: string; readonly archived: boolean; readonly actorId: string }): Promise<{ count: number }>

/**
 * Change a member display name without changing its principal id.
 * @param request - member display name.
 * @returns the stored-change receipt.
 */
@Remote('setDisplayName') async setDisplayName(request: { readonly spaceId: string readonly principalId: string readonly displayName: string }): Promise<{ stored: true }>

/**
 * Replace the selected credential password after owner authorization.
 * @param request - replacement password.
 * @returns the stored-change receipt.
 */
@Remote('resetPassword') async resetPassword(request: { readonly spaceId: string readonly actorId: string readonly principalId: string readonly password: string }): Promise<{ stored: true }>

/**
 * Acquire a time-limited writer lease for the requested host.
 * @param request - host that may write until the lease expires.
 * @returns the expiry.
 */
@Remote('acquireLease') async acquireLease(request: { readonly spaceId: string }): Promise<{ expiresAt: string }>

/**
 * Attach a directory with this host as its file writer.
 * @param request - space and directory.
 * @returns the mount.
 */
@Remote('attachMount') async attachMount(request: { readonly spaceId: string readonly directoryWorkspaceId: string readonly label: string | null readonly beforeMountId?: string | null }): Promise<{ mount: { id: string writerHost: string } }>

/**
 * Detach a mount while retaining adopted page history.
 * @param request - mount id and optional chosen replacement primary mount id (`null` leaves no user mount promoted).
 * @returns the detached mount.
 */
@Remote('detachMount') async detachMount(request: { readonly mountId: string; readonly nextPrimaryMountId?: string | null }): Promise<{ mountId: string }>

/**
 * Update the read-only / read-write access mode stored on a linked folder mount.
 * @param request - space, mount, authorizing owner/admin, and target access mode.
 * @returns the updated mount id and access mode.
 */
@Remote('setMountAccess') async setMountAccess(request: { readonly spaceId: string readonly mountId: string readonly actorId: string readonly access: 'read' | 'write' }): Promise<{ mount: { id: string; access: 'read' | 'write' } }>

/**
 * Assign the main (primary) folder role of a Space to the chosen active linked mount.
 * @param request - space, chosen active mount, and authorizing owner/admin.
 * @returns the chosen primary mount id.
 */
@Remote('setPrimaryMount') async setPrimaryMount(request: { readonly spaceId: string readonly mountId: string readonly actorId: string }): Promise<{ mountId: string }>

/**
 * Apply settings with optimistic revision checking.
 * @param request - settings patch.
 * @returns the new revision.
 */
@Remote('updateSettings') async updateSettings(request: { readonly spaceId: string readonly expectedRevision: number icon?: string | null readonly accent?: 'indigo' | 'violet' | 'teal' | 'green' | 'amber' | 'rose' readonly purpose?: string readonly boardWipLimits?: NonNullable<SpaceSettings['boardWipLimits']> readonly memberCanReadInherited?: boolean readonly memberCanWriteOwn?: boolean readonly orgStructureMinRole?: 'admin' | 'owner' readonly agentMayStartRuns?: boolean readonly residency?: string readonly samlMetadataUrl?: string readonly scimEndpoint?: string readonly auditEnabled?: boolean readonly directoryUrl?: string readonly inputUsdPerMillion?: number readonly outputUsdPerMillion?: number readonly confirm?: { purge: 'auto' | 'confirm' share: 'auto' | 'confirm' publish: 'auto' | 'confirm' crossSpace: 'auto' | 'confirm' edit: 'auto' | 'confirm' move: 'auto' | 'confirm' restore: 'auto' | 'confirm' } }): Promise<{ revision: number }>

/**
 * Remove a member and revoke its space membership.
 * @param request - member to remove.
 * @returns the principal id.
 */
@Remote('removeMember') async removeMember(request: { readonly spaceId: string readonly actorId: string readonly principalId: string }): Promise<{ principalId: string }>

/**
 * Change a member role after owner authorization.
 * @param request - role change.
 * @returns the principal id.
 */
@Remote('setRole') async setRole(request: { readonly spaceId: string readonly actorId: string readonly principalId: string readonly role: 'owner' | 'admin' | 'member' | 'guest' }): Promise<{ principalId: string }>

/**
 * Persist a reader cursor for incremental event consumption.
 * @param request - cursor.
 * @returns after it is stored.
 */
@Remote('setCursor') async setCursor(request: { readonly spaceId: string readonly principalId: string readonly pageId: string readonly unit: string readonly anchor: string }): Promise<{ stored: true }>

/**
 * Register a property trigger under the current actor authorization.
 * @param request - database automation.
 * @returns the trigger id.
 */
@Remote('addTrigger') async addTrigger(request: { readonly spaceId: string readonly databasePageId: string readonly propertyId: string readonly agentId: string readonly authorizedBy: string }): Promise<{ triggerId: string }>

/**
 * Append a database property definition.
 * @param request - property to add.
 * @returns the property count or pending edit preview.
 */
@Remote('addProperty') async addProperty(request: { readonly pageId: string readonly actorId: string readonly expectedRevision: number readonly previewId?: string | null readonly name: string readonly type: 'text' | 'number' | 'select' | 'multi-select' | 'status' | 'date' | 'person' | 'file' | 'checkbox' | 'url' | 'email' | 'phone' | 'member' | 'formula' | 'relation' | 'rollup' | 'created-time' | 'created-by' | 'last-edited' | 'unique-id' | 'button' }): Promise<{ count: number | null; previewId: string | null }>

/**
 * Save a page-owned property or a database column without replacing other definitions.
 * @param request - owning page, definition fields, actor, and displayed schema revision.
 * @returns the committed definition fields or pending edit preview.
 */
@Remote('savePropertyDefinition') async savePropertyDefinition(request: PropertyDefinitionRequest): Promise<PropertyDefinitionResult>

/**
 * Delete a property definition and its values after checking the displayed revision.
 * @param request - owning page, scope, definition, and actor.
 * @returns the new definition revision or pending edit preview.
 */
@Remote('removePropertyDefinition') async removePropertyDefinition(request: RemovePropertyDefinitionRequest): Promise<RemovePropertyDefinitionResult>

/**
 * Add or update one option of a select column, such as a task label with its color.
 * @param request - database, displayed schema revision, column, option and its name and color.
 * @returns the option id and the new schema revision.
 */
@Remote('savePropertyOption') async savePropertyOption(request: PropertyOptionSaveRequest): Promise<PropertyOptionResult>

/**
 * Merge one option into another in one transaction with its row values and saved views.
 * @param request - database, displayed schema revision, column, and the two options.
 * @returns the new schema revision and how many values and views changed.
 */
@Remote('mergePropertyOption') async mergePropertyOption(request: PropertyOptionMergeRequest): Promise<PropertyOptionResult>

/**
 * Delete one option in one transaction with its row values and saved view clauses.
 * @param request - database, displayed schema revision, column, and option.
 * @returns the new schema revision and how many values and views changed.
 */
@Remote('removePropertyOption') async removePropertyOption(request: PropertyOptionRemoveRequest): Promise<PropertyOptionResult>

/**
 * Choose the options of one row for a select column.
 * @param request - row, column, chosen option ids, actor, and displayed stored value.
 * @returns the stored outcome.
 */
@Remote('setPropertyOptions') async setPropertyOptions(request: { readonly pageId: string readonly propertyId: string readonly optionIds: readonly string[] readonly actorId: string readonly expectedText: string | null }): Promise<PropertyValueResult>

/**
 * Set the prefix of the task keys issued from now on.
 * @param request - Space, 2 to 8 uppercase letters or digits, and the owner or admin acting.
 * @returns the Space's prefix.
 */
@Remote('setTaskKeyPrefix') async setTaskKeyPrefix( request: { readonly spaceId: string; readonly prefix: string; readonly actorId: string }, ): Promise<{ prefix: string }>

/**
 * Issue keys to tasks created before keys existed.
 * @param request - Space and the owner or admin acting.
 * @returns how many tasks received a key.
 */
@Remote('assignMissingTaskKeys') async assignMissingTaskKeys(request: { readonly spaceId: string; readonly actorId: string }): Promise<{ assigned: number }>

/**
 * Find a task by its key.
 * @param request - Space, key such as `CAN-142`, and the reader.
 * @returns the readable task id, or null.
 */
@Remote('findTaskByKey') findTaskByKey(request: { readonly spaceId: string; readonly key: string; readonly actorId: string }): { taskId: string | null }

/**
 * Read a task's activity: audit rows, attempts, and comments, newest first.
 * @param request - task, reader, page size, and the last id of the previous page.
 * @returns one page of the merged activity.
 */
@Remote('taskActivity') taskActivity( request: { readonly taskId: string; readonly actorId: string; readonly limit: number; readonly cursor: string | null }, ): TaskActivityPage

/**
 * Read the changed-line counts per output page and the check summary of a task's latest attempt.
 * @param request - task and reader.
 * @returns the outcome facts.
 */
@Remote('taskOutcomeFacts') taskOutcomeFacts(request: { readonly taskId: string; readonly actorId: string }): TaskOutcomeFacts

/**
 * Stop a task's open attempt and its Session without cancelling the task.
 * With `rework`, the task moves to rework and the note is carried to the next attempt.
 * @param request - task, actor, and the optional rework note.
 * @returns the task page after the change.
 */
@Remote('stopTaskAttempt') async stopTaskAttempt(request: StopAttemptRequest): Promise<SpacePageOnlyValue>

/**
 * Assign, queue, or cancel several tasks, with one result per task.
 * A task with an open attempt is not cancelled; stop its attempt first.
 * @param request - Space, actor, retry identity, operation, and task ids.
 * @returns per-task results; one refusal never stops the others.
 */
@Remote('bulkTasks') async bulkTasks(request: BulkTaskRequest): Promise<BulkTaskResult>

/**
 * Observe every locally owned mount and reconcile adopted files.
 * @param request - adopted pages to compare with disk.
 * @returns how many revisions were appended.
 */
@Remote('watchMount') async watchMount(request: { readonly spaceId: string }): Promise<{ changed: number }>

/**
 * Track unsaved editor state to prevent automatic replacement.
 * @param request - page the editor has changed and not saved.
 * @returns the current dirty state.
 */
@Remote('setDirty') setDirty(request: { readonly pageId: string readonly dirty: boolean }): { dirty: boolean }

/**
 * Provision a member from a SCIM request. The token must equal the space setting.
 * @param request - token and user fields.
 * @returns the principal id.
 */
@Remote('scimProvision') async scimProvision(request: { readonly spaceId: string readonly token: string readonly userName: string readonly active: boolean readonly externalId: string readonly displayName: string readonly password: string }): Promise<{ principalId: string }>

/**
 * Create an AI member with the selected parent relationship.
 * @param request - parent agent and the new agent's name.
 * @returns the new agent id.
 */
@Remote('spawnAgent') async spawnAgent(request: { readonly parentAgentId: string readonly name: string readonly duty: string }): Promise<{ agentId: string }>

/**
 * Deliver text between explicitly selected collaborators using the sender’s current authorized Session.
 * @param request - sender, target, and text.
 * @returns whether the session message was delivered.
 */
@Remote('sendAgentMessage') async sendAgentMessage(request: { readonly fromAgentId: string readonly toAgentId: string readonly text: string }): Promise<{ delivered: boolean }>

/**
 * Fetch and apply the configured directory membership.
 * @param request - space whose directory URL is pulled.
 * @returns how many rows were applied.
 */
@Remote('syncDirectory') async syncDirectory(request: { readonly spaceId: string }): Promise<{ count: number }>

/**
 * Reject an open preview without performing its proposed mutation.
 * @param request - preview and the actor who requested it.
 * @returns the rejected preview id.
 */
@Remote('rejectPreview') async rejectPreview(request: { readonly spaceId: string readonly previewId: string readonly actorId: string }): Promise<{ previewId: string }>

/**
 * Preview or confirm a page access change.
 * @param request - share fields.
 * @returns a preview id when confirmation is still required.
 */
@Remote('sharePage') async sharePage(request: { readonly pageId: string readonly granteePrincipalId: string readonly level: 'interact' | 'edit' | 'full' readonly expiresAt: string | null readonly pinRevisionId: string | null readonly actorId: string readonly previewId: string | null }): Promise<{ previewId: string | null }>

/**
 * Store uploaded bytes and create their content page.
 * @param request - file bytes to store as a page.
 * @returns the page id.
 */
@Remote('uploadPage') async uploadPage(request: { readonly spaceId: string readonly parentId: string | null readonly fileName: string readonly mediaType: string readonly data: string readonly actorId: string | null }): Promise<{ pageId: string }>

/**
 * Append a converted body to an existing page.
 * @param request - page and target media type.
 * @returns the new revision id.
 */
@Remote('convertPage') async convertPage(request: { readonly pageId: string readonly expectedHeadId: string readonly mediaType: string readonly actorId: string readonly previewId?: string | null }): Promise<{ revisionId: string | null; previewId: string | null }>

/**
 * Remove a page reference without deleting its target.
 * @param request - reference to remove.
 * @returns whether it was stored.
 */
@Remote('uncite') async uncite(request: { readonly referenceId: string; readonly actorId: string }): Promise<{ removed: boolean }>

/**
 * Preview or confirm a page copy into another space.
 * @param request - copy into another space.
 * @returns a preview id or the new page id.
 */
@Remote('crossSpaceCopy') async crossSpaceCopy(request: { readonly pageId: string readonly targetSpaceId: string readonly parentId: string | null readonly actorId: string readonly previewId: string | null }): Promise<{ previewId: string | null; pageId: string | null }>

/**
 * Preview or confirm deletion of a mounted source file.
 * @param request - mounted original to delete after confirmation.
 * @returns the preview id, or null after the file is removed.
 */
@Remote('deleteOriginal') async deleteOriginal(request: { readonly pageId: string readonly actorId: string readonly previewId: string | null }): Promise<{ previewId: string | null }>

/**
 * Bind explicit page capabilities using configured permission intersection.
 * @param request - agent work set.
 * @returns the work set id.
 */
@Remote('bindWorkSet') async bindWorkSet(request: { readonly actorId: string readonly executionRootPageId?: string | null readonly spaceId: string readonly agentId: string readonly readablePageIds: readonly string[] readonly writablePageIds: readonly string[] readonly searchRootIds: readonly string[] readonly includeChildren: boolean readonly followReferences: boolean readonly toolPreset: string readonly maxTokens: number | null readonly instruction: string | null }): Promise<{ workSetId: string }>

/**
 * Run several page operations and keep going after one of them fails.
 * @param request - operations.
 * @returns one result per operation.
 */
@Remote('batch') async batch(request: { readonly spaceId: string readonly actorId: string readonly ops: readonly { kind: 'trash' | 'uncite' | 'convert' pageId: string referenceId?: string mediaType?: string }[] }): Promise<{ status: 'succeeded' | 'partial' | 'failed' items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[] receiptIds: string[] }>

/**
 * Fetch an external page and commit it only if the displayed head is current.
 * @param request - external page and the head displayed before refresh.
 * @returns the committed revision, or null on conflict.
 */
@Remote('syncExternal') async syncExternal(request: { readonly pageId: string; readonly expectedHeadId: string }): Promise<{ revisionId: string | null }>

/**
 * Report whether an ended turn of this Session is still being recorded on its run.
 * @param sessionId - worker Session.
 * @returns true from the turn's end until its submission, failure, or continuation is stored.
 */
isSettling(sessionId: string): boolean
```

Types: [CredentialRecord](credentials.md) · [PageRevisionsPage](../../packages/api/space-controller/README.md#page-revision-results) · [ReferenceSourceGroup](../../packages/workspace/space/README.md#access-and-durable-writes) · [SpaceProjectExecutionState](../../packages/api/space-controller/README.md#teams-requests-and-results) · [SpaceReviewState](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TaskOutputHistoryPage](../../packages/workspace/space/README.md#access-and-durable-writes) · [UserMessage](session.md) · [VerificationHistory](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationTargetView](../../packages/workspace/space/README.md#access-and-durable-writes)

Source: [`packages/api/space-controller/src/index.ts`](../../packages/api/space-controller/src/index.ts)

<a id="ctxspacemembersearch--spacemembersearchcontroller"></a>

### `ctx.spaceMemberSearch` — `SpaceMemberSearchController`

Expose ordinary Space page search to a verified human member peer.

```ts cordis-catalog
/**
 * Find authorized ordinary pages in the Space bound to the caller.
 * @param request - query only.
 * @param signal - cancellation for a superseded request.
 * @returns current authorized page identities.
 */
@Remote search(request: SpaceMemberSearchRequest, signal: AbortSignal): SpaceMemberSearchResult

/**
 * Report the Space owner member this Connection acts as without a sign-in, so the Client can open member pages.
 * The answer uses the transport Peer only: a proof header is not read here, and a Peer restricted to the member routes
 * cannot call this route.
 * @param signal - cancellation for a superseded request.
 * @returns the bound owner member, or null on a Host or Peer without the automatic binding.
 */
@Remote localOwner(signal: AbortSignal): SpaceLocalOwnerResult
```

Source: [`packages/experimental/space-peer-auth/src/index.ts`](../../packages/experimental/space-peer-auth/src/index.ts)

<a id="ctxspaceregistry--spaceregistry"></a>

### `ctx.spaceRegistry` — `SpaceRegistry`

Durable pages, revisions, comments, agents, grants, and blobs for product spaces.

```ts cordis-catalog
/**
 * Create a space. One directory workspace mounts into at most one space.
 * @param title - display title.
 * @param mountWorkspaceId - existing directory workspace, or null.
 * @param createdBy - creating principal, or null for the host.
 * @param titleSource - whether the title follows the interface language.
 * @returns the stored space.
 */
async createSpace(title: string, mountWorkspaceId: string | null = null, createdBy: string | null = null, titleSource: SpaceRecord['titleSource'] = 'manual'): Promise<Stored<SpaceRecord>>

/**
 * List spaces.
 * @returns stored spaces.
 */
listSpaces(): Stored<SpaceRecord>[]

/**
 * Read one space.
 * @param spaceId - space id.
 * @returns the space, or undefined.
 */
getSpace(spaceId: string): Stored<SpaceRecord> | undefined

/**
 * Rename a space.
 * @param spaceId - space id.
 * @param title - next title.
 * @param preconditions - optional current-authority and displayed-revision checks.
 * @returns the stored space.
 */
async renameSpace(spaceId: string, title: string, preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>>

/**
 * Retain a space's default home identity independently of the page's title or parent.
 * @param spaceId - containing logical space.
 * @param pageId - active readable home page in that space.
 * @param actorId - current space owner or administrator.
 * @param preconditions - optional logical revision and current delegation checks.
 * @returns the stored logical space with its advanced revision.
 */
async setSpaceHome(spaceId: string, pageId: string, actorId: string, preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>>

/**
 * Point a space at a directory workspace, or clear the mount.
 * @param spaceId - space id.
 * @param mountWorkspaceId - directory workspace, or null.
 * @returns the stored space.
 */
async setMount(spaceId: string, mountWorkspaceId: string | null): Promise<Stored<SpaceRecord>>

/**
 * Create a page and its first revision.
 * A mount-file page records the project-relative path and does not copy bytes.
 * Initial task agreements and database definitions become visible with the page; request ids make retries idempotent.
 * Creation checks destination permissions before preparation and publication; omitted actors retain trusted-host authority.
 * @param input - page identity and first body.
 * @param authorize - optional live delegation check before preparation and publication.
 * @returns the page and its head revision.
 */
async createPage( input: CreatePageInput, authorize?: () => void, ): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * List pages in one space.
 * @param spaceId - space id.
 * @returns pages.
 */
listPages(spaceId: string): Stored<PageRecord>[]

/**
 * Read one page.
 * @param pageId - page id.
 * @returns the page, or undefined.
 */
getPage(pageId: string): Stored<PageRecord> | undefined

/**
 * Change page fields that are not the body.
 * @param pageId - page id.
 * @param input - fields to replace.
 * @param expectedHeadId - confirmed head, when the update follows a preview.
 * @param expectedTitle - title displayed when editing; checked independently from the body head.
 * @param preconditions - optional complete-state revision and live authorization checks inside the write queue.
 * @returns the stored page.
 */
async updatePage(pageId: string, input: UpdatePageInput, expectedHeadId?: string, expectedTitle?: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>>

/**
 * Hide a page in the trash without deleting its bytes or history.
 * @param pageId - page id.
 * @param preconditions - optional complete-state revision and live authorization checks.
 * @returns the stored page.
 */
async trashPage(pageId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>>

/**
 * Return a trashed page to the tree.
 * @param pageId - page id.
 * @param preconditions - optional complete-state revision and live authorization checks.
 * @returns the stored page.
 */
async untrashPage(pageId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>>

/**
 * Copy a page under a new id. A mounted file becomes a prose snapshot so the path stays unique.
 * @param pageId - page to copy.
 * @returns the new page and its first revision.
 */
async duplicatePage(pageId: string): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Archive or reopen a space. Pages stay stored.
 * @param spaceId - space id.
 * @param archived - whether the space leaves the ordinary list.
 * @param preconditions - optional current-authority and displayed-revision checks.
 * @returns the stored space.
 */
async setArchived(spaceId: string, archived: boolean, preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>>

/** Hide a Space from both ordinary and archived listings, or undo its soft deletion.
 * @param spaceId - Local owner's Space.
 * @param deleted - Whether to hide the Space and retain its content for recovery.
 * @returns Current stored Space.
 */
async setDeleted(spaceId: string, deleted: boolean): Promise<Stored<SpaceRecord>>

/**
 * Look up the page id previously created with `(spaceId, actorId, requestId)`.
 * @param spaceId - Space identifier.
 * @param actorId - Creation actor principal id.
 * @param requestId - Idempotency key supplied to `createPage`.
 * @returns existing page id, or `undefined` when no matching creation request is recorded.
 */
findPageIdByCreationRequest(spaceId: string, actorId: string, requestId: string): string | undefined

/**
 * Restore a page's exact prior lifecycle and/or metadata fields in place without advancing `updatedAt`
 * or appending receipts. Intended for error compensation when a multi-store action aborts.
 * @param pageId - Page identifier.
 * @param snapshot - Prior fields captured before the mutation.
 * @returns after persisting the restored page record (no-op if the page is missing or purged).
 */
async restorePageSnapshot( pageId: string, snapshot: Partial<Pick<PageRecord, 'lifecycle' | 'parentId' | 'previousParentId' | 'trashedAt' | 'updatedAt' | 'title' | 'icon'>>, ): Promise<void>

/**
 * Trash multiple pages atomically in a single transaction along with their receipt and audit entries.
 * @param pageIds - Page identifiers to trash.
 * @param preconditions - Optional complete-state revision and live authorization checks.
 * @returns Stored page records in input order.
 */
async trashPages(pageIds: readonly string[], preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>[]>

/**
 * Append a revision when the caller still sees the current head.
 * @param pageId - page to revise.
 * @param expectedHeadId - head the caller read.
 * @param body - next text or digest.
 * @param options - revision metadata and optional serialized filesystem writer.
 * @returns the new revision.
 */
async appendRevision( pageId: string, expectedHeadId: string, body: { text?: string | null; digest?: string | null }, options: RevisionOptions = {}, ): Promise<Stored<RevisionRecord>>

/**
 * Store one directory run's page text. The write waits for run, task, and tree changes already queued and holds
 * those queues until it is stored. The run, its page access, and `authorize` are checked in the same storage
 * transaction that advances the page head and records the run output, so a refused write stores nothing. The text
 * may add a link only to a page the run can read; links the replaced head already names may stay.
 * @param input - run, writable page, displayed head, and replacement text.
 * @param authorize - the caller's synchronous restrictions, repeated inside that transaction.
 * @returns the new head.
 * @throws SpaceStateError when the run or its access closed or the text adds an outside link, or
 * SpaceRevisionConflictError when the head moved.
 */
async commitDirectoryRunText(input: { runId: string; pageId: string; expectedHeadId: string; text: string }, authorize: () => void): Promise<Stored<RevisionRecord>>

/**
 * Copy an older revision forward as a new head.
 * The caller may supply a mount writer, executed after checking the head under the page write queue.
 * @param pageId - page id.
 * @param revisionId - revision to copy.
 * @param options - optional mount writer and active mount id; omitted restores ledger content only.
 * @returns the new head.
 */
async restoreRevision(pageId: string, revisionId: string, options: Pick<RevisionOptions, 'writeMountedFile' | 'mountId' | 'preconditions' | 'authorPrincipalId'> & { expectedHeadId?: string } = {}): Promise<Stored<RevisionRecord>>

/**
 * Keep the page and drop its body. A mount path is kept and the file is not deleted.
 * @param pageId - page id.
 * @param expectedHeadId - confirmed head; omitted permits purging the current head.
 * @returns the stored page.
 */
async purgePage(pageId: string, expectedHeadId?: string): Promise<Stored<PageRecord>>

/**
 * Capture a complete snapshot of a page and its owned rows before `deletePage` so a later failure can restore it intact.
 * @param pageId - Page identifier.
 * @returns Snapshot of the page and owned rows, or `undefined` when the page does not exist.
 */
snapshotDeletedPage(pageId: string): DeletedPageSnapshot | undefined

/**
 * Restore a page and all owned rows captured by {@link snapshotDeletedPage} in one transaction.
 * @param snapshot - Snapshot returned by {@link snapshotDeletedPage}.
 */
async restoreDeletedPage(snapshot: DeletedPageSnapshot): Promise<void>

/**
 * Delete a page, its revisions, comments, and links in one transaction. Disk bytes are not deleted.
 * @param pageId - page id.
 * @returns whether a page was stored.
 */
async deletePage(pageId: string): Promise<boolean>

/**
 * Revisions of one page, oldest first.
 * @param pageId - page id.
 * @returns revisions.
 */
listRevisions(pageId: string): Stored<RevisionRecord>[]

/**
 * Read historical revision metadata without copying document bodies into a workspace refresh.
 * @param pageId - page whose history is requested.
 * @param actorId - viewer whose current grants filter every historical revision.
 * @param limit - positive page size supplied by the owning controller configuration.
 * @param beforeSequence - exclusive sequence cursor; null begins with the latest revision.
 * @returns authorized metadata, newest first, and the next exclusive sequence cursor.
 */
pageRevisions(pageId: string, actorId: string, limit: number, beforeSequence: number | null): PageRevisionsPage

/**
 * Move a task. Completing children does not complete the parent.
 * The assignee cannot move their own task from review to done.
 * @param pageId - task page.
 * @param status - next status.
 * @param actorId - who asked. Compared with the assignee for acceptance.
 * @param preconditions - optional current-state comparison and authority checked at the page commit point.
 * @returns the stored page.
 */
async transitionTask(pageId: string, status: TaskStatus, actorId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>>

/**
 * List manual actions for a human assignment under current membership and page access.
 * Assignment delegates status updates only; explicit restrictions and revoked membership still apply.
 * @param pageId - visible human-owned task without a native execution history.
 * @param requested - assigned person or independent reviewer.
 * @returns actions permitted by the current task stage and permissions.
 */
humanTaskActions(pageId: string, requested: string): readonly ('start' | 'submit' | 'accept')[]

/**
 * Advance a human assignment without creating a model Session or native run.
 * Submission and independent acceptance retain their exact notes and actors in task metadata.
 * @param input - task, current actor, requested action, and required submission or acceptance note.
 * @param authorize - optional current tool permission checked after serialization.
 * @returns the durably updated task page.
 */
async advanceHumanTask(input: { pageId: string; actorId: string; action: 'start' | 'submit' | 'accept'; note?: string }, authorize?: () => void): Promise<Stored<PageRecord>>

/**
 * Classify project paths against adopted pages.
 * @param spaceId - space whose mount-file pages form the intersection.
 * @param relativePaths - paths the filesystem owner listed.
 * @returns each path with its page id when adopted.
 */
classifyProjectPaths(spaceId: string, relativePaths: readonly string[]): PathMembership[]

/**
 * Store text or attachments on an authorized page revision, optionally within a discussion.
 * Explicit directory mentions take precedence over legacy `@name` matching.
 * A removed AI member cannot be selected or trigger a reply through text matching.
 * @param input - comment, fixed attachment revisions, and optional parent/selection.
 * @param accessId - principal whose page access is checked, for a trusted Host caller whose author has no page
 * access of its own; `input.authorId` stays the stored author.
 * @returns the stored comment and whether an AI reply was requested.
 */
async addComment( input: AddCommentInput, accessId: string = input.authorId, ): Promise<{ comment: Stored<CommentRecord>; mentioned: boolean }>

/**
 * Require an active, nonremoved AI member and the author's current right to address it.
 * Legacy Agent records without a membership row remain eligible.
 * @param spaceId - space containing the discussion.
 * @param agentId - selected reply author.
 * @param authorId - person who requested the reply.
 * @throws SpaceStateError when the member cannot reply or the author cannot address it.
 */
assertCommentReplyAgent(spaceId: string, agentId: string, authorId: string): void

/**
 * Store a nonblank model reply and mark its parent answered in one transaction.
 * Recheck the discussion, the author, and the AI member while staging the write.
 * @param parentId - comment that was mentioned.
 * @param body - assistant text from the session.
 * @param sessionId - session that produced it.
 * @returns the reply comment.
 */
async addReply(parentId: string, body: string, sessionId: string): Promise<Stored<CommentRecord>>

/**
 * Record that a mention is waiting, answered, or failed.
 * @param commentId - mention comment.
 * @param replyState - next state.
 * @param replyError - failure text, or null.
 * @param sessionId - session bound to the attempt, when one exists.
 * @returns the stored comment.
 */
async markReply( commentId: string, replyState: 'pending' | 'failed', replyError: string | null, sessionId: string | null = null, ): Promise<Stored<CommentRecord>>

/**
 * List comments on one page.
 * @param pageId - page id.
 * @returns comments in insertion order.
 */
listComments(pageId: string): Stored<CommentRecord>[]

/**
 * Create or update an agent and its page. Name and avatar changes do not rewrite past session turns.
 * @param input - agent settings.
 * @param authorize - optional current authority checked inside the settings queue and before publishing writes.
 * @returns the stored agent.
 */
async upsertAgent(input: UpsertAgentInput, authorize?: () => void): Promise<Stored<AgentRecord>>

/**
 * Save an existing human member's responsibility without creating another identity.
 * @param spaceId - space containing the member.
 * @param principalId - existing active human.
 * @param responsibility - short responsibility, or undefined to retain it.
 * @param actorId - member editing themselves, or a space administrator.
 * @param settings - optional description and other profile fields; a supplied baseline guards changes to the description.
 * @returns the saved membership.
 */
async setMemberResponsibility(spaceId: string, principalId: string, responsibility: string | undefined, actorId: string, settings: { roleDescription?: string expectedRoleDescription?: string collaboratorIds?: readonly string[] displayName?: string avatar?: AgentRecord['avatar'] } = {}): Promise<MemberRecord>

/**
 * Read durable operations with current page permissions applied before pagination.
 * @param request - viewer, optional member filter, page size, and last returned activity id.
 * @returns newest activity with readable page and project-file targets.
 */
teamActivity(request: { spaceId: string actorId: string memberId?: string limit: number cursor: string | null /** Person or agent whose read access decides what rows may quote; defaults to `actorId`. */ readerId?: string }): TeamActivityPage

/**
 * Register a rule that withholds what activity rows quote from an entity. Every `teamActivity` read applies all
 * registered rules; one true answer, or a rule that throws, withholds the label and the excerpt. A producer
 * registers inside `ctx.effect()` so the disposer runs with its plugin.
 * @param rule - owned by the package that owns the quoted entity kind; runs synchronously for every row.
 * @returns disposer that removes the rule.
 */
registerActivityQuoteRule(rule: ActivityQuoteRule): () => void

/**
 * Add the handler of an inverse operation that an activity row can store.
 * @param operation - stable inverse operation name.
 * @param handler - runs the inverse under the undoing member's permissions.
 * @returns a disposer that removes the handler. A producer registers inside `ctx.effect()`.
 */
registerUndoOperation(operation: string, handler: UndoHandler): () => void

/**
 * Reverse one recorded operation by running its stored inverse as an ordinary operation. A target that changed
 * after the operation refuses with `activity/changed-since`; nothing is written then. The row is marked `undone`
 * and one new row records the undo, so the activity log keeps both. Repeating a request id returns the first result.
 * @param input - Space, undoing member, activity row, request identity, issuing surface, and producing origin.
 * @returns the reversed row, the row that records the undo, and the inverse operation that ran.
 * @throws SpaceStateError `activity/not-undoable` for a row without an inverse or already undone, and
 *   `activity/changed-since` when the target changed.
 */
undoActivity(input: { readonly spaceId: string readonly actorId: string readonly activityId: string readonly requestId: string readonly source: 'ui' | 'agent' readonly origin?: AuditRecord['origin'] }): Promise<{ readonly activityId: string; readonly undoActivityId: string; readonly operation: string }>

/**
 * Deliver an in-product message to a human who can read its linked page.
 * @param spaceId - shared space.
 * @param senderId - AI collaborator.
 * @param recipientId - existing active human member.
 * @param pageId - task or member page providing the discussion location.
 * @param text - model-authored message text.
 */
async notifyTeamMember(spaceId: string, senderId: string, recipientId: string, pageId: string, text: string): Promise<void>

/**
 * Record an operation after its owning implementation establishes the resulting state.
 * @param spaceId - current space.
 * @param actorId - principal performing the operation.
 * @param action - stable operation name.
 * @param pageId - affected page, or null for member configuration.
 * @param detail - concrete operation details.
 * @param origin - resident ledger entry and Session event that caused an Agent action;
 *   readers see it only through a registered {@link ActivityOriginAccess}.
 */
async recordTeamActivity( spaceId: string, actorId: string, action: string, pageId: string | null, detail: string, origin?: ActivityOrigin, ): Promise<void>

/**
 * Record one operation with its outcome, authority, source, producing origin, and undo command.
 * Callers write exactly one row per operation, after the owning implementation established the resulting state.
 * @param entry - the operation. `origin` is a resident ledger entry, or the Session tool call that made an Agent change.
 * @returns the id of the stored row.
 */
async recordActivity(entry: ActivityEntry): Promise<string>

/**
 * Reserve one committed Send and reject reuse of its id with different message contents.
 * @param input - explicit member mention and unmodified user message.
 * @returns the durable existing or newly reserved send receipt.
 */
async reserveTeamDispatch(input: TeamMessageRequest): Promise<TeamDispatchRecord & { id: string }>

/**
 * Publish the idempotent task page for a previously committed Send.
 * @param dispatchId - reserved send receipt.
 * @returns task page identity, also persisted on the receipt.
 */
async prepareTeamTask(dispatchId: string): Promise<string>

/**
 * Read the sender's dispatch status and currently readable tasks in one Space.
 * @param spaceId - Space containing the messages.
 * @param actorId - authenticated sender.
 * @returns operation and execution identities, ordered by the latest receipt update.
 */
listTeamDispatches(spaceId: string, actorId: string): Array<Pick<TeamDispatchRecord, 'requestId' | 'targetPrincipalId' | 'taskPageId' | 'runId' | 'state' | 'updatedAt'> & { id: string }>

/**
 * Read one durable Send receipt; callers must separately check its author and page access.
 * @param id - receipt identity.
 * @returns stored Send receipt.
 */
getTeamDispatch(id: string): TeamDispatchRecord & { id: string }

/**
 * Record a dispatch stage before or after native execution; a reserved run is never replayed.
 * @param id - send receipt identity.
 * @param patch - committed task/run identities and admission outcome.
 * @returns updated receipt.
 */
async updateTeamDispatch(id: string, patch: Partial<Pick<TeamDispatchRecord, 'taskPageId' | 'runId' | 'state' | 'error' | 'attachmentPageIds'>>): Promise<TeamDispatchRecord & { id: string }>

/**
 * Require an explicit collaboration choice and the sending person's current access to both members.
 * @param fromAgentId - calling AI member, resolved from its session work set.
 * @param targetPrincipalId - active human or AI collaborator.
 * @param authorizedBy - human authorizing the sending session.
 */
assertCollaborator(fromAgentId: string, targetPrincipalId: string, authorizedBy: string): void

/**
 * Read one agent.
 * @param agentId - agent id.
 * @returns the agent, or undefined.
 */
getAgent(agentId: string): Stored<AgentRecord> | undefined

/**
 * Agents in one space.
 * @param spaceId - space id.
 * @returns agents.
 */
listAgents(spaceId: string): Stored<AgentRecord>[]

/**
 * Bind the owner conversation used to display the AI member in chat.
 * @param agentId - agent id.
 * @param sessionId - session id.
 * @returns the stored agent.
 */
async attachAgentSession(agentId: string, sessionId: string): Promise<Stored<AgentRecord>>

/**
 * Delete an agent and its page. Sessions already started are not deleted.
 * @param agentId - agent id.
 * @returns whether the agent was stored.
 */
async deleteAgent(agentId: string): Promise<boolean>

/**
 * Session identities visible to one person across spaces.
 * Conversation history requires its recorded author, including sessions continued by tasks.
 * @param actorId - person viewing the conversation.
 * @returns current and sequence-assigned agent identities for each accessible session; unreadable historical agents are null.
 */
sessionBindings(actorId: string): SessionBinding[]

/**
 * Read visible locations and the identities owned by this ledger without disclosing hidden metadata.
 * @param actorId - person viewing the sidebar.
 * @returns bindings and an exclusion set for ordinary conversation grouping.
 */
sessionCatalog(actorId: string): { bindings: SessionBinding[]; managedSessionIds: string[] }

/** Read the first execution binding without interpreting Session history.
 * @param actorId - Person authorized to inspect the task and its execution.
 * @returns The earliest recorded execution prefix for each visible Session.
 */
sessionExecutionOrigins(actorId: string): { sessionId: string; seqFrom: number }[]

/**
 * Whether an explicit page grant permits this agent to read a revision.
 * @param agentId - agent id.
 * @param pageId - page id.
 * @returns whether the agent has a readable revision.
 */
agentMayReadPage(agentId: string, pageId: string): boolean

/**
 * Grant an agent view or edit on one page.
 * @param pageId - page id.
 * @param agentId - agent id.
 * @param level - view or edit.
 * @returns the stored grant.
 */
async grant(pageId: string, agentId: string, level: GrantRecord['level']): Promise<GrantRecord>

/**
 * Remove one agent grant.
 * @param pageId - page id.
 * @param agentId - agent id.
 * @returns whether a grant was stored.
 */
async revoke(pageId: string, agentId: string): Promise<boolean>

/**
 * Grants on one page.
 * @param pageId - page id.
 * @returns grants.
 */
grantsFor(pageId: string): (GrantRecord & { readonly id: string })[]

/**
 * Record a space role. The desktop owner remains the remote caller; this roster is the space's own membership.
 * @param spaceId - space id.
 * @param principalId - member id.
 * @param role - owner, member, or viewer.
 * @returns the stored membership.
 */
async setMember(spaceId: string, principalId: string, role: MemberRecord['role']): Promise<MemberRecord>

/**
 * Provision the single local owner member of a Space that has no human owner, once.
 * The check and the writes run in one per-Space queue, so concurrent callers create at most one owner. The
 * principal id derives from the Space id, so a retry after a partial failure completes the same member instead
 * of adding a second one. Writes a `local-owner-bootstrap` team activity row as the last step.
 * @param spaceId - space id; a missing or archived space provisions nothing.
 * @param displayName - name of the new `local-user` principal.
 * @returns the new owner membership, or undefined when the space is absent, archived, or already has a human owner.
 */
async provisionLocalOwner(spaceId: string, displayName: string): Promise<MemberRecord | undefined>

/**
 * Provision a verified account as an active owner of a Space.
 * @param spaceId - active space id.
 * @param identity - verified account identity.
 * @returns the active owner membership, or undefined when the space is absent or inactive.
 */
async provisionAccountOwner(spaceId: string, identity: AccountSpaceOwnerIdentity): Promise<MemberRecord | undefined>

/**
 * Claim all pending email invitations matching `identity.email` across active Spaces so a newly signed-in
 * or registered account immediately becomes an active member with its assigned role.
 * @param identity - verified account identity.
 * @returns claimed memberships with their Space id, canonical principal id, and role.
 */
async claimPendingInvitations( identity: AccountSpaceOwnerIdentity, ): Promise<readonly { readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }[]>

/**
 * Ensure a verified account owns at least one active Space. Claims any pending email invitations first,
 * migrates an unclaimed local-only Space when no account owns it yet, or creates a dedicated clean personal Space.
 * @param identity - verified account identity.
 * @returns the resolved or created Space and its canonical account principal id.
 */
async ensureAccountOwnerSpace( identity: AccountSpaceOwnerIdentity, ): Promise<{ readonly space: Stored<SpaceRecord>; readonly principalId: string }>

/**
 * Synchronize a remote Space and its verified account members from a Coordination Hub snapshot.
 * Creates the Space with its canonical Hub id when absent locally, updates title/members/principals,
 * and absorbs any synthetic `local-owner-*` placeholders.
 * @param hubSpace - canonical Space and member snapshot from the Coordination Hub.
 * @returns the local Space record after synchronization.
 */
async syncHubSpace(hubSpace: { readonly id: string readonly title: string readonly ownerUserId: string readonly members: readonly (AccountSpaceOwnerIdentity & { readonly role: MemberRecord['role'] })[] }): Promise<Stored<SpaceRecord>>

/**
 * Idempotent self-healing for existing local databases: absorbs leftover `local-owner-*` rows onto
 * active `'account'` owners (migrating Space `createdBy`, `members`, `pages.createdBy`, and `task_meta.ownerPrincipalId`)
 * and purges leftover pending invitation rows whose email matches an active `'account'` member's email or GitHub handle.
 */
async healSpaceIdentities(): Promise<void>

/**
 * Read the active pending invitation metadata for a principal in a Space, if any.
 * @param spaceId - Space id.
 * @param principalId - candidate member principal id.
 * @returns pending invitation summary, or undefined when the principal is not a pending invite.
 */
getPendingInvitation(spaceId: string, principalId: string): { readonly principalId: string readonly email?: string readonly inviteToken?: string readonly role: MemberRecord['role'] } | undefined

/**
 * Read the email recorded on a Space invitation credential, whether pending or accepted.
 * @param spaceId - Space id.
 * @param principalId - member principal id.
 * @returns normalized email address, or undefined when absent.
 */
getInvitationEmail(spaceId: string, principalId: string): string | undefined

/**
 * Toggle an invitation credential between pending and accepted in the unified Space ledger.
 * @param spaceId - Space id.
 * @param principalId - invited member principal id.
 * @param accepted - true to mark accepted, false to revert to pending.
 * @returns true when the credential existed and transitioned, false otherwise.
 */
async setInvitationAccepted(spaceId: string, principalId: string, accepted: boolean): Promise<boolean>

/**
 * Ensure at least one clean active Space exists on first boot and has a local owner.
 * In `local-owner` scope, selects or creates a Space not owned by a registered account so account Spaces stay isolated.
 * Creates no sample content or demo entities.
 * @param displayName - display name for the local owner principal.
 * @param title - title of the newly created Space when none exists.
 * @returns the existing or newly created Space and its active human owner principal id.
 */
async ensureCleanPersonalSpace( displayName: string, title: string = 'Personal', ): Promise<{ readonly space: Stored<SpaceRecord>; readonly principalId: string }>

/**
 * Set the host account visibility scope for host-level Space listings and Space creation.
 * @param scope - unrestricted anonymous local mode, signed-in account scope, or signed-out isolation.
 */
setAccountScope(scope: SpaceAccountScope): void

/**
 * Read the current host account visibility scope.
 * @returns active scope controlling host-level Space listings.
 */
getAccountScope(): SpaceAccountScope

/**
 * One principal.
 * @param principalId - principal id.
 * @returns the stored principal, or undefined.
 */
getPrincipal(principalId: string): (PrincipalRecord & { id: string }) | undefined

/**
 * Members of one space.
 * @param spaceId - space id.
 * @returns members.
 */
listMembers(spaceId: string): MemberRecord[]

/**
 * Whether a person was removed from one space and has not joined it again.
 * @param spaceId - space id.
 * @param principalId - person or agent.
 * @returns true only for a retained removed membership.
 */
hasLeftSpace(spaceId: string, principalId: string): boolean

/**
 * Whether a principal is the member this Host creates for the person at its computer. Each Space has its own, so one
 * of another Space is not somebody else.
 * @param principalId - person or agent.
 * @returns true for a provisioned local owner.
 */
isLocalOwnerPrincipal(principalId: string): boolean

/**
 * Store an avatar or other small blob.
 * @param mediaType - media type.
 * @param data - base64 payload.
 * @returns the blob id.
 */
async putBlob(mediaType: string, data: string): Promise<string>

/**
 * Read one blob.
 * @param blobId - blob id.
 * @returns the blob, or undefined.
 */
getBlob(blobId: string): (BlobRecord & { readonly id: string }) | undefined

/**
 * Pages in this space whose body links to the page.
 * @param pageId - target page.
 * @returns source page ids.
 */
backlinks(pageId: string): string[]

/**
 * Read unique canonical relations after exact version and source-owner visibility checks.
 * @param spaceId - owning source or destination space.
 * @param actorId - current principal; reference existence never grants access.
 * @param query - current owner selections by default; explicit history includes inactive claims.
 * @returns detached relation views, each retaining all authorized independent assertions.
 */
listReferences(spaceId: string, actorId: string, query: ReferenceQuery = {}): ReferenceView[]

/**
 * Read incoming relations grouped by source page rather than by assertion or revision.
 * @param pageId - authorized target page.
 * @param actorId - actual current viewer.
 * @param query - current links by default; history is explicit and remains permission filtered.
 * @returns one visible source/target group, with exact roles, versions and authorized-only counts.
 */
referenceSources(pageId: string, actorId: string, query: Pick<ReferenceQuery, 'history'> = {}): ReferenceSourceGroup[]

/**
 * Pages whose title or head text contains the query.
 * Title matches come first. A member id hides pages that member cannot read.
 * @param spaceId - space id.
 * @param query - case-insensitive substring. Blank returns nothing.
 * @param actorId - member id, or null for the host.
 * @param filter - optional page kind, parent, and tag constraints.
 * @returns matching pages.
 */
search(spaceId: string, query: string, actorId: string | null = null, filter: { createdBy?: string | null parentId?: string | null since?: string | null } = {}): { pageId: string; title: string; inTitle: boolean }[]

/**
 * Record where a member is looking.
 * @param spaceId - space id.
 * @param principalId - member id.
 * @param pageId - open page.
 * @param unit - selection unit.
 * @param anchor - selection text.
 * @returns after the cursor is stored.
 */
async setCursor(spaceId: string, principalId: string, pageId: string, unit: string, anchor: string): Promise<void>

/**
 * Record an explicit human page navigation without changing page metadata or revisions.
 * @param spaceId - containing space.
 * @param pageId - visited page.
 * @param principalId - viewer whose current permission allows the visit.
 */
async recordVisit(spaceId: string, pageId: string, principalId: string): Promise<void>

/**
 * Cursors in one space.
 * @param spaceId - space id.
 * @returns stored cursors.
 */
listCursors(spaceId: string): Stored<CursorRecord>[]

/**
 * Run an agent when a database property changes.
 * @param spaceId - space id.
 * @param databasePageId - page owning the database or page-local property definition.
 * @param propertyId - watched property.
 * @param agentId - agent to mention.
 * @param authorizedBy - principal whose current permissions authorize each execution.
 * @returns the trigger id.
 */
async addTrigger(spaceId: string, databasePageId: string, propertyId: string, agentId: string, authorizedBy: string = 'owner'): Promise<string>

/**
 * Check reports for one run.
 * @param runId - run id.
 * @returns reports, oldest first.
 */
listChecks(runId: string): Stored<CheckReportRecord>[]

/**
 * Receipts written for one space, oldest first.
 * @param spaceId - space id.
 * @returns stored receipts.
 */
listReceipts(spaceId: string): Stored<ReceiptRecord>[]

/**
 * Add a person who can sign in. The first owner can be created by the host.
 * Space owners can grant any role. Admins can issue email invitations for members and guests.
 * @param spaceId - space id.
 * @param actorId - inviting principal, or null for the host.
 * @param name - display name for email accounts or login name for legacy accounts.
 * @param role - assigned Space role.
 * @param password - initial password. Email invitations require a replacement before sign-in.
 * @param email - optional address used to sign in without sending mail.
 * @returns the stored login information without its password.
 */
async inviteMember( spaceId: string, actorId: string | null, name: string, role: CredentialRecord['role'], password: string = '', email?: string, ): Promise<Pick<CredentialRecord, 'spaceId' | 'principalId' | 'name' | 'role' | 'email' | 'inviteToken'> & { id: string }>

/**
 * Look up an active pending invitation by its shareable invite token or link.
 * @param tokenOrLink - invite token, code, `#/join/<token>` URL, or `orsus://join/<token>` URI.
 * @returns invitation summary, or undefined when not found, expired, or already accepted.
 */
lookupInvitationByToken(tokenOrLink: string): { readonly spaceId: string readonly spaceTitle: string readonly email?: string readonly role: CredentialRecord['role'] readonly inviteToken: string } | undefined

/**
 * Accept an active invitation by link or token for a verified account identity.
 * @param tokenOrLink - invite token, code, `#/join/<token>` URL, or `orsus://join/<token>` URI.
 * @param identity - verified account identity joining the Space.
 * @returns the joined Space id, canonical principal id, and assigned role.
 */
async acceptInvitationByToken( tokenOrLink: string, identity: AccountSpaceOwnerIdentity, ): Promise<{ readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }>

/**
 * Verify an active email invitation without issuing any Space authority.
 * @param spaceId - Space holding the invitation.
 * @param email - invited address.
 * @param password - temporary password.
 */
verifyInvitation(spaceId: string, email: string, password: string): void

/**
 * Whether an active member who was invited by email has replaced the temporary password.
 * @param spaceId - Space the member belongs to.
 * @param principalId - invited member.
 * @returns false while the temporary password is still valid, and for members without an email invitation.
 */
hasAcceptedInvitation(spaceId: string, principalId: string): boolean

/**
 * Sign in with an existing password or replace a verified temporary password before signing in.
 * @param spaceId - space id.
 * @param name - credential name or invited email address.
 * @param password - current password.
 * @param replacement - optional permanent password for an email invitation.
 * @returns a token that later calls can pass as the actor.
 */
async login(spaceId: string, name: string, password: string, replacement?: string): Promise<{ token: string principalId: string role: CredentialRecord['role'] name: string }>

/**
 * Resolve a login token while its membership remains active.
 * @param token - token returned by {@link login}.
 * @returns the member, or undefined.
 */
whoami(token: string): { spaceId: string; principalId: string; role: CredentialRecord['role']; name: string } | undefined

/**
 * Refuse viewers. A null actor is the host owner.
 * @param spaceId - space id.
 * @param actorId - principal id, or null.
 */
requireEditor(spaceId: string, actorId: string | null): void

/**
 * Confirm an existing record's content and start its first or next task attempt.
 * The first request writes only a preview; confirmation retains the page identity, parent, body, and properties.
 * Failed preparation removes its unstarted run and restores the record; retry requires a fresh preview.
 * Recovery failures retain a partial receipt and report both failures.
 * @param input - record, authorizer, loaded head, confirmed preset, and optional prior preview.
 * @param options - trusted Host options; a Remote request never supplies them.
 * @returns a preview or the held run together with its immutable execution inputs.
 */
async prepareRecordRun(input: { pageId: string actorId: string expectedHeadId: string previewId: string | null executionRootPageId?: string | null toolPreset: string command?: { mountId: string; command: string } | null instruction: string inputPageIds: readonly string[] sessionId: string | null pinRanges?: readonly { pageId: string; start: number; end: number; unit: string; blockId?: string; expectedRevisionId?: string }[] }, options: RunAdmissionOptions = {}): Promise<RecordRunPreparation>

/**
 * Read the immutable member and record inputs confirmed for a run.
 * @param runId - persisted run identity.
 * @returns the confirmed snapshot, or null for an ordinary task run.
 */
getRecordRunExecution(runId: string): RecordExecutionSnapshot | null

/**
 * Read explicit task output destinations without granting access to them.
 * Revision-pinned or anchored output references remain evidence only.
 * @param taskPageId - task whose primary output and whole-page head references declare destinations.
 * @param actorId - current reader of the task and every destination.
 * @returns distinct active destination page identities in this space.
 */
taskOutputPageIds(taskPageId: string, actorId: string): string[]

/**
 * Start a task attempt and bind its first work set.
 * @param input - task, owner, and the pages this attempt may read.
 * @param authorize - current delegated permission checked after waiting for the run queue.
 * @param options - trusted Host options; a Remote request never supplies them.
 * @returns the run and work set.
 */
async startRun(input: { executionResource?: RunExecutionResource | null maxTokens?: number | null taskPageId: string ownerPrincipalId: string actorId?: string writablePageIds?: readonly string[] spaceReadable?: boolean spaceWritable?: boolean sessionId?: string | null readablePageIds: readonly string[] /** Explicit source revisions, including bound project pages and multiple versions; omitted inputs resolve through current ACLs. */ inputRevisionIds?: readonly { pageId: string; revisionId: string }[] /** Only explicit accepted upstream contributions follow later approved output versions. */ inputBindings?: readonly TaskEvidenceInputBinding[] /** Trusted project orchestration's exact context baseline; never converts anchored or resource-bound evidence. */ projectContextPageId?: string /** Trusted bounded case admission; ordinary model JSON cannot supply it. */ verificationAttemptId?: VerificationAttemptId toolPreset: string instruction?: string | null pinRanges?: readonly { pageId: string; start: number; end: number; unit: string; blockId?: string; expectedRevisionId?: string }[] /** Leave the run at `starting` until the caller attaches a session and calls {@link activateRun}. */ hold?: boolean }, authorize?: () => void, options: RunAdmissionOptions = {}): Promise<{ run: Stored<RunRecord>; workSet: WorkSetRecord & { id: string } }>

/**
 * Move a held run from starting to running and the task with it.
 * @param runId - run id.
 * @param seqFrom - first session-log sequence for this run, or null.
 * @returns the stored run.
 */
async activateRun(runId: string, seqFrom: number | null = null): Promise<Stored<RunRecord>>

/**
 * Return a failed or submitted task for another attempt, retaining its previous outputs.
 * A submitted attempt closes without acceptance and cannot be resumed or accepted afterward.
 * @param pageId - task whose current attempt needs rework.
 * @param actorId - person authorized to edit the task.
 * @param authorize - optional current delegation checked after serialization.
 * @param note - member explanation carried to the next attempt; omitted clears any earlier note.
 * @returns the task in rework.
 */
async reworkTask(pageId: string, actorId: string, authorize?: () => void, note?: string): Promise<Stored<PageRecord>>

/**
 * Cancel a task. The reason is required and does not undo earlier writes.
 * @param pageId - task page.
 * @param reason - why it stopped.
 * @param actorId - who cancelled.
 * @param authorize - optional current delegation checked by queued agreement and status writers.
 * @returns the stored page.
 */
async cancelTask(pageId: string, reason: string, actorId: string, authorize?: () => void): Promise<Stored<PageRecord>>

/**
 * Mark a run ready for acceptance.
 * Every declared output destination must have a retained candidate on that exact page.
 * @param runId - run id.
 * @param seqTo - last session sequence included in the submission.
 * @param note - the assignee explanation of completed checks and outputs.
 * @param preconditions - optional attempt revision and current authority checked inside the run queue.
 * @returns the stored run.
 */
async submitRun(runId: string, seqTo: number | null = null, note: string | null = null, preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>>

/**
 * Read selected or retained immutable evidence under current exact-revision permissions.
 * @param taskId - task owning the evidence.
 * @param actorId - current reader.
 * @param candidateId - retained version; omission reads the task's selection.
 * @returns detached identified evidence, or undefined when no matching candidate exists.
 */
getTaskEvidenceCandidate(taskId: string, actorId: string, candidateId?: TaskEvidenceCandidateId): TaskEvidenceCandidate | undefined

/**
 * Read selected output versions without following working heads or historical references.
 * @param spaceId - owning space.
 * @param actorId - current exact-version reader.
 * @returns readable selected versions from candidate and acceptance ledgers.
 */
taskOutputViews(spaceId: string, actorId: string): TaskOutputView[]

/**
 * Read a bounded page of historical output versions under current permissions.
 * @param taskId - owning task.
 * @param actorId - current exact-version reader.
 * @param limit - positive page size chosen by the owning provider.
 * @param cursor - final version key from the previous page, or null.
 * @returns historical versions and the next opaque cursor.
 */
taskOutputHistory(taskId: string, actorId: string, limit: number, cursor: string | null): TaskOutputHistoryPage

/**
 * Read working-page drift separately from selected-version acceptance.
 * @param taskId - task whose immutable candidate is displayed.
 * @param actorId - current exact-evidence reader.
 * @returns changed output and frozen input page identities, or null without a selected candidate.
 */
getTaskWorkingCopyDrift(taskId: string, actorId: string): TaskWorkingCopyDrift | null

/**
 * Record metadata after a successful bounded producer tool read, without approving or selecting its content.
 * @param input - exact returned source metadata, active producer Session, tool-call identity and optional verified capture; no body.
 * @returns stable read identity; exact replay preserves original availability and retention, including after a later capability upgrade.
 */
recordTaskEvidenceRead(input: TaskEvidenceReadRequest): Promise<TaskEvidenceReadId>

/**
 * Read authorized producer observations separately from declared inputs and independent reviewer activity.
 * @param runId - producer execution owning the successful reads.
 * @param actorId - current task reader; non-Space source metadata is restricted to its retained authorizer.
 * @returns detached original observations, not a current source assessment or source-access grant.
 */
getTaskEvidenceReads(runId: string, actorId: string): readonly TaskEvidenceRead[]

/**
 * Refresh only declared upstream contributions while retaining selected outputs and other frozen input revisions.
 * @param runId - submitted execution whose dependencies changed.
 * @param actorId - current evidence reader and task editor.
 * @param selection - displayed candidate selector checked again at publication.
 * @param preconditions - current delegation and execution revision.
 * @returns explicitly selected successor evidence; unchanged upstream versions reuse the existing candidate.
 */
refreshTaskEvidenceDependencies(runId: string, actorId: string, selection: Pick<TaskEvidenceCandidateSelection, 'expectedCandidateId'>, preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate>

/**
 * Select exact evidence before independent review, without approving it or resolving mutable heads.
 * @param runId - submitted execution owning the candidate outputs.
 * @param actorId - currently authorized task editor and evidence reader.
 * @param selection - exact supplied revisions and displayed candidate selector.
 * @param preconditions - current delegation and execution revision, rechecked after serialization.
 * @returns retained canonical evidence; identical selection preserves its first publication time.
 */
async selectTaskEvidenceCandidate(runId: string, actorId: string, selection: TaskEvidenceCandidateSelection, preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate>

/**
 * Adopt exact evidence from a rich, independently validated retained receipt without creating an approval.
 * @param runId - execution whose selected historical decision is being retained.
 * @param actorId - current task editor and exact evidence reader.
 * @param selection - displayed candidate and historical decision selectors.
 * @param preconditions - current delegation and execution revision.
 * @returns adopted evidence, or undefined when the historical receipt lacks independently verifiable detail.
 */
async adoptAcceptedTaskEvidenceCandidate(runId: string, actorId: string, selection: TaskEvidenceCandidateAdoption, preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate | undefined>

/**
 * Accept a submitted run. The AI member who owns the run cannot accept it.
 * @param runId - run id.
 * @param acceptedBy - person or other principal.
 * @param basis - why it was accepted.
 * @param ruleId - pre-authorized rule, or null.
 * @param preconditions - optional current run revision and review authority checked after serialization.
 * @returns the acceptance.
 */
async acceptRun(runId: string, acceptedBy: string, basis: string, ruleId: string | null = null, preconditions: RunWritePreconditions = {}): Promise<AcceptanceRecord & { id: string }>

/**
 * Read the selected decision for a run, or its original receipt when a legacy association is missing.
 * @param runId - retained execution identity.
 * @returns immutable receipt and decision identity, when present.
 */
getAcceptanceDecision(runId: string): Stored<AcceptanceRecord> | undefined

/**
 * Commit a successor acceptance for reviewed current candidates without reopening or altering execution history.
 * @param runId - previously accepted, ended execution.
 * @param acceptedBy - currently authorized independent acceptance caller.
 * @param basis - substantive independent review conclusion.
 * @param ruleId - preauthorized independent review identity, also the idempotent decision key.
 * @param preconditions - exact candidates, input versions, predecessor and live authorization.
 * @returns the immutable successor decision, or the identical previously committed decision.
 */
async revalidateRunAcceptance(runId: string, acceptedBy: string, basis: string, ruleId: string, preconditions: RunRevalidationPreconditions): Promise<Stored<AcceptanceRecord>>

/**
 * Restore a uniquely committed legacy decision whose task selector was lost in an interrupted write.
 * @param runId - original accepted execution verified by its independent review owner.
 * @param preconditions - current caller authorization and expected execution revision.
 * @returns whether a missing historical association was restored; never approves a newer version.
 */
async restoreAcceptanceAssociation(runId: string, preconditions: RunWritePreconditions): Promise<boolean>

/**
 * Register a durable acceptance consumer; unacknowledged events replay after restart.
 * @param consumerId - stable identity owned by the receiving plugin.
 * @param handler - idempotent handler resolving only after its scheduling or projection state is durable.
 * @returns disposer that stops admission and waits for the current delivery and acknowledgment.
 */
registerAcceptanceConsumer(consumerId: AcceptanceConsumerId, handler: (event: AcceptanceEvent) => Promise<void>): () => Promise<void>

/**
 * Queue a finished or canceled task again. The old runs and acceptances stay stored.
 * @param pageId - task page.
 * @param reason - why it was reopened.
 * @param actorId - current writer; omitted for trusted local-owner calls.
 * @param authorize - optional current delegation checked inside the run and page queues.
 * @returns the page.
 */
async reopenTask(pageId: string, reason: string, actorId: string = 'owner', authorize?: () => void): Promise<Stored<PageRecord>>

/**
 * Append a work-set revision, monotonic for its run, Session, member, or unbound space. Older revisions stay stored.
 * @param input - the new range.
 * @returns the stored revision.
 */
async bindWorkSet(input: { spaceId: string authorizedBy: string runId: string | null sessionId?: string | null purpose?: WorkSetRecord['purpose'] executionRootPageId?: string | null spaceReadable?: boolean spaceWritable?: boolean aiMemberId: string | null readablePageIds: readonly string[] writablePageIds: readonly string[] searchRootIds: readonly string[] includeChildren: boolean followReferences: boolean toolPreset: string maxTokens: number | null instruction: string | null }): Promise<WorkSetRecord & { id: string }>

/**
 * Enumerate the authorized entry pages or direct children of a work-set page.
 * Scope follows the live tree and never exposes inaccessible descendant names.
 * @param workSetId - durable delegation used by the calling session.
 * @param parentId - parent to browse, or null for entry pages.
 * @returns readable pages and their current write permission.
 */
listWorkSetPages(workSetId: string, parentId: string | null): { pageId: string parentId: string | null title: string revisionId: string writable: boolean }[]

/**
 * Resolve fixed task inputs and discussion revisions, or the current head of other delegated pages.
 * Writable pages use their current readable head, including inputs also delegated as outputs, so CAS conflicts can be recovered.
 * @param workSetId - exact session or run delegation.
 * @param pageId - page to read.
 * @param preferredRevisionId - optional retained input version; read-only inputs default to their first pin and reject unpinned versions.
 * @returns the readable revision, or undefined when the scope or revision is no longer authorized.
 */
resolveWorkSetRevision(workSetId: string, pageId: string, preferredRevisionId?: string): Stored<RevisionRecord> | undefined

/**
 * Check a live delegation, current ancestry, lifecycle, and the authorizer's page permissions.
 * @param workSetId - exact session or run work set.
 * @param pageId - page being accessed.
 * @param action - required read or write capability.
 */
assertWorkSetPage(workSetId: string, pageId: string, action: 'read' | 'write'): void

/**
 * Authorize restoration of one trashed page under its current delegation and ACL.
 * This permits lifecycle restoration only; ordinary work-set reads and writes still require active pages.
 * @param workSetId - exact active execution delegation.
 * @param pageId - trashed page retained in that delegation.
 */
assertWorkSetRestorablePage(workSetId: string, pageId: string): void

/**
 * Keep subtree membership stable during a page operation; tree moves wait for its completion.
 * @param workSetId - exact delegation.
 * @param pageId - accessed page.
 * @param action - required capability.
 * @param operation - operation using the validated page.
 * @returns the operation result.
 */
withWorkSetPage<T>(workSetId: string, pageId: string, action: 'read' | 'write', operation: () => Promise<T>): Promise<T>

/**
 * Create beneath a delegated page, checking scope inside the page-tree transaction.
 * @param workSetId - calling session's durable delegation.
 * @param parentId - authorized destination.
 * @param title - output title.
 * @param text - initial Markdown body.
 * @param authorize - optional trusted policy check repeated inside the creation queue; omission uses work-set authorization alone.
 * @returns the published page and revision.
 */
createWorkSetPage(workSetId: string, parentId: string, title: string, text: string, authorize?: () => void): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Retain selected file bytes beneath an authorized delegated destination.
 * @param workSetId - current execution work set.
 * @param parentId - writable task or content destination.
 * @param file - selected file metadata and base64 bytes.
 * @returns the retained file page and immutable revision.
 */
uploadWorkSetFile(workSetId: string, parentId: string, file: { fileName: string; mediaType: string; data: string }): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Check at the time of use that a directory run still grants its pages: it is running, its agent is active with a
 * connected runtime, and its authorizer can still edit the Space and read and write the task page. Everything is read
 * from stored records and the registered directory, so the answer is the same after a Host restart.
 * @param runId - run of a directory agent.
 * @returns the person whose access the run uses.
 * @throws SpaceStateError naming the condition that closed access.
 */
assertDirectoryRunOpen(runId: string): string

/**
 * Find the runtime that executes a directory agent's runs.
 * @param spaceId - Space of the agent.
 * @param agentId - directory agent.
 * @returns the owner's run host, or undefined when the agent is unknown or its owner cannot execute runs.
 */
directoryRunHost(spaceId: string, agentId: string): SpaceDirectoryRunHost | undefined

/**
 * List directory runs that were executing a model turn or preparing one. After a Host restart nothing continues them.
 * @returns every unended `starting` or `running` directory run.
 */
executingDirectoryRuns(): Stored<RunRecord>[]

/**
 * The newest work set for an agent.
 * @param agentId - agent id.
 * @param authorizedBy - optionally restrict templates to one authorizing person.
 * @returns the work set, or undefined.
 */
latestWorkSet(agentId: string, authorizedBy?: string): (WorkSetRecord & { id: string }) | undefined

/**
 * Find a private AI conversation owned by the requesting person.
 * @param agentId - AI member.
 * @param actorId - person who opened the conversation.
 * @returns the durable Session identity, or null when this person has not opened one.
 */
getAgentConversation(agentId: string, actorId: string): string | null

/**
 * List conversations this person may reuse with the same AI member.
 * @param agentId - member whose conversation history must be preserved.
 * @param actorId - original authorizer of each conversation or task session.
 * @returns distinct session identities and their current attempt, if any.
 */
taskSessions(agentId: string, actorId: string): { sessionId: string; activeRunId: string | null }[]

/**
 * Authorize reuse of an existing conversation for the same member and person, with no active task.
 * @param sessionId - actual existing conversation identity.
 * @param agentId - selected AI member.
 * @param actorId - original authorizing person.
 */
assertTaskSession(sessionId: string, agentId: string, actorId: string): void

/**
 * Find the current attempt for a conversation, or its latest historical attempt.
 * @param sessionId - conversation identity.
 * @returns the active attempt when present; otherwise the latest stored attempt.
 */
getSessionRun(sessionId: string): Stored<RunRecord> | undefined

/**
 * Read the latest scope explicitly bound to one conversation.
 * @param sessionId - durable conversation identity.
 * @returns the bound scope, or undefined when authorization has not been recorded.
 */
getSessionWorkSet(sessionId: string): (WorkSetRecord & { id: string }) | undefined

/**
 * Resolve the work set bound to this attempt, independently of the owner's conversations.
 * @param runId - attempt whose current work set is required.
 * @returns the exact recorded work-set revision.
 */
getRunWorkSet(runId: string): WorkSetRecord & { id: string }

/**
 * A work set limits an agent who has one. An agent with no work set is unchanged.
 * @param agentId - agent id.
 * @param pageId - page id.
 * @returns whether this work set allows the page.
 */
workSetAllows(agentId: string, pageId: string): boolean

/**
 * Replace one task's plan and dependencies. A dependency cycle is refused.
 * @param taskPageId - task page.
 * @param items - plan items for the next revision.
 * @param dependsOn - tasks that must finish first.
 * @returns the new plan revision.
 */
async savePlan( taskPageId: string, items: readonly { title: string; weight: number; countable: boolean; parentIndex: number | null; orderKey: string }[], dependsOn: readonly string[], ): Promise<number>

/**
 * Accept one plan item.
 * @param itemId - plan item id.
 * @param acceptedBy - principal.
 * @returns the stored item.
 */
async acceptPlanItem(itemId: string, acceptedBy: string): Promise<Stored<PlanItemRecord>>

/**
 * Drop a plan item out of the progress denominator.
 * @param itemId - plan item id.
 * @returns the stored item.
 */
async dropPlanItem(itemId: string): Promise<Stored<PlanItemRecord>>

/**
 * Record that a session considered a page. Opening a page uses `includedInPrompt: false`.
 * @param input - citation fields.
 * @returns the stored citation.
 */
async cite(input: { spaceId: string sessionId: string | null sessionSeq?: number | null pageId: string | null revisionId: string | null relativePath: string | null purpose: CitationRecord['purpose'] includedInPrompt: boolean }): Promise<Stored<CitationRecord>>

/**
 * Declare a database on an organization page and its first table view.
 * @param pageId - organization page.
 * @param properties - column definitions.
 * @param actorId - principal authorized to edit this page.
 * @returns the database and view.
 */
async defineDatabase( pageId: string, properties: readonly { name: string; type: DatabaseRecord['properties'][number]['type'] }[], actorId: string, ): Promise<{ database: DatabaseRecord; view: Stored<ViewRecord> }>

/**
 * Save one database view. Filtering and sorting do not change page status.
 * A kind needs a registered validator and a valid `config`. A `config` equal to the stored one of an unchanged kind
 * skips the property-reference check, so removing a property never blocks rewriting the view.
 * @param input - view fields.
 * @param viewId - existing view to update; omitted creates a view.
 * @param actorId - explicit remote writer; omitted only by already-authorized compound operations.
 * @param authorize - current operation authorization, checked inside the view write queue.
 * @returns the stored view.
 */
async saveView(input: Omit<ViewRecord, 'showAssignee' | 'chartType' | 'chartPropertyId' | 'titleName' | 'titleIcon' | 'config'> & Partial<Pick<ViewRecord, 'showAssignee' | 'chartType' | 'chartPropertyId' | 'titleName' | 'titleIcon' | 'config'>>, viewId?: string, actorId?: string, authorize?: () => void): Promise<Stored<ViewRecord>>

/**
 * Remove a saved view after checking write access to its current database.
 * @param databasePageId - database open in the caller's view.
 * @param viewId - saved view to remove.
 * @param actorId - authorized Space member.
 * @returns whether a view was removed.
 */
async deleteView(databasePageId: string, viewId: string, actorId: string): Promise<boolean>

/**
 * Add a saved-view kind that the Host accepts on write.
 * Saved views of a kind without a registered validator stay stored unchanged and cannot be rewritten.
 * @param kind - lowercase kebab-case kind name; built-in and already registered kinds are refused.
 * @param spec - configuration validator and property-reference locations.
 * @returns disposer that removes the kind; its saved views stay stored.
 */
registerViewKind(kind: string, spec: ViewKindSpec): () => void

/**
 * Set a page property after checking current authorization and the displayed value.
 * @param pageId - page with an own or inherited property.
 * @param propertyId - definition id.
 * @param text - next stored value; an empty string clears its visible content.
 * @param actorId - principal writing the value.
 * @param expectedText - displayed value, or null when no value has been stored.
 * @param previewId - reviewed operation, or null to request a preview when required.
 * @param authorize - current operation authorization, checked inside the property queue and before storage.
 * @returns the stored outcome or pending preview.
 */
async setProperty(pageId: string, propertyId: string, text: string, actorId: string, expectedText: string | null, previewId: string | null = null, authorize?: () => void): Promise<PropertyValueResult>

/**
 * Create or update a page-owned definition or an inherited database column.
 * @param input - owning page, schema revision, authorization, and replacement fields.
 * @returns the stable property id and new schema revision, or a preview without a mutation.
 */
async savePropertyDefinition(input: PropertyDefinitionRequest): Promise<PropertyDefinitionResult>

/**
 * Remove a definition, its values, and database view or automation references.
 * @param input - owning page, definition, authorization, and displayed schema revision.
 * @returns the new schema revision, or a preview without a mutation.
 */
async removePropertyDefinition(input: RemovePropertyDefinitionRequest): Promise<RemovePropertyDefinitionResult>

/**
 * Dispatch a configured button operation after checking the invoking principal.
 * @param pageId - database row.
 * @param propertyId - button property with a preauthorized trigger.
 * @param actorId - principal invoking the operation.
 */
async executePropertyButton(pageId: string, propertyId: string, actorId: string): Promise<void>

/**
 * Read the stored fields of a page that automation conditions compare, without an access check.
 * Callers recheck the acting principal with {@link SpaceRegistry.assertPageAction}.
 * @param pageId - page to read.
 * @returns the snapshot, or undefined when no page has that id.
 */
recordSnapshot(pageId: string): SpaceRecordSnapshot | undefined

/**
 * List the stored property automations and button triggers of a space for trusted Host code.
 * @param spaceId - space whose triggers to list.
 * @returns every trigger whose database page belongs to the space.
 */
listPropertyTriggers(spaceId: string): SpacePropertyTrigger[]

/**
 * Child pages of a database after the view's filter and sort.
 * @param viewId - view id.
 * @returns matching pages.
 */
databaseRows(viewId: string): Stored<PageRecord>[]

/**
 * Count row text for a chart. The chart does not edit rows.
 * @param viewId - view id.
 * @param propertyId - property to count.
 * @returns text and count pairs.
 */
databaseCounts(viewId: string, propertyId: string): { text: string; count: number }[]

/**
 * Create a row from a form view.
 * @param databasePageId - database page.
 * @param title - row title.
 * @param values - property text.
 * @param actorId - signed-in principal, or null.
 * @returns the new page.
 */
async submitForm( databasePageId: string, title: string, values: readonly { propertyId: string; text: string }[], actorId: string | null, ): Promise<Stored<PageRecord>>

/**
 * Mark a wiki page verified.
 * @param pageId - page id.
 * @param verified - whether a person has checked it.
 * @param createdBy - principal, or null.
 * @returns the stored meta.
 */
async setPageMeta(pageId: string, verified: boolean, createdBy: string | null): Promise<PageMetaRecord & { pageId: string }>

/**
 * Execute one authorized command with a durable exact-result receipt.
 * Authorization is rechecked on replay; an interrupted or failed pending command is never repeated automatically.
 * @param input - trusted command scope and stable request identity.
 * @param authorize - current permissions and access to a supplied cached result; must not mutate state or compare old revisions.
 * @param execute - mutation producing a lossless JSON result.
 * @param precondition - first-attempt validation before reservation; omitted on committed replay.
 * @returns the committed result; a pending outcome rejects with `command/outcome-unknown`.
 */
runNativeCommand(input: NativeCommandRequest, authorize: (cachedResult?: JsonValue) => void, execute: () => Promise<JsonValue>, precondition?: () => void | Promise<void>): Promise<JsonValue>

/**
 * Inspect an exact native command receipt from trusted Host orchestration without executing work.
 * @param input - retained space, authorizing actor, and request identity.
 * @returns detached receipt; undefined means unreserved, while pending retains an unknown outcome.
 */
nativeCommandReceipt(input: Pick<NativeCommandRequest, 'spaceId' | 'actorId' | 'requestId'>): NativeCommandRecord | undefined

/**
 * Apply one logical project mutation; request retries do not repeat the mutation.
 * @param input - project mutation with durable request identity.
 * @param authorize - optional live delegation check; omitted for trusted host calls.
 * @returns current authorized project overview.
 */
applyProject(input: ProjectApplyRequest, authorize?: () => void): Promise<ProjectOverview>

/**
 * File an unassigned queued task in the Space's reserved Inbox project.
 * The first capture creates the project with the supplied title. A failed task write can leave that project
 * available for retry. Reuse the request id with the same task title after an unknown outcome.
 * @param input - Space, actor, request identity, task title, and first-use project title.
 * @param authorize - current authority check before preparing or publishing either page.
 * @returns the task page and its reserved project identity.
 */
captureTask(input: { readonly spaceId: string readonly actorId: string readonly requestId: string readonly title: string readonly inboxProjectTitle: string }, authorize?: () => void): Promise<{ readonly id: string; readonly projectId: string }>

/**
 * File an Inbox task with its initial agreement and body.
 * @param input - checked Space and actor, retry identity, and the task fields.
 * @param authorize - optional live delegation check.
 * @returns the created task, body revision, and reserved project identity.
 */
createInboxTask(input: { readonly spaceId: string readonly actorId: string readonly requestId: string readonly title: string readonly inboxProjectTitle: string readonly text?: string | null readonly assigneeAgentId?: string | null readonly taskAgreement?: NonNullable<CreatePageInput['taskAgreement']> }, authorize?: () => void): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord>; projectId: string }>

/**
 * Publish an unassigned private draft in the reserved Inbox project. A retry accepts known translated
 * titles for the same draft and returns a previously published unfiled draft without moving it.
 * @param input - checked Space, author, stable creation request, draft body, and first-use project title.
 * @param authorize - current authority check before publishing the project or the draft.
 * @returns the draft page and its head revision.
 */
createInboxDraft(input: { readonly spaceId: string readonly actorId: string readonly requestId: string readonly title: string readonly inboxProjectTitle: string readonly text: string /** Titles the caller may have used for the same request in another language. */ readonly retryTitles: readonly string[] }, authorize?: () => void): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Read a logical project using current page access.
 * @param projectId - project page identity.
 * @param actorId - authenticated principal.
 * @param scope - optional additional current page restriction for delegated callers.
 * @returns authorized project overview.
 */
projectOverview(projectId: string, actorId: string, scope?: (pageId: string) => boolean): ProjectOverview

/**
 * List logical projects independently of directory mounts.
 * @param spaceId - containing space.
 * @param actorId - authenticated principal.
 * @param scope - optional additional current page restriction for delegated callers.
 * @returns currently readable logical projects.
 */
listProjects(spaceId: string, actorId: string, scope?: (pageId: string) => boolean): ProjectOverview[]

/**
 * Mutate a formal plan without creating tasks or starting execution.
 * @param input - formal plan action and expected revision.
 * @param authorize - optional live delegation check; omitted for trusted host calls.
 * @param source - trusted Host marker for an Agent-authored task draft.
 * @returns current authorized plan history; unchanged content and repeated activation retain its revision.
 */
applyPlan(input: PlanApplyRequest, authorize?: () => void, source?: 'task_agent'): Promise<StructuredPlanState>

/**
 * Read a formal plan with its immutable content and activation history.
 * @param ownerPageId - project or task page.
 * @param actorId - authenticated principal.
 * @returns formal plan state, initially revision zero.
 */
structuredPlan(ownerPageId: string, actorId: string): StructuredPlanState

/**
 * Read the caller's retained receipt without exposing other plan request identities.
 * @param ownerPageId - task or project page, checked for current read access.
 * @param actorId - authenticated principal recorded on the mutation.
 * @param requestId - exact durable mutation identity.
 * @returns a detached receipt, or undefined when no caller-owned receipt exists.
 */
structuredPlanRequestReceipt(ownerPageId: string, actorId: string, requestId: string): StructuredPlanRequestReceipt | undefined

/**
 * Replace task project associations or explicit prerequisite requirements after DAG validation.
 * @param input - task association replacement and expected revision.
 * @param authorize - optional live delegation check; omitted for trusted host calls.
 * @returns authorized task associations.
 */
relateTask(input: TaskRelationsRequest, authorize?: () => void): Promise<TaskRelations>

/**
 * Evaluate the same current prerequisite facts used at task launch.
 * Native acceptance requires matching committed run, acceptance and task facts with current retained candidates.
 * Tasks without native execution history retain manual completion semantics.
 * @param dependency - prerequisite task and required completion stage.
 * @param actorId - principal allowed to read the prerequisite task.
 * @returns whether the current task state and run satisfy the requirement.
 */
isTaskDependencySatisfied(dependency: TaskDependency, actorId: string): boolean

/**
 * Register authoritative independent-review input baselines for derived current acceptance.
 * The resolver reads retained records directly and must not call snapshot or task/project projections.
 * @param resolver - validated approved-receipt reader; undefined retains conservative invalidation.
 * @returns disposer that removes the reader and refreshes affected space projections.
 */
registerAcceptanceBaseline(resolver: TaskAcceptanceBaselineResolver): () => void

/**
 * Omit pages a plugin keeps for its own records from snapshot navigation (tree, overview, and page search).
 * The pages stay stored and readable through snapshots and direct links.
 * @param excluded - decides from the page's creation request identity; runs for every page of every snapshot.
 * @returns disposer that removes the exclusion; a producer registers inside `ctx.effect()`.
 */
registerNavigationExclusion(excluded: NavigationExclusion): () => void

/**
 * Register the owner of agent identities that this registry does not store. Its active agents can be assigned to tasks
 * and records of their Space; assignment stores the agent id and creates no member, principal, grant, or agent record.
 * A run of such an agent starts only when a person asks through {@link RunAdmissionOptions.personStartsDirectoryRun}
 * and the directory supplies {@link SpaceAgentDirectory.runs}. Its work set holds the task page, the confirmed inputs,
 * and the declared output destinations, and grants them only while {@link assertDirectoryRunOpen} passes.
 * @param directory - synchronous reader of the owner's current agents.
 * @returns disposer that removes the directory; stored assignments remain. A producer registers inside `ctx.effect()`.
 */
registerAgentDirectory(directory: SpaceAgentDirectory): () => void

/**
 * Create an agent through the registered directory that creates agents.
 * @param spaceId - Space the agent belongs to.
 * @param request - validated agent profile.
 * @returns the created agent's id, anchor page, and revision.
 * @throws SpaceStateError `forbidden` when no registered directory creates agents.
 */
createDirectoryAgent(spaceId: string, request: SpaceDirectoryAgentRequest): Promise<SpaceDirectoryAgentCreated>

/**
 * Refuse before any command is reserved when no registered directory creates agents.
 * @throws SpaceStateError `forbidden` when none does.
 */
assertDirectoryAgentCreator(): void

/**
 * Tell readers of one Space that a registered directory's agents changed. An unknown Space is ignored.
 * @param spaceId - Space whose directory agents changed.
 */
refreshAgentDirectory(spaceId: string): void

/**
 * List the directory agents of a Space that a viewer may see: those whose anchor page is in this Space and readable.
 * @param spaceId - Space of the agents.
 * @param viewerPrincipalId - principal whose current access to each anchor page filters the list.
 * @returns detached agent facts, archived agents included.
 */
directoryAgents(spaceId: string, viewerPrincipalId: string): SpaceDirectoryAgent[]

/**
 * Register the read-time check that lets activity rows expose their resident ledger entry and Session event.
 * Without a registered reader every origin is omitted; with several, one acceptance suffices.
 * A reader that throws is treated as a rejection for that row only, so other rows and callers are unaffected.
 * Readers run synchronously for every row of every activity read and must be cheap. A producer registers inside
 * `ctx.effect()` so the disposer runs with its plugin.
 * @param reader - access check owned by the ledger producer.
 * @returns disposer that removes the reader.
 */
registerActivityOriginAccess(reader: ActivityOriginAccess): () => void

/**
 * Retain generated verification ownership established by the project execution ledger.
 * @param taskId - existing generated task identity; names never establish ownership.
 * @param classification - exact retained execution and milestone or delivery coordinates.
 * @returns when the immutable classification is durable; conflicting ownership is rejected.
 */
async markVerificationTask(taskId: string, classification: NonNullable<TaskMetaRecord['verificationFor']>): Promise<void>

/**

 * Allocate stable verification work atomically.

 * @param input - Exact source case and attachment request.

 * @param authorize - Current queued delegation checks.

 * @returns committed allocation receipt.

 */
ensureVerificationCase(input: EnsureVerificationCase, authorize: () => void): Promise<VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }>

/**

 * Reconcile a known allocation.

 * @param projectRunId - Retained execution.

 * @param actorId - Current authorizer.
 * @param projectRunId - Optional execution whose subscription must select the current case.

 * @param requestId - Exact request.

 * @returns its committed receipt, if present.

 */
verificationAllocationReceipt(projectRunId: string, actorId: string, requestId: string): (VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }) | undefined

/**

 * Check a target's current case.

 * @param projectRunId - Retained execution.

 * @param taskId - Canonical task.

 * @param actorId - Current authorizer.

 * @returns the exact case or undefined for legacy executions.

 */
assertVerificationCase(projectRunId: string, taskId: string, actorId: string): (VerificationCaseRecord & { readonly id: VerificationCaseId }) | undefined

/**

 * Check exact frozen verifier evidence.

 * @param taskId - Verification task.

 * @param actorId - Current authorizer.

 * @param expectedCaseId - Admitted reviewer case, when present.

 * @returns when the current case and source evidence match.

 */
assertVerificationTaskCase(taskId: string, actorId: string, expectedCaseId?: string): void

/**

 * Read a versioned task's active case without changing legacy receipts.

 * @param taskId - Canonical target task.

 * @returns selected case identity, if allocated.

 */
activeVerificationCaseId(taskId: string): VerificationCaseId | undefined

/**

 * Identify a canonical verification task.

 * @param taskId - Task identity.

 * @returns whether a stable target owns this task.

 */
isCanonicalVerificationTask(taskId: string): boolean

/**
 * Check exact milestone applicability without disclosing hidden task metadata.
 * @param projectId - Current project.
 * @param milestoneId - Logical milestone identity.
 * @param actorId - Current authorizer.
 * @param projectRunId - Optional execution whose current case attachment must match.
 * @returns whether the current target proof is applicable, or no target exists.
 */
isVerificationMilestoneCurrent(projectId: string, milestoneId: string, actorId: string, projectRunId?: string): boolean

/**

 * Preserve proven old ownership without changing task criteria.

 * @param input - Exact historical project mapping.

 * @returns when its additive association is durable.

 */
adoptLegacyVerification(input: LegacyVerificationMapping): Promise<void>

/**

 * Admit one bounded producer attempt.

 * @param input - Retained execution request.

 * @param authorize - Current queued delegation checks.

 * @returns the stable attempt identity or null for legacy work.

 */
reserveVerificationAttempt(input: VerificationProducerAdmission, authorize: () => void): Promise<VerificationAttemptId | null>

/**

 * Bind a case producer admission to its run.

 * @param attemptId - Reserved slot.

 * @param runId - Allocated run.

 * @param authorize - Current checks.

 * @returns when binding is durable.

 */
bindVerificationAttempt(attemptId: VerificationAttemptId, runId: string, authorize: () => void): Promise<void>

/**

 * Resolve an exact producer owner.

 * @param runId - Existing producer run.

 * @returns retained project execution metadata, if present.

 */
verificationAttemptOwner(runId: string): { readonly projectRunId: string; readonly actorId: string } | undefined

/**

 * Retain successful case references.

 * @param projectRunId - Delivered execution.

 * @param actorId - Current authorizer.

 * @param authorize - Current caller checks.

 * @returns when subscriptions are completed.

 */
completeVerificationAttachments(projectRunId: string, actorId: string, authorize: () => void): Promise<void>

/**

 * Read consumed case budget.

 * @param projectRunId - Retained execution.

 * @param taskId - Target task.

 * @param actorId - Current authorizer.

 * @returns cumulative producer admissions or null for legacy work.

 */
verificationAttemptCount(projectRunId: string, taskId: string, actorId: string): number | null

/**

 * Cancel only this execution's subscriptions.

 * @param projectRunId - Selected execution.

 * @param actorId - Current authorizer.

 * @param authorize - Current caller checks.

 * @returns task IDs with no active subscribers.

 */
cancelVerificationAttachments(projectRunId: string, actorId: string, authorize: () => void): Promise<readonly string[]>

/**

 * List authorized targets without expanding history.

 * @param projectId - Current project.

 * @param actorId - Current reader.

 * @returns stable current target summaries.

 */
verificationTargets(projectId: string, actorId: string): readonly VerificationTargetView[]

/**

 * Read bounded exact case history.

 * @param targetId - Stable target.

 * @param actorId - Current reader.

 * @param options - Validated page size and opaque cursor.

 * @returns authorized case records and next cursor.

 */
verificationHistory(targetId: VerificationTargetId, actorId: string, options: { limit: number; cursor?: string }): VerificationHistory

/**

 * Ordinary navigation excludes generated verification ancestry before reader filtering.

 * @param spaceId - Owning space.

 * @param actorId - Current reader.

 * @returns only authorized ordinary page IDs.

 */
ordinaryNavigationPageIds(spaceId: string, actorId: string): readonly string[]

/**
 * Fix the current accepted business evidence as an immutable candidate delivery.
 * @param projectId - project identity.
 * @param actorId - current project authorizer.
 * @param businessTaskIds - required business scope, excluding generated validation attempts.
 * @param authorize - current execution-specific authorization.
 * @returns the deduplicated immutable candidate baseline.
 */
captureDeliveryBaseline(projectId: string, actorId: string, businessTaskIds: readonly string[], authorize?: () => void): Promise<DeliveryBaselineRecord & { readonly id: DeliveryBaselineId }>

/**
 * Bind final verification requirements to an exact candidate before execution or independent review.
 * @param baselineId - current immutable candidate.
 * @param deliveryTaskId - final verification task outside the business scope.
 * @param actorId - current project authorizer.
 * @param authorize - current execution-specific authorization.
 * @returns when the durable version binding is committed.
 */
bindDeliveryVerification(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string, authorize?: () => void): Promise<void>

/**
 * Commit a project completion for the exact independently reviewed delivery.
 * @param baselineId - immutable candidate identity.
 * @param deliveryTaskId - final independent verification task.
 * @param actorId - current project authorizer.
 * @param authorize - current execution-specific authorization.
 * @returns the retained idempotent project completion decision.
 */
acceptDeliveryBaseline(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string, authorize?: () => void): Promise<DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }>

/**
 * Read candidate and accepted project versions without changing working content.
 * @param projectId - authorized project identity.
 * @param actorId - current viewer.
 * @returns selected candidate and accepted delivery summaries.
 */
deliveryBaselineState(projectId: string, actorId: string): ProjectDeliveryState

/**
 * Read a delivery receipt only while its exact selected evidence remains currently accepted, including archived projects.
 * @param projectId - readable logical project.
 * @param actorId - current reader of all selected evidence.
 * @returns current completion proof, or null when evidence changed; never admits execution.
 */
currentDeliveryAcceptance(projectId: string, actorId: string): (DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }) | null

/**
 * Enumerate readable fixed evidence retained by every historical delivery.
 * @param spaceId - owning logical space.
 * @param actorId - current reader whose exact revision access is rechecked.
 * @returns deduplicated authorized page and revision references.
 */
deliveryRetentionPins(spaceId: string, actorId: string): readonly { readonly pageId: string; readonly revisionId: string }[]

/**
 * Enumerate exact readable revisions retained by every historical task candidate, including unapproved selections.
 * @param spaceId - owning logical space.
 * @param actorId - current reader of the owning task and exact retained evidence.
 * @returns deduplicated authorized input and output revisions across candidate history.
 */
taskEvidenceRetentionPins(spaceId: string, actorId: string): readonly { readonly pageId: string; readonly revisionId: string }[]

/**
 * Enumerate authorized exact source references observed by producer tools without treating observed bytes as retained.
 * @param spaceId - owning execution space.
 * @param actorId - current owning-task reader; non-Space observations require their retained authorizer.
 * @returns detached generic references for source retention planning; availability remains in the read records.
 */
taskEvidenceReadReferences(spaceId: string, actorId: string): readonly DataReference[]

/**
 * Validate an exact task relation proposal without changing or reserving it.
 * The writer repeats these checks when its serialized mutation executes.
 * @param input - proposed relation replacements and displayed relation revision.
 */
validateTaskRelations(input: TaskRelationsRequest): void

/**
 * Read task links without disclosing inaccessible related page IDs.
 * @param taskPageId - existing task page.
 * @param actorId - authenticated principal.
 * @returns current readable task associations.
 */
taskRelations(taskPageId: string, actorId: string): TaskRelations

/**
 * Read the durable projection of one space.
 * @param spaceId - space id.
 * @param requestedViewer - principal whose current grants filter the returned records.
 * @returns pages, their readable heads and displayed pins, agents, comments, links, and task progress. Full history is paged separately.
 */
snapshot(spaceId: string, requestedViewer: string = 'owner'): SpaceSnapshot

/** Read a page's stored audience before applying inherited ACL.
 * @param pageId - existing page.
 * @returns its audience, using the inherited Space default for pages without metadata.
 */
pageAudience(pageId: string): 'space' | 'private' | 'team'

/**
 * Hide private pages from other members. Missing meta stays visible to the space.
 * @param pageId - page id.
 * @param audience - who can see it in lists.
 * @param actorId - editor.
 * @param authorize - optional current page authority and comparison checked before publication.
 */
async setAudience(pageId: string, audience: 'space' | 'private' | 'team', actorId: string | null, authorize?: () => void): Promise<void>

/**
 * Edit one's own comment or moderate it as a space administrator without triggering another AI reply.
 * @param commentId - existing comment.
 * @param body - next text; an attached file permits empty text.
 * @param actorId - current author or administrator.
 * @param expectedBody - exact text loaded before editing.
 * @param accessId - principal whose page access is checked; authorship and moderation still follow `actorId`.
 * @returns the committed comment with its original revision and attachments.
 */
async editComment(commentId: string, body: string, actorId: string, expectedBody: string, accessId: string = actorId): Promise<Stored<CommentRecord>>

/**
 * Resolve or reopen the root discussion without changing its revision anchor.
 * @param commentId - any comment in the discussion.
 * @param resolved - whether the discussion is complete.
 * @param actorId - who resolves it; stored as `resolvedBy`.
 * @param accessId - principal whose page access is checked.
 * @returns the updated root comment.
 */
async resolveComment(commentId: string, resolved: boolean, actorId: string, accessId: string = actorId): Promise<Stored<CommentRecord>>

/**
 * Remove a comment's content while retaining the thread identity and child replies.
 * @param commentId - comment to delete.
 * @param actorId - current author or space administrator.
 * @param accessId - principal whose page access is checked; authorship and moderation still follow `actorId`.
 * @returns the retained tombstone.
 */
async deleteComment(commentId: string, actorId: string, accessId: string = actorId): Promise<Stored<CommentRecord>>

/**
 * Set foreground and optional background colors, preserving an omitted background.
 * @param pageId - containing page.
 * @param blockId - block identity.
 * @param color - CSS foreground color; inherit clears the explicit color.
 * @param backgroundColor - optional CSS background; transparent clears the fill.
 */
async setBlockColor(pageId: string, blockId: string, color: string, backgroundColor?: string): Promise<void>

/**
 * Mark active notices as read and optionally archive them.
 * @param spaceId - containing space.
 * @param archived - whether to archive the open notices.
 * @param actorId - recipient whose visible notifications are being marked.
 * @returns the number of notices updated.
 */
async markNotices(spaceId: string, archived: boolean, actorId: string): Promise<number>

/**
 * List the notices addressed to one person on pages they can read now, newest first. Shared notices, which name no
 * recipient, are not included.
 * @param spaceId - containing space.
 * @param principalId - recipient.
 * @returns each notice with the current title and kind of its active page; archived notices stay listed.
 */
listAddressedNotices(spaceId: string, principalId: string): readonly (Stored<NoticeRecord> & { readonly pageTitle: string readonly pageKind: PageRecord['kind'] })[]

/**
 * Mark one addressed notice read and archive it.
 * @param spaceId - containing space.
 * @param noticeId - notice to resolve.
 * @param actorId - the notice's recipient.
 * @param authorize - optional current authority check made before the write.
 * @returns `not-found` when the notice is absent, unreadable, or not addressed to the actor; `not-open` when it is already
 * archived; otherwise `resolved`.
 */
async resolveNotice(spaceId: string, noticeId: string, actorId: string, authorize?: () => boolean): Promise<'resolved' | 'not-found' | 'not-open'>

/**
 * Refresh derived search and lookup rows atomically from committed pages and references; equal rows write nothing.
 * A failure preserves the prior index without rolling back its authoritative page changes.
 * @param spaceId - space id.
 */
async rebuildIndex(spaceId: string): Promise<void>

/**
 * Record the host allowed to write this space until the lease expires.
 * @param spaceId - space id.
 * @param holder - hostname.
 * @param ttlMs - how long the lease lasts.
 * @returns the expiry.
 */
async acquireLease(spaceId: string, holder: string, ttlMs: number): Promise<string>

/**
 * Record the agent assigned from a session sequence onward.
 * @param sessionId - session identity.
 * @param agentId - assigned agent.
 * @param seqFrom - first sequence carrying the assignment.
 */
async stampAssignment(sessionId: string, agentId: string, seqFrom: number): Promise<void>

/**
 * Change a member's display name.
 * @param spaceId - space id.
 * @param principalId - member.
 * @param displayName - next name.
 */
async setDisplayName(spaceId: string, principalId: string, displayName: string): Promise<void>

/**
 * Replace a member password. The caller must already be that member or an owner.
 * @param spaceId - space id.
 * @param actorId - who asked.
 * @param principalId - whose password changes.
 * @param password - next password.
 */
async resetPassword(spaceId: string, actorId: string, principalId: string, password: string): Promise<void>

/**
 * Read one task execution.
 * @param runId - run identity.
 * @returns the stored run.
 */
getRun(runId: string): RunRecord & { id: string }

/**
 * Look up a retained attempt without treating an unknown ID as a ledger error.
 * Callers must separately authorize readers.
 * @param runId - exact attempt identity.
 * @returns a detached run, or undefined when the ID is unknown.
 */
findRun(runId: string): Stored<RunRecord> | undefined

/**
 * Spaces the actor may list. A null actor is the host and sees every space that is not archived.
 * @param actorId - principal id, or null for the host.
 * @param includeArchived - include archived Spaces accessible to the actor.
 * @returns spaces.
 */
visibleSpaces(actorId: string | null, includeArchived: boolean = false): Stored<SpaceRecord>[]

/**
 * Create the automatic space once.
 * @param language - `zh` or `en`, used only while the title source stays automatic.
 * @returns the existing or new space.
 */
async ensureDefaultSpace(language: 'zh' | 'en'): Promise<Stored<SpaceRecord>>

/**
 * Replace settings when the caller still has the current revision.
 * @param spaceId - space id.
 * @param expectedRevision - revision the caller read.
 * @param patch - fields that can change. Agent and guest default read stay `none`.
 * @returns the stored space.
 */
async updateSettings(spaceId: string, expectedRevision: number, patch: Partial<Pick<SpaceRecord['settings'], 'icon' | 'accent' | 'purpose' | 'boardWipLimits' | 'memberCanReadInherited' | 'memberCanWriteOwn' | 'orgStructureMinRole' | 'projectMinRole' | 'agentMayStartRuns' | 'confirm' | 'residency' | 'samlMetadataUrl' | 'scimEndpoint' | 'scimToken' | 'directoryUrl' | 'inputUsdPerMillion' | 'outputUsdPerMillion' | 'auditEnabled'>>): Promise<Stored<SpaceRecord>>

/**
 * Mount another directory into a space. An active directory mounts into at most one space.
 * @param spaceId - space id.
 * @param directoryWorkspaceId - directory workspace.
 * @param label - optional label.
 * @param beforeMountId - mount to insert before, or null to append.
 * @param writerHost - host authorized to modify mounted file bytes.
 * @returns the stored mount.
 */
async attachMount(spaceId: string, directoryWorkspaceId: string, label: string | null, beforeMountId: string | null, writerHost: string = ''): Promise<Stored<MountRecord>>

/**
 * Authorize direct project access independently of any adopted page.
 * @param spaceId - containing space.
 * @param mountId - selected mount, or null for the primary linked project.
 * @param actorId - current owner or administrator; project files do not inherit page grants.
 * @returns the active linked mount.
 */
authorizeProject(spaceId: string, mountId: string | null, actorId: string): Stored<MountRecord>

/**
 * Resolve an active mount under the principal's current space role.
 * @param mountId - linked project identity.
 * @param actorId - current principal; project reads require a space administrator.
 * @returns the authorized mount, including its containing space.
 */
authorizeMount(mountId: string, actorId: string): Stored<MountRecord>

/**
 * Read mount metadata under the snapshot's current space-role visibility, without projecting pages or task acceptance.
 * Listing a mount does not authorize directory access; callers still use authorizeMount for its bytes.
 * @param spaceId - existing logical space.
 * @param viewerPrincipalId - current principal whose active membership filters the result.
 * @returns detached visible mounts, including detached entries; unknown, revoked and guest principals receive none.
 */
listMounts(spaceId: string, viewerPrincipalId: string = 'owner'): readonly Stored<MountRecord>[]

/**
 * Require an active mount owned by the calling host before touching directory bytes.
 * @param mountId - mount whose bytes will be read or changed.
 * @param hostId - stable identity of the host performing the filesystem operation.
 * @param options - pass `{ allowReadOnly: true }` only when reading directory bytes without modifying them.
 */
assertMountWriter(mountId: string, hostId: string, options?: { readonly allowReadOnly?: boolean }): void

/**
 * Update the read/write access mode stored on an active linked directory mount.
 * @param spaceId - containing space.
 * @param mountId - active mount id.
 * @param actorId - current Space owner or administrator.
 * @param access - `'read'` for read-only or `'write'` for read-write.
 * @returns the updated stored mount.
 */
async setMountAccess(spaceId: string, mountId: string, actorId: string, access: 'read' | 'write'): Promise<Stored<MountRecord>>

/**
 * Assign the main (primary) directory role of `spaceId` to a chosen active linked mount.
 * @param spaceId - containing space.
 * @param mountId - active mount chosen by the Space owner or administrator.
 * @param actorId - current Space owner or administrator.
 * @returns the chosen primary mount.
 */
async setPrimaryMount(spaceId: string, mountId: string, actorId: string): Promise<Stored<MountRecord>>

/**
 * Detach a mount. The directory workspace and running tasks stay.
 * @param mountId - mount id.
 * @param options - when `nextPrimaryMountId` is passed, assign the primary role to that chosen mount
 * (or `null` for none) rather than the first remaining mount.
 * @returns the stored mount.
 */
async detachMount(mountId: string, options?: { readonly nextPrimaryMountId?: string | null }): Promise<Stored<MountRecord>>

/**
 * Remove a member, retain the membership record, and revoke its existing sign-ins.
 * @param spaceId - space id.
 * @param actorId - owner or admin.
 * @param principalId - member to remove.
 * @returns the stored membership.
 */
async removeMember(spaceId: string, actorId: string, principalId: string): Promise<MemberRecord>

/**
 * Change a member's role. An agent cannot become owner, and the space keeps one owner.
 * @param spaceId - space id.
 * @param actorId - owner.
 * @param principalId - member.
 * @param role - next role.
 * @returns the stored membership.
 */
async setRole(spaceId: string, actorId: string, principalId: string, role: MemberRecord['role']): Promise<MemberRecord>

/**
 * Append a prose revision made of blocks.
 * @param pageId - page id.
 * @param expectedHeadId - head the caller read.
 * @param blocks - paragraph, heading, list, code, and reference blocks.
 * @param authorId - author.
 * @param preconditions - optional complete-state revision and live delegation checks inside the page write queue.
 * @returns the new revision.
 */
async editBlocks(pageId: string, expectedHeadId: string, blocks: readonly ProseBlock[], authorId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<RevisionRecord>>

/**
 * Store bytes, then create a file page that points at the blob.
 * @param input - parent, file name, media type, and base64 bytes.
 * @returns the page and revision.
 */
async upload(input: { spaceId: string parentId: string | null fileName: string mediaType: string data: string authorId: string | null }): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Upload a file for an authorized commenter without granting page-edit rights.
 * @param pageId - discussion page that contains the attachment.
 * @param actorId - commenter whose permission is rechecked at publication.
 * @param file - exact selected file bytes and display metadata.
 * @returns the file page and its immutable revision.
 */
async uploadCommentAttachment(pageId: string, actorId: string, file: { fileName: string; mediaType: string; data: string }): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }>

/**
 * Append a revision with a new media type. The previous bytes stay addressable.
 * @param pageId - page id.
 * @param expectedHeadId - head the caller read.
 * @param mediaType - target media type.
 * @param authorId - author.
 * @returns the new revision.
 */
async convertPage(pageId: string, expectedHeadId: string, mediaType: string, authorId: string): Promise<Stored<RevisionRecord>>

/**
 * Move a page under a parent and optionally before a sibling.
 * @param pageId - page id.
 * @param parentId - new parent, or null.
 * @param beforePageId - sibling to insert before, or null.
 * @param actorId - actor.
 * @param preconditions - optional complete-state revision and live destination checks inside the write queue.
 * @returns the stored page.
 */
async movePage(pageId: string, parentId: string | null, beforePageId: string | null, actorId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>>

/**
 * Store one reference. A run's input pins are a separate copy.
 * @param input - reference fields.
 * @param preconditions - optional source page revision and live target authorization checks.
 * @returns the stored reference.
 */
async addReference(input: { fromPageId: string fromSpaceId: string toPageId: string toSpaceId: string kind: ReferenceRecord['kind'] pin: string anchor: string | null createdBy: string | null anchorKind?: ReferenceRelationRecord['anchorKind'] }, preconditions: PageWritePreconditions = {}): Promise<ReferenceView>

/**
 * Retain or replace one explicitly owned declaration group atomically; protected evidence claims are never replaced.
 * @param input - Exact scoped targets and server-validated ownership; omitted owners resolve to the caller's task declaration group.
 * @param preconditions - Source revision and delegated authority repeated inside the queued transaction.
 * @returns detached exact relation views identifying the caller's claims; hidden assertions are omitted.
 */
async writeReferences(input: { fromPageId: string fromSpaceId: string actorId: string kind: ReferenceRecord['kind'] mode: 'retain' | 'replace' owner?: Extract<ReferenceOwner, { kind: 'declaration' | 'run' }> references: readonly { toPageId: string toSpaceId: string pin: string anchor: string | null anchorKind?: ReferenceRelationRecord['anchorKind'] }[] }, preconditions: PageWritePreconditions = {}): Promise<readonly ReferenceView[]>

/**
 * Delete one reference row.
 * @param referenceId - reference id.
 * @param actorId - principal authorized to edit the source page.
 * @param preconditions - optional source page revision and live authorization checks.
 * @returns whether a row was stored.
 */
async uncite(referenceId: string, actorId: string, preconditions: PageWritePreconditions = {}): Promise<boolean>

/**
 * Execute independent page mutations with one durable aggregate receipt and per-item authorization.
 * @param input - containing space, authorizer, and ordered operations.
 * @returns item outcomes and the persisted aggregate receipt identity.
 */
async executeBatch(input: { spaceId: string actorId: string ops: readonly { kind: 'trash' | 'uncite' | 'convert'; pageId: string; referenceId?: string; mediaType?: string }[] }): Promise<{ status: 'succeeded' | 'partial' | 'failed' items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[] receiptIds: string[] }>

/**
 * Commit fetched external content only while the expected page head and cursor match.
 * Retrieval happens before this operation; a conflict preserves the current head.
 * @param pageId - external page to refresh.
 * @param expectedHeadId - revision the caller read before retrieval.
 * @param uri - final retrieved address.
 * @param cursor - cursor from the caller's revision, or null before the first sync.
 * @param digest - digest computed from the retrieved content.
 * @param authorId - actor authorized to write the page.
 * @param text - complete retrieved content; never a truncated response or error page.
 * @returns the appended revision, or null after retaining a conflicting edit.
 */
async syncExternal(pageId: string, expectedHeadId: string, uri: string, cursor: string | null, digest: string, authorId: string, text: string): Promise<Stored<RevisionRecord> | null>

/**
 * Share a page. The default policy writes a preview until `previewId` is consumed.
 * @param input - grantee and actions.
 * @returns the preview id when confirmation is still required, or null after the grant is stored.
 */
async share(input: { pageId: string granteePrincipalId: string actions: readonly GrantAction[] expiresAt: string | null pinRevisionId?: string | null actorId: string previewId: string | null }): Promise<string | null>

/**
 * Copy a page into another space. The default policy asks first.
 * @param input - source page, target space, and parent.
 * @returns a preview id, or the new page after confirmation.
 */
async crossSpaceCopy(input: { pageId: string targetSpaceId: string parentId: string | null actorId: string previewId: string | null }): Promise<{ previewId: string | null; page: Stored<PageRecord> | null }>

/**
 * Permanently delete a page body. Confirmation comes from the space policy.
 * @param pageId - page id.
 * @param actorId - actor.
 * @param previewId - preview from the previous call, or null.
 * @returns the preview id, or null after the page is purged.
 */
async purgeConfirmed(pageId: string, actorId: string, previewId: string | null): Promise<string | null>

/**
 * Record a second confirmation before a caller deletes bytes on disk.
 * @param pageId - page id.
 * @param actorId - actor.
 * @param previewId - preview, or null to open one.
 * @param deleteOriginal - mounted filesystem operation, executed under the page write queue after confirmation.
 * @returns the preview id, or null when the caller may delete the original.
 */
async deleteExternalOriginal(pageId: string, actorId: string, previewId: string | null, deleteOriginal?: () => Promise<void>): Promise<string | null>

/**
 * Create an agent from another agent in the same space.
 * @param parentAgentId - agent that is creating.
 * @param name - new agent name.
 * @param duty - one-line duty.
 * @returns the stored agent.
 */
async spawnAgent(parentAgentId: string, name: string, duty: string): Promise<Stored<AgentRecord>>

/**
 * Issue a session for a subject a verified SAML assertion already named.
 * @param spaceId - space id.
 * @param nameId - verified subject.
 * @returns the login token.
 */
async admitSaml(spaceId: string, nameId: string): Promise<{ token: string principalId: string role: CredentialRecord['role'] name: string }>

/**
 * Create, rename, or remove members from a directory payload.
 * @param spaceId - space id.
 * @param users - directory rows.
 * @returns how many rows were applied.
 */
async applyDirectory(spaceId: string, users: readonly { externalId: string; displayName: string; active: boolean }[]): Promise<number>

/**
 * Keep the current head, append the caller's text, or copy that text to a new page.
 * @param conflictId - open conflict.
 * @param choice - one of the three outcomes.
 * @param authorId - author.
 * @returns the page that now holds the caller's text, or null when the head was kept.
 */
async resolveConflict(conflictId: string, choice: 'keep' | 'append' | 'copy', authorId: string): Promise<Stored<PageRecord> | null>

/**
 * Read a page for one actor. A missing page and a cross-space denial use the same sentence.
 * @param pageId - page id.
 * @param actorId - principal, or null for the host.
 * @param range - optional character range.
 * @returns the read result.
 */
readFor(pageId: string, actorId: string | null, range: { start: number; end: number } | null): ReadResult

/**
 * Record a disk digest. A dirty editor opens a conflict instead of appending.
 * @param pageId - mount-file page.
 * @param digest - sha256 of the bytes on disk.
 * @param byteSize - byte length.
 * @param dirty - whether the editor has text that is not in the head revision.
 * @returns `appended`, `unchanged`, or `conflict`.
 */
async observeDigest(pageId: string, digest: string, byteSize: number, dirty: boolean): Promise<'appended' | 'unchanged' | 'conflict'>

/**
 * Purge trash older than the retention period, preserving retained task-candidate, acceptance, and delivery evidence.
 * @param spaceId - space id.
 * @param now - comparison instant.
 * @param selection - optional subset of trashed items to permanently remove; a selection ignores the retention period.
 * @param retentionDays - days a page stays in the trash; the Host supplies its configured value.
 * @returns how many pages were purged.
 */
async sweepTrash(spaceId: string, now: string, selection?: { readonly pageId?: string }, retentionDays: number = DEFAULT_TRASH_RETENTION_DAYS): Promise<number>

/**
 * Whether a Space title is already used by a Space that has not been deleted. Archived Spaces keep their names.
 * @param title - candidate display title; case and outer whitespace are ignored.
 * @param exceptSpaceId - Space whose own title is not a conflict, for a rename.
 * @returns true when another Space uses the title.
 */
spaceNameTaken(title: string, exceptSpaceId?: string): boolean

/**
 * Count the people and agents who currently belong to a Space.
 * @param spaceId - containing Space.
 * @returns the number of active members.
 */
memberCount(spaceId: string): number

/**
 * List the active template pages the actor can read, so a client offers them when creating a page.
 * @param spaceId - containing Space.
 * @param actorId - reader whose page access applies.
 * @returns template pages, newest first.
 */
listTemplates(spaceId: string, actorId: string): readonly Stored<PageRecord>[]

/**
 * Re-point mount-file pages after a file or directory in a linked project was renamed or moved on disk.
 * @param spaceId - containing Space.
 * @param mountId - linked project the entry belongs to, or null for the Space's legacy mount.
 * @param from - old project-relative path of the entry.
 * @param to - new project-relative path of the entry.
 * @returns the number of pages whose path changed; a renamed directory also moves every page below it.
 */
async renameMountedPaths(spaceId: string, mountId: string | null, from: string, to: string): Promise<number>

/**
 * Attribute each block of a page to the principal whose revision last changed it, so a client can mark text an agent wrote.
 * @param pageId - prose page.
 * @param actorId - reader; the page must be readable by this principal.
 * @returns one entry per block of the head revision; empty for a page without blocks.
 */
pageBlockAuthors(pageId: string, actorId: string): readonly BlockAuthor[]

/**
 * Ask the people who can grant it for access to a page, a Session, or a file. The request names its target by id and
 * carries no title, and a requester who already has the access, or asks about something outside the Space, learns only
 * the refusal.
 * @param input - target (`pageId` is the id of the page, Session, or file), requester, wanted level and an optional note.
 * Sessions and files are asked for at `write`.
 * @returns the open request; asking again returns the same request.
 */
async requestPageAccess(input: { readonly spaceId: string readonly kind?: AccessTargetKind readonly pageId: string readonly requesterId: string readonly level: AccessRequestRecord['level'] readonly note?: string }): Promise<Stored<AccessRequestRecord>>

/**
 * Name the Sessions or files of a Space for access requests. The Sessions are known to the ledger itself; the owner
 * of another kind registers how to name its records.
 * @param kind - target kind the resolver serves.
 * @param title - returns the current title of a record of the Space, or undefined when it has none.
 * @returns a disposer that removes the resolver.
 */
registerAccessTarget(kind: 'file' | 'session', title: (spaceId: string, id: string) => string | undefined): () => void

/**
 * Whether an approved request lets an active member write one Session or file.
 * @param spaceId - containing Space.
 * @param kind - granted target kind.
 * @param targetId - Session or file id.
 * @param principalId - member.
 * @returns true while the grant stands.
 */
hasAccessGrant(spaceId: string, kind: 'session' | 'file', targetId: string, principalId: string): boolean

/**
 * One member's standing on one target, for the request control.
 * @param spaceId - containing Space.
 * @param kind - target kind.
 * @param targetId - page, Session, or file id.
 * @param principalId - member.
 * @returns whether the member only reads it, and whether their request is waiting.
 */
accessState(spaceId: string, kind: AccessTargetKind, targetId: string, principalId: string): { readonly viewOnly: boolean readonly pending: boolean }

/**
 * List every access request of a Space for a Host adapter that tells the people involved.
 * @param spaceId - containing Space.
 * @returns requests in every state, without titles.
 */
accessRequests(spaceId: string): readonly Stored<AccessRequestRecord>[]

/**
 * Name the target of a request for one reader.
 * @param spaceId - containing Space.
 * @param kind - target kind.
 * @param targetId - page, Session, or file id.
 * @param readerId - member the title is read for.
 * @returns the title, or undefined when the reader has no such target.
 */
accessTargetTitle(spaceId: string, kind: AccessTargetKind, targetId: string, readerId: string): string | undefined

/**
 * List the requests the actor may decide: open ones, and approved Session or file requests whose access can be taken
 * back. Each carries the title of its target, which only deciders see.
 * @param spaceId - containing Space.
 * @param actorId - human who owns or administers the Space, or administers the requested page.
 * @returns requests, oldest first.
 */
listAccessRequests(spaceId: string, actorId: string): readonly (Stored<AccessRequestRecord> & { readonly pageTitle: string })[]

/**
 * Approve or deny an open access request. Approval of a page request stores a page grant; approval of a Session or file
 * request is the grant. Denying an approved Session or file request takes that access back. No agent decides, and
 * nobody decides their own request.
 * @param input - request, deciding human, outcome and the level granted on approval (at most the requested one).
 * @returns the closed request.
 */
async decideAccessRequest(input: { readonly requestId: string readonly actorId: string readonly decision: 'approved' | 'denied' readonly level?: AccessRequestRecord['level'] }): Promise<Stored<AccessRequestRecord>>

/**
 * Withdraw the requester's own open request.
 * @param requestId - request to withdraw.
 * @param actorId - the requester.
 * @returns the withdrawn request.
 */
async withdrawAccessRequest(requestId: string, actorId: string): Promise<Stored<AccessRequestRecord>>

/**
 * List a page's public visitor comments for a Host adapter that already checked the reader may read the page.
 * @param pageId - commented page.
 * @returns comments, oldest first.
 */
publicComments(pageId: string): readonly PublicComment[]

/**
 * Delete a public visitor's comment. Any member who may comment on the page can, except a guest; no agent can.
 * @param commentId - public comment.
 * @param actorId - deleting person.
 * @returns the removed comment's page and time.
 */
async deletePublicComment(commentId: string, actorId: string): Promise<{ readonly pageId: string }>

/**
 * Transfer a task from its exact owner and revision with an atomic replay receipt.
 * Replays return without changing later ownership; mismatched keys and concurrent edits reject.
 * @param pageId - task whose agreement to update.
 * @param key - durable operation identity.
 * @param expectedRevision - original agreement revision.
 * @param from - expected current owner.
 * @param to - successor principal.
 * @param authorize - current write authorization, rechecked inside the serialized writer.
 * @param pageRevision - captured complete page revision; omitted compares only the agreement owner and revision.
 */
async handoffTask(pageId: string, key: string, expectedRevision: number, from: string, to: string, authorize: () => void, pageRevision?: string): Promise<void>

/**
 * Replace the task agreement. The task revision must match. Naming a new human owner posts them an assignment notice
 * unless they are the actor, and any owner change archives the previous owner's open assignment notice. A notice that
 * cannot be written is logged and does not fail the save.
 * @param pageId - task page.
 * @param expectedRevision - task revision the caller read.
 * @param patch - agreement fields.
 * @param authorize - optional current delegation checked inside the agreement writer.
 * @param actorId - who asked, when the caller knows; assigning to oneself posts no notice.
 * @returns the stored agreement.
 */
async saveTask(pageId: string, expectedRevision: number, patch: TaskAgreementPatch, authorize?: () => void, actorId?: string): Promise<TaskMetaRecord>

/**
 * Make one person or Agent the task assignee, or clear the assignment. The page assignee and the agreement owner change
 * in one write. The actor needs write access; the assignee must be an active non-guest human member who can read the
 * task, an active Agent of this Space that may own tasks, or an active agent of this Space from a registered
 * {@link SpaceAgentDirectory}. Assigning an agent grants it nothing. Tasks with an open run, awaiting review, closed, or owned
 * by a verification case keep their assignee. A draft assigned to a person is queued so they can start it. A new human
 * assignee receives an assignment notice unless they are the actor.
 * @param pageId - task page.
 * @param expectedRevision - task revision the caller read.
 * @param assigneePrincipalId - next assignee, or null for none.
 * @param actorId - authenticated principal making the change.
 * @param authorize - optional current delegation checked inside the writer.
 * @returns the stored agreement.
 */
async assignTask(pageId: string, expectedRevision: number, assigneePrincipalId: string | null, actorId: string, authorize?: () => void): Promise<TaskMetaRecord>

/**
 * Retain who changed a task. It runs after the change is stored, so a failure is logged and does not report the change
 * as failed.
 * @param spaceId - Space of the task.
 * @param actorId - authenticated principal that made the change.
 * @param action - stable activity code.
 * @param pageId - changed task.
 */
async recordTaskChange(spaceId: string, actorId: string, action: 'task-assigned' | 'task-agreement', pageId: string): Promise<void>

/**
 * Set the prefix of the task keys issued from now on. Issued keys keep their prefix.
 * @param spaceId - Space to configure.
 * @param prefix - 2 to 8 uppercase letters or digits, starting with a letter.
 * @param actorId - Space owner or admin.
 * @returns the stored Space.
 */
async setTaskKeyPrefix(spaceId: string, prefix: string, actorId: string): Promise<Stored<SpaceRecord>>

/**
 * Migrate databases that hold tasks created before the standard properties existed: each gets the Estimate and
 * Start columns. Running it again changes nothing.
 * @param spaceId - Space to migrate, or every Space when omitted.
 * @returns how many databases received columns.
 */
async backfillStandardTaskProperties(spaceId?: string): Promise<number>

/**
 * Convert legacy Space agent records to residents through the registered directory that creates agents. A record
 * converts once: the creation request id derives from the record id, so a retry after a crash returns the same
 * resident, and a `legacy-agent:<id>` receipt marks the conversion. The record and its page remain stored, archived
 * so the Space lists the resident only.
 * @param spaceId - Space to convert, or every Space when omitted.
 * @returns the ids of the records converted by this call.
 * @throws SpaceStateError `forbidden` when no registered directory creates agents.
 */
async migrateLegacyAgents(spaceId?: string): Promise<string[]>

/**
 * Issue keys to tasks created before keys existed, oldest first.
 * @param spaceId - Space to backfill.
 * @param actorId - Space owner or admin.
 * @returns how many tasks received a key.
 */
async assignMissingTaskKeys(spaceId: string, actorId: string): Promise<number>

/**
 * Find a task by its key.
 * @param spaceId - Space to search.
 * @param key - task key such as `CAN-142`.
 * @param actorId - reader; a task the reader cannot read is not found.
 * @returns the task id, or undefined.
 */
findTaskByKey(spaceId: string, key: string, actorId: string): string | undefined

/**
 * Refuse members below the Space's project role (`member` unless the Space raised it) and guests.
 * @param spaceId - Space the project belongs to.
 * @param actorId - principal creating or changing a project.
 */
assertMayAuthorProjects(spaceId: string, actorId: string): void

/**
 * Add or update one option of a select column, such as a task label with its color.
 * @param input - database, displayed schema revision, column, option and its name and color.
 * @returns the option id and the new schema revision.
 */
savePropertyOption(input: PropertyOptionSaveRequest): Promise<PropertyOptionResult>

/**
 * Merge one option into another: rows and saved views that name the first now name the second, and the first is removed.
 * @param input - database, displayed schema revision, column, and the two options.
 * @returns the new schema revision and how many values and views changed.
 */
mergePropertyOption(input: PropertyOptionMergeRequest): Promise<PropertyOptionResult>

/**
 * Delete one option: rows lose it and saved view clauses naming it are dropped.
 * @param input - database, displayed schema revision, column, and option.
 * @returns the new schema revision and how many values and views changed.
 */
removePropertyOption(input: PropertyOptionRemoveRequest): Promise<PropertyOptionResult>

/**
 * Set the option ids of one row for a select column in the canonical stored form.
 * @param pageId - row page.
 * @param propertyId - select or multi-select column.
 * @param optionIds - chosen option ids; every id must exist on the column.
 * @param actorId - principal writing the value.
 * @param expectedText - displayed stored value, or null when none was stored.
 * @returns the stored outcome.
 */
async setPropertyOptions(pageId: string, propertyId: string, optionIds: readonly string[], actorId: string, expectedText: string | null): Promise<PropertyValueResult>

/**
 * Read a task's activity: audit rows, attempts, and comments, newest first.
 * @param request - task, reader, page size, and the last id of the previous page.
 * @returns one page of the merged activity.
 */
taskActivity( request: { readonly taskId: string; readonly actorId: string; readonly limit: number; readonly cursor: string | null }, ): TaskActivityPage

/**
 * Read the outcome facts of a task's latest attempt: changed lines per output page and a check-report summary.
 * Each output is compared with the revision its attempt pinned as input, or with the revision before it.
 * @param taskId - task.
 * @param actorId - reader; outputs the reader cannot read at the exact revision are omitted.
 * @returns the facts; a task without an attempt has no outputs and an empty summary.
 */
taskOutcomeFacts(taskId: string, actorId: string): TaskOutcomeFacts

/**
 * Stop a task's open attempt without cancelling the task. The attempt ends as failed with code `stopped`.
 * With `rework`, the task also moves to rework and the note is carried to the next attempt.
 * The caller stops the attempt's Session; this method changes only the ledger.
 * @param request - task, actor, and the optional rework note.
 * @param authorize - optional current delegation check.
 * @returns the ended attempt and the task after the change.
 */
async stopAttempt(request: StopAttemptRequest, authorize?: () => void): Promise<{ run: Stored<RunRecord>; page: Stored<PageRecord> }>

/**
 * Apply one operation to several tasks. Every task has its own receipt (`requestId:taskId`), so a retry replays
 * finished tasks and one refusal never stops the others.
 * @param request - Space, actor, retry identity, operation, and task ids.
 * @returns one result per distinct task id, in request order.
 */
async bulkTasks(request: BulkTaskRequest): Promise<BulkTaskResult>

/**
 * Reserve one control against the displayed attempt revision before an external runtime side effect.
 * The caller retains its durable command receipt when the external outcome is unknown.
 * @param runId - existing native attempt.
 * @param preconditions - displayed revision and live delegated authority checked inside the run queue.
 * @returns the attempt with its control revision advanced.
 */
async reserveRunControl(runId: string, preconditions: RunWritePreconditions): Promise<Stored<RunRecord>>

/**
 * Register existing immutable content revisions as candidate artifacts in one run record update.
 * All candidates and their source digests are validated before publication; acceptance stays independent.
 * @param runId - existing native attempt.
 * @param actorId - principal with current task-write and source-revision read permission.
 * @param items - exact retained revisions and explicit provider versions.
 * @param preconditions - optional run revision and live delegation checked inside the run queue.
 * @returns the updated run with a higher revision, or the unchanged run when every candidate already exists.
 */
async registerRunArtifacts(runId: string, actorId: string, items: readonly RunArtifactInput[], preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>>

/**
 * Validate candidate registration before a command reserves any side effects; the writer repeats these checks.
 * @param runId - existing attempt receiving candidate revisions.
 * @param actorId - current task writer and source reader.
 * @param items - exact retained candidate sources and evidence.
 */
validateRunArtifacts(runId: string, actorId: string, items: readonly RunArtifactInput[]): void

/**
 * Append a revision id produced by a run.
 * @param runId - run id.
 * @param revisionId - revision the run wrote.
 * @returns the stored run.
 */
async appendOutput(runId: string, revisionId: string): Promise<Stored<RunRecord>>

/**
 * Move a run between phases and store the stage label and failure.
 * @param runId - run id.
 * @param phase - next phase.
 * @param label - text shown in the collaboration strip.
 * @param failure - required when the phase is failed.
 * @param preconditions - optional displayed run revision and live authority checked after serialization.
 * @returns the stored run.
 */
async setRunPhase(runId: string, phase: RunRecord['phase'], label: string | null, failure: { code: string message: string } | null, preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>>

/**
 * Point a run at the session-log sequences written for it.
 * @param runId - run id.
 * @param from - first sequence.
 * @param to - last sequence.
 * @returns the stored run.
 */
async pinSessionRange(runId: string, from: number, to: number): Promise<Stored<RunRecord>>

/**
 * Add a database column using the displayed schema revision.
 * @param pageId - database page.
 * @param name - property name.
 * @param type - property type.
 * @param actorId - principal editing the schema.
 * @param expectedRevision - displayed database schema revision.
 * @param previewId - reviewed operation, or null to request confirmation.
 * @returns the stored database or pending preview.
 */
async addProperty(pageId: string, name: string, type: DatabaseRecord['properties'][number]['type'], actorId: string, expectedRevision: number, previewId: string | null = null): Promise<{ database: DatabaseRecord | null; previewId: string | null }>

/**
 * Attach the session created for a run.
 * @param runId - run id.
 * @param sessionId - session id.
 * @returns the stored run.
 */
async attachRunSession(runId: string, sessionId: string): Promise<Stored<RunRecord>>

/**
 * Recompute permission-filtered statistics while retaining the recorded provider usage.
 * @param spaceId - space id.
 * @param viewerPrincipalId - viewer. `owner` sees every task.
 * @param now - comparison instant for overdue tasks.
 * @returns the projection.
 */
async statsFor(spaceId: string, viewerPrincipalId: string, now: string): Promise<SpaceStats>

/**
 * Record provider usage. A missing field stays unknown.
 * @param spaceId - space id.
 * @param viewerPrincipalId - viewer the cache belongs to.
 * @param usage - calls, tokens, and cost. Null keeps that field unknown.
 */
async recordUsage(spaceId: string, viewerPrincipalId: string, usage: { calls: number | null tokens: number | null cost: number | null }): Promise<void>

/**
 * Change agent availability and notify space observers after the status is durable. Archived agents cannot own new runs.
 * @param agentId - agent id.
 * @param status - next status.
 * @returns the stored agent.
 */
async setAgentStatus(agentId: string, status: AgentRecord['status']): Promise<Stored<AgentRecord>>

/**
 * Bind an account id on a principal. This does not read an account directory.
 * @param principalId - principal id.
 * @param displayName - display name.
 * @param accountId - account id.
 * @returns the stored principal.
 */
async bindAccount(principalId: string, displayName: string, accountId: string): Promise<PrincipalRecord & { id: string }>

/**
 * Search inside an agent's work set. Roots limit the hits.
 * @param agentId - agent id.
 * @param query - substring.
 * @returns hits the work set allows.
 */
searchForAgent(agentId: string, query: string): { pageId: string; title: string }[]

/**
 * Require the requested page action, including inherited grants and active membership.
 * A revision pin permits reads of that revision only and never grants mutation rights.
 * @param pageId - page to access.
 * @param actorId - principal, or `owner` for the trusted host.
 * @param action - required permission.
 * @param revisionId - exact revision being read; omitted means the current head.
 */
assertPageAction(pageId: string, actorId: string, action: GrantAction, revisionId?: string): void

/**
 * Resolve one readable revision without replacing a fixed grant with the page head.
 * Missing pages, removed members, and denied revisions return undefined.
 * @param pageId - page to read.
 * @param actorId - principal, or null for the trusted host.
 * @param preferredRevisionId - exact revision required by a citation or run pin.
 * @returns the authorized revision, or undefined.
 */
resolveReadableRevision(pageId: string, actorId: string | null, preferredRevisionId?: string): Stored<RevisionRecord> | undefined

/**
 * Reject an open preview belonging to the caller without performing its operation.
 * @param spaceId - containing space.
 * @param previewId - preview being declined.
 * @param actorId - principal who requested the preview.
 */
async rejectPreview(spaceId: string, previewId: string, actorId: string): Promise<void>

/**
 * Check a mutation and bind confirmation to its exact payload and current metadata.
 * @param input - operation, authorizer, expected head, payload, and prior preview.
 * @returns a new preview id, or null when the caller may commit using the same expected head.
 */
async previewOperation(input: { pageId: string op: 'edit' | 'move' | 'restore' actorId: string expectedHeadId: string payload: PreviewRecord['payload'] previewId: string | null }): Promise<string | null>
```

Types: [AccessTargetKind](../../packages/workspace/space/README.md#documents-and-access-requests) · [ActivityOrigin](../../packages/workspace/space/README.md#activity-origin) · [ActivityOriginAccess](../../packages/workspace/space/README.md#activity-origin) · [CredentialRecord](credentials.md) · [EnsureVerificationCase](../../packages/workspace/space/README.md#access-and-durable-writes) · [LegacyVerificationMapping](../../packages/workspace/space/README.md#access-and-durable-writes) · [NavigationExclusion](../../packages/workspace/space/README.md#access-and-durable-writes) · [PageRevisionsPage](../../packages/api/space-controller/README.md#page-revision-results) · [PublicComment](../../packages/workspace/space/README.md#documents-and-access-requests) · [ReferenceOwner](../../packages/workspace/space/README.md#access-and-durable-writes) · [ReferenceQuery](../../packages/workspace/space/README.md#access-and-durable-writes) · [ReferenceRelationRecord](../../packages/workspace/space/README.md#access-and-durable-writes) · [ReferenceSourceGroup](../../packages/workspace/space/README.md#access-and-durable-writes) · [ReferenceView](../../packages/workspace/space/README.md#access-and-durable-writes) · [RunAdmissionOptions](../../packages/workspace/space/README.md#access-and-durable-writes) · [SpaceAgentDirectory](../../packages/workspace/space/README.md#access-and-durable-writes) · [SpaceDirectoryAgent](../../packages/workspace/space/README.md#access-and-durable-writes) · [SpaceDirectoryRunHost](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceCandidate](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceCandidateAdoption](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceCandidateId](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceCandidateSelection](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceInputBinding](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceRead](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceReadId](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskEvidenceReadRequest](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskOutputHistoryPage](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskOutputView](../../packages/workspace/space/README.md#access-and-durable-writes) · [TaskWorkingCopyDrift](../../packages/workspace/space/README.md#access-and-durable-writes) · [TeamActivityPage](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamDispatchRecord](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamMessageRequest](../../packages/api/space-controller/README.md#teams-requests-and-results) · [VerificationAttachmentId](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationAttachmentRecord](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationAttemptId](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationCaseId](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationCaseRecord](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationHistory](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationProducerAdmission](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationTargetId](../../packages/workspace/space/README.md#access-and-durable-writes) · [VerificationTargetView](../../packages/workspace/space/README.md#access-and-durable-writes)

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="ctxspaceroot--spacerootservice"></a>

### `ctx.spaceRoot` — `SpaceRootService`

Authoritative Space root resolver and filesystem synchronization service (`ctx.spaceRoot`). Eliminates split-brain directory fallbacks across knowledge, work, fs, and shell plugins by maintaining one canonical root per Space and broadcasting debounced `space-fs/touched` events for external and tool-driven mutations.

```ts cordis-catalog
/**
 * Provide this instance on `ctx.spaceRoot` and return the Cordis disposer.
 * @returns disposer registered in a `ctx.effect` scope.
 */
ctxProvide(): () => void

/**
 * Attach filesystem and session observation listeners (`fs/observed`, `tools/result`, `space/changed`,
 * `session/created`, `agent/created`), hydrate persisted session-to-Space bindings, and return the disposer.
 * @returns async disposer closing all watchers, timers, event subscriptions, and the companion storage domain.
 */
start(): () => Promise<void>

/**
 * Bind a Session to an owning Space in the in-memory ledger and persist it in the `space_session_scope`
 * companion storage domain when `ctx.storageDomain` is mounted. Idempotent when already bound to the same Space.
 * @param spaceId - owning Space identifier.
 * @param sessionId - Session identifier to bind.
 * @returns resolves once any durable write finishes.
 */
async bindSession(spaceId: string, sessionId: string): Promise<void>

/**
 * Record the member whose request created a Session. The first record stays.
 * @param spaceId - owning Space identifier.
 * @param sessionId - the created Session.
 * @param principalId - the member who asked for it.
 * @returns resolves once any durable write finishes.
 */
async noteSessionStarter(spaceId: string, sessionId: string, principalId: string): Promise<void>

/**
 * Look up the member whose request created a Session.
 * @param sessionId - Session identifier.
 * @returns that member's principal id, or undefined for a Session started on the Host itself.
 */
starterOfSession(sessionId: string): string | undefined

/**
 * Look up the Space bound to a Session synchronously from the ledger cache.
 * @param sessionId - Session identifier.
 * @returns owning Space identifier, or undefined when unbound.
 */
spaceOfSession(sessionId: string): string | undefined

/**
 * List all Session identifiers currently bound to one Space.
 * @param spaceId - Space identifier.
 * @returns immutable list of Session identifiers bound to `spaceId`.
 */
sessionsOfSpace(spaceId: string): readonly string[]

/**
 * Snapshot every Space-to-Sessions binding across all Spaces.
 * @returns map from Space identifier to its bound Session identifiers.
 */
allSessionSpaces(): Readonly<Record<string, readonly string[]>>

/**
 * Whether the host mounts a full `WorkspaceRegistry` capable of durable auto-mounting.
 * @returns true when `ctx.workspaceRegistry.create` is available.
 */
canAutoMount(): boolean

/**
 * Inspect a Space's currently bound root directory without creating directories or mutating mounts.
 * @param spaceId - Space identifier.
 * @returns resolved root information, or undefined when the Space has no mounted or ensured root.
 */
peek(spaceId: string): ResolvedSpaceRoot | undefined

/**
 * Synchronously resolve a Space's root directory.
 * Returns the mounted or ensured root when available; optionally creates the deterministic fallback directory under
 * `$ORSUS_HOME/workspaces/<spaceId>` when `createIfMissing` is true.
 * @param spaceId - Space identifier.
 * @param options - optional fallback creation flag.
 * @returns canonical absolute directory path, or undefined when unmounted and `createIfMissing` is not set.
 */
resolveDirSync(spaceId: string, options: ResolveSpaceDirSyncOptions = {}): string | undefined

/**
 * Ensure a Space has a real host directory on disk and, whenever `ctx.workspaceRegistry` supports creation,
 * durably register and mount that directory onto the Space. Concurrent calls for the same Space serialize.
 * @param spaceId - Space identifier.
 * @returns canonical Space root binding.
 */
ensure(spaceId: string): Promise<ResolvedSpaceRoot>

/**
 * Emit an immediate `space-fs/touched` notification for a Space when its root directory is known.
 * @param spaceId - Space identifier.
 * @param paths - Space-root-relative paths touched, or empty for a full sync.
 * @param source - origin label for diagnostics.
 */
notifyTouched( spaceId: string, paths: readonly string[] = [], source: SpaceFsTouchedEvent['source'] = 'manual', ): void

/**
 * Map an absolute host filesystem path back to its owning Space root, if any Space mounts or owns a parent directory.
 * @param absPath - absolute host path.
 * @param platform - host platform rules to apply; defaults to `process.platform`.
 * @returns Space match with posix-normalized relative path, or undefined if outside all Space roots.
 */
locatePath(absPath: string, platform: NodeJS.Platform = process.platform): SpaceRootPathMatch | undefined
```

Source: [`packages/workspace/space/src/space-root.ts`](../../packages/workspace/space/src/space-root.ts)

<a id="ctxteamcontroller--teamcontroller"></a>

### `ctx.teamController` — `TeamController`

Owns member projections and committed message dispatch; reads never start execution.

```ts cordis-catalog
/**
 * Read actual people, AI members, tasks, and activity in the currently authorized space.
 * @param request - space and authenticated product person selected by the local owner.
 * @returns overview with bounded group and activity pages.
 */
@Remote('overview') overview(request: { readonly spaceId: string; readonly actorId: string }): TeamOverview

/**
 * Continue one deterministically ordered task group after current access filtering.
 * @param request - group, optional member, search, and last returned task id.
 * @returns bounded task page.
 */
@Remote('tasks') tasks(request: { readonly spaceId: string readonly actorId: string readonly group: TeamTaskGroup readonly memberId?: string readonly query?: string readonly cursor?: string | null }): TeamTaskPage

/**
 * Read one current task, including manual action permissions, outside initial group pages.
 * @param request - authorized space, person, and task identity.
 * @returns the readable task or null when it is unavailable.
 */
@Remote('task') task(request: { readonly spaceId: string; readonly actorId: string; readonly pageId: string }): { task: TeamTask | null }

/**
 * Start, submit, or independently accept an explicitly assigned human task.
 * @param request - task, acting person, action, and required submission or acceptance note.
 * @returns the saved task identity after durable state and activity writes.
 */
@Remote('humanTask') async humanTask(request: { readonly pageId: string; readonly actorId: string; readonly action: 'start' | 'submit' | 'accept'; readonly note?: string }): Promise<{ pageId: string }>

/**
 * Search canceled and accepted history without placing it in the four default work groups.
 * @param request - current space, optional member/status/search, and last returned task id.
 * @returns historical task page with group history and original task statuses.
 */
@Remote('history') history(request: { readonly spaceId: string readonly actorId: string readonly memberId?: string readonly status?: 'done' | 'cancelled' readonly query?: string readonly cursor?: string | null }): TeamTaskPage

/**
 * Read the global or member activity log without exposing currently inaccessible targets.
 * @param request - current space, viewer, optional member, and last returned activity id.
 * @returns bounded durable activity page.
 */
@Remote('activity') activity(request: { readonly spaceId: string readonly actorId: string readonly memberId?: string readonly cursor?: string | null }): TeamActivityPage

/**
 * Undo one recorded operation by running its stored inverse. A target that changed since refuses with
 * `activity/changed-since`; reusing `requestId` after a lost response returns the first result.
 * @param request - current space, undoing person, activity row, and caller-minted request identity.
 * @returns the reversed row and the row that records the undo.
 */
@Remote('undoActivity') async undoActivity(request: { readonly spaceId: string readonly actorId: string readonly activityId: string readonly requestId: string }): Promise<{ readonly activityId: string; readonly undoActivityId: string }>

/**
 * Save fields on an existing person, retaining their people-directory identity.
 * @param request - existing member, fields to update, and the optional loaded role description.
 * @returns the member id after a durable save.
 */
@Remote('saveHuman') async saveHuman(request: { readonly spaceId: string readonly actorId: string readonly principalId: string readonly responsibility?: string readonly roleDescription?: string readonly expectedRoleDescription?: string readonly collaboratorIds?: readonly string[] readonly displayName?: string readonly avatar?: AgentRecord['avatar'] }): Promise<{ principalId: string }>

/**
 * Commit Send exactly once: humans receive a queued task, AI members receive a native run.
 * A failed or interrupted receipt is returned on replay and never silently starts another run.
 * @param request - stable request identity and original message payload.
 * @returns durable task/run receipt; sent means admission, never completion or human acceptance.
 */
@Remote('sendMessage') async sendMessage(request: TeamMessageRequest): Promise<TeamDispatchRecord & { id: string }>

/**
 * Dispatch a message already authorized by a live AI work set.
 * @param request - authorizing person and exact current context subset.
 * @param fromPrincipalId - originating AI member for delegation; its live work set caps the new task.
 * @returns durable send receipt.
 */
async dispatch(request: TeamMessageRequest, fromPrincipalId?: string): Promise<TeamDispatchRecord & { id: string }>
```

Types: [TeamActivityPage](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamDispatchRecord](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamMessageRequest](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamOverview](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamTask](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamTaskGroup](../../packages/api/space-controller/README.md#teams-requests-and-results) · [TeamTaskPage](../../packages/api/space-controller/README.md#teams-requests-and-results)

Source: [`packages/api/space-controller/src/team.ts`](../../packages/api/space-controller/src/team.ts)

<a id="ctxterminalcontroller--terminalcontroller"></a>

### `ctx.terminalController` — `TerminalController`

Typed Remote control of transient Session-owned terminal processes.

```ts cordis-catalog
/**
 * Read the Session's current directory and terminal limits without filesystem validation or shell lookup.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns the logged current directory and terminal limits; retained terminals keep their own process directories.
 */
@Remote environment(agent: Agent, signal: AbortSignal): TerminalEnvironment

/**
 * Discover installed shells in the Session's execution environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns verified profiles, with the configured or system default first.
 */
@Remote shells(agent: Agent, signal: AbortSignal): Promise<TerminalShell[]>

/**
 * List retained terminals without resolving or activating an Agent.
 * @param sessionId - displayed Session identity, including offline history.
 * @returns terminals retained for this Host lifetime.
 */
@Remote list(sessionId: SessionId): WebTerminalInfo[]

/**
 * Allocate a user shell once for a caller-generated identity, without Agent sandbox or approval restrictions.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - initial dimensions and idempotency identity.
 * @param signal - allocation cancellation; committed terminals survive disconnection.
 * @returns the existing or newly committed terminal.
 */
@Remote async create(agent: Agent, request: TerminalCreateRequest, signal: AbortSignal): Promise<WebTerminalInfo>

/**
 * Retain an existing terminal for a window without activating its Agent or taking input control.
 * @param sessionId - owning Session identity, including an inactive saved layout.
 * @param id - retained Host terminal identity.
 * @param signal - physical Remote stream cancellation.
 * @returns a hold acknowledgement followed by an open lifetime stream.
 */
@Remote({ mode: 'stream' }) retain(sessionId: SessionId, id: WebTerminalId, signal: AbortSignal): AsyncIterable<TerminalRetentionFrame>

/**
 * Attach terminal input and output to one physical Remote stream.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param signal - attachment cancellation; the process remains alive and input is never replayed.
 * @returns screen recovery, output, writable state and provider-acceptance acknowledgements.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, id: WebTerminalId, signal: AbortSignal): RemoteStream<TerminalFrame, TerminalInput>

/**
 * Rename a terminal without changing its shell.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param title - nonempty display title, at most 120 characters.
 */
@Remote rename(agent: Agent, id: WebTerminalId, title: string): void

/**
 * Close an identity to future creation and kill its process range; repeated closes succeed.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @returns after provider cleanup succeeds. A failure retains the terminal for retry.
 */
@Remote async close(agent: Agent, id: WebTerminalId): Promise<void>
```

Types: [Agent](core.md) · [RemoteStream](typert.md) · [SessionId](core.md)

Source: [`packages/api/terminal-controller/src/index.ts`](../../packages/api/terminal-controller/src/index.ts)

<a id="ctxwechatfeedonboarding--wechatfeedonboarding"></a>

### `ctx.wechatFeedOnboarding` — `WechatFeedOnboarding`

Bundled provider's host-only management. The implementation owns OS discovery, grants and configuration transactions.

```ts cordis-catalog
/** Discover fixed-location OS accounts without accepting caller-supplied paths.
 * @param signal - Cancellation of account discovery.
 * @returns Safe candidates, current verified selection, or an actionable unavailable state.
 */
discover(signal: AbortSignal): Promise<WechatSetupState>

/** Verify supported authorization, then persist the selected article source without disabling other captures or clearing grants.
 * @param candidate - Opaque identifier from current discovery.
 * @param signal - Cancellation before the configuration commit; a committed selection is retained.
 * @returns Connected only with a matching runtime key; failures preserve settings before commit or report configured-not-connected.
 */
connect(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState>
```

Types: [WechatSetupCandidateId](workspace.md#native-feed-authorization) · [WechatSetupState](workspace.md#native-feed-authorization)

Source: [`packages/workspace/feed-collector/src/wechat-onboarding-types.ts`](../../packages/workspace/feed-collector/src/wechat-onboarding-types.ts)

<a id="ctxwechatmessagefeedprovider--wechatmessagefeedprovider"></a>

### `ctx.wechatMessageFeedProvider` — `WechatMessageFeedProvider`

The provider selects a single currently authorized local WeChat source.

```ts cordis-catalog
/**
 * Check whether the active native runtime can query delivered articles.
 * @returns Whether the native reader and an unambiguous source selection are present.
 */
available(): boolean

/**
 * Resolve the current source and grants for retained-snapshot access.
 * @param signal - cancellation for this scope check.
 * @returns an opaque account key, or null if article capture is unavailable.
 */
accountKey(signal: AbortSignal): Promise<string | null>

/**
 * Read the newest received articles in the current scope.
 * @param limit - maximum number of articles to read.
 * @param signal - cancellation for this collection.
 * @param accountKey - expected source and grants from the collector's authorization check.
 * @returns received article metadata, or undefined if the source is unavailable or its scope changed.
 */
read(limit: number, signal: AbortSignal, accountKey: string): Promise<ParsedFeedItem[] | undefined>

/**
 * Read recent delivered articles from one publisher within the same authorized source.
 * @param publisher - Exact WeChat publisher identifier, not its display name.
 * @param limit - Maximum number of articles to read.
 * @param signal - Cancellation for this collection.
 * @param accountKey - Expected source and grants from the collector's authorization check.
 * @returns Matching received articles, or undefined if the source is unavailable or its scope changed.
 */
readPublisher?(publisher: WechatPublisherId, limit: number, signal: AbortSignal, accountKey: string): Promise<ParsedFeedItem[] | undefined>
```

Types: [ParsedFeedItem](../../packages/workspace/feed-collector/README.md#use-this-package) · [WechatPublisherId](../../packages/workspace/feed-collector/README.md#use-this-package)

Source: [`packages/workspace/feed-collector/src/wechat-message-provider.ts`](../../packages/workspace/feed-collector/src/wechat-message-provider.ts)

<a id="ctxworkspacecontroller--workspacecontroller"></a>

### `ctx.workspaceController` — `WorkspaceController`

Host service backing the generated `ctx.remote.workspace` namespace.

```ts cordis-catalog
/**
 * Create or idempotently resolve one Workspace over an existing directory.
 * @param request - directory path to register.
 * @returns the Workspace and whether this call created it.
 */
@Remote('create') async create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue>

/**
 * Initialize or reuse the default Workspace during first-use startup. The
 * directory name is fixed, so the Host never renames or relocates an
 * existing default; its initial title is that same name, which browser
 * consumers label in the reader's language.
 * @param signal - caller lifetime; cancels native directory lookup.
 * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
 */
@Remote('initializeDefault') async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined>

/**
 * Read the git status of one Workspace directory for the Session workspace line.
 * @param request - Workspace to read.
 * @param signal - caller lifetime; requests for one directory share a git command, which ends once all of them abort.
 * @returns branch, upstream distance, and change counts, or `repository: false` outside a git work tree.
 */
@Remote('gitStatus') gitStatus(request: WorkspaceGitStatusRequest, signal: AbortSignal): Promise<WorkspaceGitStatusValue>

/**
 * Rename one Workspace to a unique non-blank title.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Remove one Workspace registration while retaining files and Sessions.
 * @param request - Workspace identity to remove.
 * @returns deletion confirmation.
 */
@Remote('delete') delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue>

/**
 * Move one Workspace within the registry display order.
 * @param request - moved Workspace and optional anchor.
 * @returns the complete resulting Workspace order.
 */
@Remote('insertBefore') insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue>

/**
 * Move one accounted Session within a Workspace.
 * @param request - Workspace, Session, and optional anchor identities.
 * @returns the updated Workspace projection.
 */
@Remote('insertSessionBefore') insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue>

/**
 * Hide one known Session from Workspace grouping surfaces.
 * @param request - Session identity to archive.
 * @returns the complete resulting archive set.
 */
@Remote('archiveSession') archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Restore one archived Session to Workspace grouping surfaces.
 * @param request - Session identity to unarchive.
 * @returns the complete resulting archive set.
 */
@Remote('unarchiveSession') unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Remove one Session from active Workspace surfaces, unpinning it and stopping
 * running activity when requested.
 * @param request - Session identity to delete.
 * @returns the deleted Session id and resulting archive set.
 */
@Remote('deleteSession') deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue>

/**
 * Surface one known unarchived Session ahead of unpinned Sessions.
 * @param request - Session identity to pin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('pinSession') pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue>

/**
 * Remove one Session's pin without changing its saved Session order.
 * @param request - Session identity to unpin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('unpinSession') unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue>

/**
 * Stream a complete Workspace baseline followed by ordered increments. A
 * non-owner receives only the Workspaces and Sessions `allows()` admits.
 * When a delivered Workspace is no longer admitted at its next change or
 * the next order change, the stream sends a `replace` frame with the
 * complete filtered state instead of a `remove`, because a Client never
 * resurrects a removed Workspace; a `remove` frame reports a deletion and
 * reaches only a Client that received that Workspace.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads, directory observations, and sandbox-enforced CRUD over the active filesystem.

```ts cordis-catalog
/**
 * Read one page of lines from a UTF-8 file readable by the Session's active filesystem backend.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param range - the line window and optional session override; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, path: string, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path, absolute or workspace-relative; relative to the base file's directory when provided.
 * @param options - optional base file, range, and session override; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceFileStat>

/**
 * List the direct children of one directory inside the Session's workspace.
 * Remote locations answer from `ctx.workspaceLocationResolver.listDirectory` when mounted,
 * returning kept memory listings immediately and passing through `stale`, `fetchedAt`, and `offline`.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - workspace path, absolute or relative to the workspace root.
 * @param options - optional `{ fresh?: boolean }` flag bypassing kept listings when `fresh === true`.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceListDirectoryOptions | undefined, signal: AbortSignal, ): Promise<WorkspaceDirectoryListing>

/**
 * Watch one file or a directory's direct entries in the Session's active filesystem.
 * Files use the backend's read authority; directories remain workspace-scoped.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path; the Host determines its type and confines directories to the workspace.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable or a directory is outside the workspace.
 */
@Remote({ mode: 'stream' }) async *changes(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame>

/**
 * Create or replace a UTF-8 text file inside the Session's workspace under the active sandbox policy.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target file path inside the workspace.
 * @param content - complete UTF-8 file text.
 * @param options - optional version guard, create-only flag, and session override.
 * @param signal - caller cancellation.
 * @returns file identity, freshness version, byte size, and create/update operation tag.
 */
@Remote async writeFile( workspaceFileScope: WorkspaceFileScope, path: string, content: string, options: WorkspaceWriteFileOptions, signal: AbortSignal, ): Promise<WorkspaceWriteFileResult>

/**
 * Create a directory inside the Session's workspace under the active sandbox policy.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - directory path inside the workspace.
 * @param options - optional recursion flag (default `true`) and session override.
 * @param signal - caller cancellation.
 * @returns canonical absolute path and workspace-relative path of the created directory.
 */
@Remote async createDirectory( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceCreateDirectoryOptions, signal: AbortSignal, ): Promise<WorkspaceCreateDirectoryResult>

/**
 * Rename or move an entry within the Session's workspace under the active sandbox policy.
 * Both source and destination paths must remain strictly inside the workspace root. An existing destination other
 * than the source under another letter case is refused with `workspace-file/already-exists`.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param fromPath - existing source path inside the workspace.
 * @param toPath - destination path inside the workspace.
 * @param options - optional session override.
 * @param signal - caller cancellation.
 * @returns canonical source/destination paths and the workspace-relative destination path.
 */
@Remote async renameEntry( workspaceFileScope: WorkspaceFileScope, fromPath: string, toPath: string, options: WorkspaceRenameEntryOptions, signal: AbortSignal, ): Promise<WorkspaceRenameEntryResult>

/**
 * Delete a file or directory inside the Session's workspace under the active sandbox policy.
 * Refuses deleting the workspace root itself or any path resolving outside the workspace.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target entry path inside the workspace.
 * @param options - optional recursive directory removal flag and session override.
 * @param signal - caller cancellation.
 * @returns canonical absolute path and deletion flag.
 */
@Remote async deleteEntry( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceDeleteEntryOptions, signal: AbortSignal, ): Promise<WorkspaceDeleteEntryResult>

/**
 * Upload binary bytes (base64-encoded over the Typert wire) into a file inside the Session's workspace.
 * Enforces the configured `maxFileBytes` cap, sandbox policy, and workspace containment. An existing file is refused
 * with `workspace-file/already-exists` unless the payload says to replace it.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - destination file path inside the workspace.
 * @param payload - base64-encoded bytes, optional replace consent, and optional session override.
 * @param signal - caller cancellation.
 * @returns file stat, create/update tag, and exact written byte count.
 */
@Remote async uploadBytes( workspaceFileScope: WorkspaceFileScope, path: string, payload: WorkspaceUploadBytesPayload, signal: AbortSignal, ): Promise<WorkspaceUploadBytesResult>

/**
 * Download raw bytes of a workspace-confined regular file under `maxFileBytes` (or a bounded byte range).
 * Unlike preview `readBytes`, this endpoint strictly enforces workspace containment.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - regular file path inside the workspace.
 * @param options - optional byte window and session override.
 * @param signal - caller cancellation.
 * @returns native file bytes with stat metadata, byte offset, and EOF marker.
 */
@Remote async downloadBytes( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceDownloadBytesOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>
```

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, builds one canonical-cwd header index, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
/**
 * Create or reuse a workspace for a directory, returning whether this call newly created the record.
 * For Host workspaces, the fully qualified path is canonicalized through `fs.realpath` and verified as a directory;
 * for non-Host workspaces (`ssh` or `environment`), validation checks path syntax synchronously without waiting for
 * a remote connection, and availability is inspected lazily through `workspace.status()`.
 * @param path - Directory to own, in a fully qualified path spelling for `location`.
 * @param title - Display title used only when a new record is created.
 * @param location - Execution location owning the directory (defaults to host).
 * @returns the existing or newly durable workspace and whether this call created it.
 */
async createOrResolve( path: string, title?: string, location: WorkspaceLocation = DEFAULT_HOST_LOCATION, ): Promise<{ readonly workspace: Workspace; readonly created: boolean }>

/**
 * Create or reuse a workspace for a directory. For Host locations, the fully qualified
 * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
 * non-directory Host path rejects. For remote locations (`ssh` or `environment`),
 * fully qualified POSIX path syntax is validated synchronously without blocking on network I/O.
 * Repeated calls for the same `(location, canonicalPath)` pair return the existing entity without changing its title.
 * A newly created workspace is prepended to the durable registry order.
 * Different canonical paths may share a display title.
 * @param path - Directory to own, in a fully qualified path spelling for `location`.
 * @param title - Display title used only when a new record is created.
 * @param location - Execution location owning the directory (defaults to host).
 * @returns the existing or newly durable workspace.
 */
async create(path: string, title?: string, location: WorkspaceLocation = DEFAULT_HOST_LOCATION): Promise<Workspace>

/**
 * Find the durable non-Host Workspace location whose raw candidate account owns `sessionId`
 * and matches its normalized header directory.
 * @param sessionId - Session identity to locate.
 * @param headerCwd - optional header `cwd` to match; falls back to the indexed or live header.
 * @returns the owning non-Host {@link WorkspaceLocation}, or `undefined` when none matches.
 */
locationOfSession(sessionId: SessionId, headerCwd?: string): WorkspaceLocation | undefined

/**
 * Initialize the default Workspace only while both the registry and Session
 * history are empty. Repeated requests reuse its durable identity; deleting
 * that registration permanently disables automatic creation.
 * @param resolveDirectory - resolve the absolute directory; called only for
 * eligible creation, inside the registry mutation queue. Missing directories
 * are created recursively before registration, and the initial title is the
 * requested directory's own final segment — not the canonical one, so a
 * symlink at that path does not retitle the Workspace after its target.
 * After resolution, caller cancellation does not roll back creation or registration.
 * @returns the initialized Workspace, or undefined when automatic creation is ineligible.
 */
initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined>

/**
 * Look up a workspace by id.
 * @param id - Workspace id.
 * @returns the workspace, or `undefined` when unknown.
 */
get(id: WorkspaceId): Workspace | undefined

/**
 * Synchronous workspace projection in durable registry order. Every
 * entity's `sessionIds` getter is already filtered by the startup/live
 * canonical-cwd header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Delete one workspace registration while retaining its directory and every
 * session log. The durable order is updated before the table deletion; a
 * failed table write restores the prior order and keeps the entity
 * published. Unknown ids are an idempotent no-op for domain callers.
 * @param id - Workspace registration to remove.
 * @returns `true` when a record was deleted, `false` when it was unknown.
 */
delete(id: WorkspaceId): Promise<boolean>

/**
 * Move one workspace within the durable display order, DOM-insertBefore-like.
 * With an anchor it lands before that workspace; without one it appends.
 * @param id - Workspace to move.
 * @param beforeId - Workspace anchor; omitted appends.
 * @returns the complete committed workspace order.
 */
insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>

/**
 * Archive one session durably. The session must exist (live or in session
 * persistence); its workspace accounting — or lack of one — is irrelevant.
 * Without `stopActivity` the session must also be inactive: the
 * `workspace/session-activity` waterfall is asked once, and any reported
 * activity rejects with {@link WorkspaceActiveSessionError} before anything
 * is written. With `stopActivity` the archive is written without an
 * activity check, and the `workspace/session-stop` providers are then asked
 * to stop the session's work: the durable archive set is what a provider's
 * `agent/pre-step` gate reads, so every wake the stops induce is already
 * blocked. Archiving drops the session's pin in the same durable write
 * (pinning and archival are mutually exclusive). An already archived id
 * resolves without writing, asking, or stopping.
 * @param sessionId - The session to archive.
 * @param options - Whether running work is stopped instead of refusing.
 * @returns resolution after durability and, with `stopActivity`, after every stop request was issued.
 */
archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void>

/**
 * Unarchive one session durably by dropping it from the registry-global
 * archive set; the accounting slot was never touched, so the session
 * returns to its recorded position. Unarchiving runs no session-existence
 * check because removing an id cannot introduce an unknown one, so an
 * entry whose session is gone still resolves. An id that is not archived
 * resolves without writing.
 * @param sessionId - The session to unarchive.
 * @returns resolution after durability.
 */
unarchiveSession(sessionId: SessionId): Promise<void>

/**
 * Pin one session durably, prepending it to the registry-global pin set.
 * The session must exist (live or in session persistence) and must not be
 * archived. An already pinned id resolves without writing or reordering.
 * @param sessionId - The session to pin.
 * @returns resolution after durability.
 */
pinSession(sessionId: SessionId): Promise<void>

/**
 * Unpin one session durably by dropping it from the registry-global pin
 * set. Unpinning runs no session-existence check because removing an id
 * cannot introduce an unknown one, so an entry whose session is gone still
 * resolves. An id that is not pinned resolves without writing.
 * @param sessionId - The session to unpin.
 * @returns resolution after durability.
 */
unpinSession(sessionId: SessionId): Promise<void>

/**
 * Resolve by canonical directory path without creating or mutating a
 * workspace. A missing path rejects during `realpath`; an existing unowned
 * directory returns `undefined`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @param location - Execution location owning the directory (defaults to host).
 * @returns the workspace owning the canonical path, when one exists.
 */
async resolveByPath(path: string, location: WorkspaceLocation = DEFAULT_HOST_LOCATION): Promise<Workspace | undefined>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="space-events"></a>

### `space/*` events

<a id="spacechanged--emit"></a>

#### `space/changed` — emit

A space record changed after a durable write.

```ts cordis-catalog
/**
 * A space record changed after a durable write.
 * @param payload - the space and why it changed.
 * @mode emit
 */
'space/changed'(payload: { readonly spaceId: string readonly reason: string readonly rename?: SpaceProjectRenamed readonly accessKept?: true }): void
```

Source: [`packages/api/space-controller/src/types.ts`](../../packages/api/space-controller/src/types.ts)

<a id="spacechanged--emit"></a>

#### `space/changed` — emit

A space record changed after a durable write.

```ts cordis-catalog
/**
 * A space record changed after a durable write.
 * @param payload - the space and why it changed; `accessKept` when a page update left who may open the page unchanged.
 * @mode emit
 */
'space/changed'(payload: { readonly spaceId: string readonly reason: string readonly rename?: ProjectRename readonly accessKept?: true }): void
```

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="spacecomment-mentioned--emit"></a>

#### `space/comment-mentioned` — emit

A comment @-mentioned an agent. The ledger writes no reply text.

```ts cordis-catalog
/**
 * A comment @-mentioned an agent. The ledger writes no reply text.
 * @param payload - the stored comment, agent, and page.
 * @mode emit
 */
'space/comment-mentioned'(payload: CommentMentioned): void
```

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="spacegroup-message--emit"></a>

#### `space/group-message` — emit

A person wrote a message in a chat group. Emitted after the durable write.

```ts cordis-catalog
/**
 * A person wrote a message in a chat group. Emitted after the durable write.
 * @param payload - the message and who may read it.
 * @mode emit
 */
'space/group-message'(payload: GroupMessagePosted): void
```

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="spacemember-removed--emit"></a>

#### `space/member-removed` — emit

Membership was durably removed. Listeners start immediately and cannot block removal.

```ts cordis-catalog
/**
 * Membership was durably removed. Listeners start immediately and cannot block removal.
 * @param payload - the removed membership identity.
 * @mode emit
 */
'space/member-removed'(payload: { readonly spaceId: string; readonly principalId: string }): void | Promise<void>
```

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="spacerecord-event--emit"></a>

#### `space/record-event` — emit

A page was created, changed status, changed a property, or received a comment. Emitted after the durable write.

```ts cordis-catalog
/**
 * A page was created, changed status, changed a property, or received a comment. Emitted after the durable write.
 * @param payload - the change and its actor.
 * @mode emit
 */
'space/record-event'(payload: SpaceRecordEvent): void
```

Source: [`packages/workspace/space/src/index.ts`](../../packages/workspace/space/src/index.ts)

<a id="space-fs-events"></a>

### `space-fs/*` events

<a id="space-fstouched--emit"></a>

#### `space-fs/touched` — emit

One or more paths under a Space's root directory changed via `fs.watch`, filesystem tools, or shell commands.

```ts cordis-catalog
/**
 * One or more paths under a Space's root directory changed via `fs.watch`, filesystem tools, or shell commands.
 * @param payload - Space id, canonical root directory, relative paths (empty for full sync), and source.
 * @mode emit
 */
'space-fs/touched'(payload: SpaceFsTouchedEvent): void
```

Source: [`packages/workspace/space/src/space-root.ts`](../../packages/workspace/space/src/space-root.ts)

<a id="workspace-events"></a>

### `workspace/*` events

<a id="workspacechanged--emit"></a>

#### `workspace/changed` — emit

One applied action or undo changed entities. The batch carries entity ids and revisions only; a reader fetches the entity as its viewer may see it. It is a sibling of `space/changed`, which only invalidates a Space and has no per-entity payload.

```ts cordis-catalog
/**
 * One applied action or undo changed entities. The batch carries entity ids and revisions only; a reader fetches
 * the entity as its viewer may see it. It is a sibling of `space/changed`, which only invalidates a Space and has no
 * per-entity payload.
 * @param change - the batch.
 * @mode emit
 */
'workspace/changed'(change: WorkspaceChange): void
```

Source: [`packages/experimental/workspace-domain/src/index.ts`](../../packages/experimental/workspace-domain/src/index.ts)

<a id="workspacesession-activity--waterfall"></a>

#### `workspace/session-activity` — waterfall

Ask the composed providers what still runs for a session before it is archived. A listener prepends its own SessionActivity entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely. Any non-empty result refuses the archive without a write.

```ts cordis-catalog
/**
 * Ask the composed providers what still runs for a session before it is
 * archived. A listener prepends its own {@link SessionActivity} entries to
 * the result of `next()`; the registry's innermost callback returns an
 * empty list, so a composition without providers archives freely. Any
 * non-empty result refuses the archive without a write.
 * @param request - the session about to be archived.
 * @param next - delegate to the remaining providers.
 * @mode waterfall
 */
'workspace/session-activity'( request: SessionActivityRequest, next: () => Promise<readonly SessionActivity[]>, ): Promise<readonly SessionActivity[]>
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop a session's running work because the caller archived it with `stopActivity`; the archive set is durable when this dispatches. Each provider stops its own families — cancelling a turn, its subagent descendants, owned jobs, or active schedules — through the same cancel paths the user's own stop actions use, so the session log ends every open turn regularly and a later unarchive can continue the conversation. Listeners issue their stop requests without waiting for running work to settle; a listener may await its own durability barrier. A rejection is logged by the registry and does not undo the archive.

```ts cordis-catalog
/**
 * Stop a session's running work because the caller archived it with
 * `stopActivity`; the archive set is durable when this dispatches. Each
 * provider stops its own families — cancelling a turn, its subagent
 * descendants, owned jobs, or active schedules — through the same cancel
 * paths the user's own stop actions use, so the session log ends every
 * open turn regularly and a later unarchive can continue the
 * conversation. Listeners issue their stop requests without waiting for
 * running work to settle; a listener may await its own durability
 * barrier. A rejection is logged by the registry and does not undo the
 * archive.
 * @param request - the session being archived.
 * @mode parallel
 */
'workspace/session-stop'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)
<!-- END GENERATED cordis-surface -->
