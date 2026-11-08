# Resident agents

English | [中文](resident.zh.md)

The resident subsystem keeps agent identities that outlive Sessions. `ctx.residents` owns the resident records and their charter revisions in the `resident` storage domain; it starts no Agent and adds nothing to model requests. The [resident Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) records the design, and the [package contract](../../packages/experimental/resident/README.md) records configuration and limits.

## Shared values

`ResidentId`, `DutyId`, and `TopicKey` are string [brands](core.md#branded-ids). `ResidentState` is `probation`, `active`, `dormant`, or `archived`. `ResidentView` is the resident record joined with its current `Charter`; it holds plain JSON data and is exported from the browser-safe `./types` entry.

A `Charter` carries a `revision` that starts at 1 and grows by exactly 1 per amendment. Its fields are the role, purpose, domains, accountabilities, duties, the autonomy level per `ActionClass`, budget, scope grants, escalation members, quiet hours, preset id, persona page, and KPI bindings. A `DutySpec` stores its triggers as `{ kind, config }` without interpretation.

`ApprovalRef` names the human principal, time, and request that approved an operation. The registry records it on the charter revision it approves, or on the resident as `archivedBy` when archiving, and does not check it.

## Storage

The `resident` domain has a `residents` table keyed by `ResidentId` and an append-only `charter_revisions` table keyed by `<residentId>:<revision>`. One resident record points at its current revision. Loading fails with `ResidentStoreInvalid` when a revision names no stored resident, when a resident's revisions 1 through current are not all stored, or when a key differs from the id in its record.

## Charter amendment

`amendCharter(id, patch, expectedRevision)` is a compare-and-set. When `expectedRevision` is not the stored current revision it rejects with `CharterRevisionConflict` carrying `current`. Otherwise one storage transaction appends revision `expectedRevision + 1` and updates the resident record, so readers never see one without the other. Archived residents reject amendments.

## Lifecycle

`provision` creates a resident at revision 1 and fails with `ResidentLimitReached` when `maxResidents` non-archived residents exist. `archive` ends the resident; its charter stays readable and archived residents do not count toward the limit. `onChange` listeners run after the change is durable; a listener that throws or returns a rejected promise is logged and does not affect the change or other listeners. Input that violates the stored record schemas rejects with `ResidentInputInvalid` before anything is written.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxresidents--residentservice"></a>

### `ctx.residents` — `ResidentService`

Registry of resident identities. Residents and their charters outlive any Session; a charter changes only through ResidentService.amendCharter.

Failures are typed: see the `ResidentError` subclasses. Every failure that names a refused operation leaves storage unchanged.

```ts cordis-catalog
/**
 * Create a resident whose charter starts at revision 1. Residents in the
 * `archived` state do not count toward `maxResidents`.
 * @param request - name, initial charter, and optional initial state.
 * @param approval - the human approval for creating the resident, recorded on revision 1.
 * @returns the stored resident.
 * @throws ResidentLimitReached when `maxResidents` non-archived residents exist.
 * @throws ResidentInputInvalid when the name or charter violates the stored record schemas.
 */
provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView>

/**
 * Read one resident with its current charter.
 * @param id - resident to read.
 * @returns the resident, or `undefined` when none has that id.
 */
get(id: ResidentId): ResidentView | undefined

/**
 * Read every resident, archived ones included.
 * @returns residents ordered by creation time, then id.
 */
list(): readonly ResidentView[]

/**
 * Replace charter fields by compare-and-set on the revision. On success the
 * next revision is appended and the resident record points at it in one
 * transaction; on any failure neither changes.
 * @param id - resident to amend.
 * @param patch - fields to replace; absent fields keep their current value.
 * @param expectedRevision - the revision the caller read.
 * @param approval - human approval, recorded on the new revision when present.
 * @returns the resident at revision `expectedRevision + 1`.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
 * @throws ResidentInputInvalid when the patched charter violates the stored record schemas.
 */
amendCharter( id: ResidentId, patch: CharterPatch, expectedRevision: number, approval?: ApprovalRef, ): Promise<ResidentView>

/**
 * Open or resume the Agent that works a topic for a resident.
 * @param id - resident that owns the thread.
 * @param topic - topic the thread works.
 * @returns the thread's Agent.
 * @throws ResidentThreadsUnavailable always; this registry has no work threads.
 */
openThread(id: ResidentId, topic: TopicKey): Promise<Agent>

/**
 * Retire a resident. Its charter and revisions stay readable.
 * @param id - resident to retire.
 * @param approval - the human approval for retiring the resident, recorded as `archivedBy`.
 * @returns the archived resident.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is already archived.
 */
archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView>

/**
 * Subscribe to durable resident changes.
 * @param listener - called once per change, in commit order.
 * @returns a function that removes the subscription; calling it again has no effect.
 */
onChange(listener: ResidentChangeListener): () => void
```

Types: [Agent](core.md)

Source: [`packages/experimental/resident/src/service.ts`](../../packages/experimental/resident/src/service.ts)
<!-- END GENERATED cordis-surface -->
