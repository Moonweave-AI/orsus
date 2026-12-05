# Capabilities

English | [中文](capabilities.zh.md)

The capability catalog (`ctx.capabilities`, provided by [`@moonweaveai/dsh-experimental-capability-catalog`](../../packages/experimental/capability-catalog/README.md)) indexes what an agent could install or enable. The package README records configuration and limits; this page holds the entry fields, the source contract, the reports, and the failure codes.

## Entries

| Field | Meaning |
|---|---|
| `id` | `CapabilityEntryId`, `<kind>:<name>@<version>`. |
| `kind` | `plugin`, `mcp-server`, `skill`, `environment-image`, or `pack`. |
| `name`, `description`, `publisher`, `version` | Identity and text as the source states them; `description` is empty when the source gives none. |
| `digest` | `sha256:<hex>` or `git:<commit>`; `undefined` when the source does not pin the content. |
| `permissions` | Tags: `effect:read`, `effect:write`, `secrets`, `data:<destination>`, `tool:<pattern>`, `transport:<type>`, `runs-in-environment`, `unverified` (declared but not signature-verified), `undeclared`. |
| `network`, `credentials` | Declared host names and credential names; never values. |
| `costNotes` | Cost remark the source declares; empty when none. |
| `evaluator` | Latest bench verdict of a pack: `suite`, `runId`, `packVersion`, `passed`, `passRate`, `failures`. |

## Sources

A source is `{ name, read(signal) }`. `registerSource(source)` returns its disposer, throws `CAPABILITY_SOURCE_DUPLICATE` for a repeated name, and queues one background refresh for a burst of registrations. `read` returns `{ entries, rejected }`, where each rejected item has `item` and `reason`, or rejects with a `CapabilityError` carrying a source failure code when the source as a whole cannot be read. The signal fires on the source timeout and on disposal.

| Source name | Reads | Failure codes |
|---|---|---|
| `plugin-market` | Every index of `ctx.pluginMarket`, default version of each plugin | `UNREACHABLE` when every configured index failed; a failing index is one rejected item |
| `mcp-registry` | `/v0/servers?version=latest` pages, allow-listed names only | `UNREACHABLE` (network or non-2xx), `INVALID` (not JSON, not a server list, over the size limit), `INCOMPLETE` (page limit reached) |
| `skills` | `ctx.skills.snapshot()` | `INCOMPLETE` when discovery did not complete |
| `environment-images` | `ctx.environmentImages.list()` | none |
| `packs` | `package.json` and `eval/manifest.json` of each configured directory, plus bench verdicts | none; a bad directory is one rejected item |

## Snapshot and reports

`snapshot()` returns `generation`, `builtAt`, `entries` ordered by id, and one `SourceReport` per source in registration order: `status` (`ok`, `failed`, `pending`), `entries`, `rejected`, `failure` (`code` and an English and Chinese `message`), `stale` (the entries come from an earlier read than the latest attempt), and `readAt`. When two sources produce one id, the earlier source keeps it and the later report lists a rejected duplicate. A failed read leaves the source's last good entries in the snapshot.

## Refresh

`refresh()` reads every source in parallel; calls made while a run is open return the same promise, and a source registered during the run is read by a follow-up pass inside that run. The snapshot is replaced as a whole, so readers see either the previous or the new index. A source read that outlasts `sourceTimeoutSeconds` is aborted and reported as `CAPABILITY_SOURCE_TIMEOUT`. The plugin owns one interval timer; disposal clears it, aborts open reads, waits for the run, and rejects later calls with `CAPABILITY_CLOSED`.

## Ranking

`find({ text, kind, limit })` scores each entry as `ranking.relevance` times relevance, plus `ranking.evaluator` times the verdict, plus `ranking.trust` times the weight of the publisher's trust level. A query token scores 1 as a word of the name, 0.8 inside the name, 0.5 in the description or cost notes, and 0.4 in the publisher name; relevance is the mean over distinct tokens, and an entry matching no token is dropped. The verdict is the pass rate of a passing run, the negative shortfall of a failing run, and 0 without a run. Scores are rounded to nine decimals; equal scores order by ascending id.

## Tools and install

`capability_find(query, kind?)` returns at most `find.maxResults` ranked entries with the fields of the entry table, the publisher's trust level, and the score; it changes nothing. `capability_request(entry, scope?, reason)` installs one entry and is a sensitive `capability-install` action: a `tools/pre-execute` listener plans the request, denies an impossible one with a typed failure, and otherwise asks through the approval service with the exact diff (kind, name, version, publisher, agent, preset, environment, scope, reason, permissions, network domains, credentials, content pin, cost notes, each change). An approval answerer decides a foreground request; the autonomy plugin turns a resident's request into a human-inbox continuation; with neither, the request is denied before anything is installed.

`ctx.capabilityInstalls` holds the installers, one per entry kind. `plan` resolves entry and scope and refuses an unknown entry, a `deployment` scope without `install.allowDeploymentScope`, and a kind without an installer. `install` requires the recorded approval of the call, rechecks the entry digest against the approved plan, runs the installer under `install.timeoutSeconds`, appends the `capability/installed` Session event (entry, kind, name, version, digest, publisher, scope, preset, environment, package, installed version, approval id, approver, reason), and appends a `capability-install` record to the human-inbox audit stream. The `plugin` installer puts the package in the profile through `ctx.pluginManager` (disabled for the `agent` scope) and mounts its rows as the `capabilities` layer of the requesting Agent's preset overlay, which emits `tools/change`; the Agent sees the tools at its next step. A denial, rejection, cancellation, failed install, or timeout leaves the profile and the tool set unchanged.

## Errors

Failures raise `CapabilityError` (subclass of `HarnessError`). Messages and reports contain no Host path and no credential value.

| Code | Meaning |
|---|---|
| `CAPABILITY_NOT_FOUND` | `require(id)` found no entry. |
| `CAPABILITY_SOURCE_DUPLICATE` | A source of that name is registered. |
| `CAPABILITY_SOURCE_UNREACHABLE` | The source's service or registry gave no usable answer. |
| `CAPABILITY_SOURCE_TIMEOUT` | The read outlasted `sourceTimeoutSeconds`. |
| `CAPABILITY_SOURCE_INVALID` | The source's document cannot be read as a whole. |
| `CAPABILITY_SOURCE_INCOMPLETE` | The source could not list everything it holds. |
| `CAPABILITY_SOURCE_FAILED` | The source raised a failure without a code. |
| `CAPABILITY_CLOSED` | The catalog is disposed. |
| `CAPABILITY_SCOPE_DENIED` | The request names the `deployment` scope without `install.allowDeploymentScope`. |
| `CAPABILITY_INSTALL_UNSUPPORTED` | No installer is registered for the entry's kind. |
| `CAPABILITY_APPROVAL_REQUIRED` | The install step ran without an approval recorded for the call. |
| `CAPABILITY_DIGEST_MISMATCH` | The entry's digest or the installed package version differs from what was approved. |
| `CAPABILITY_ALREADY_INSTALLED` | The capability is already available to the Agent. |
| `CAPABILITY_INSTALL_FAILED` | The install did not complete, timed out, or could not be mounted; nothing changed. |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcapabilities--capabilitycatalogservice"></a>

### `ctx.capabilities` — `CapabilityCatalogService`

Service mounted on `ctx.capabilities`.

```ts cordis-catalog
/**
 * Register a source and schedule a refresh that reads it.
 * @param source - source to add.
 * @returns the disposer; it removes the source and its entries from the snapshot at once.
 * @throws CapabilityError `CAPABILITY_SOURCE_DUPLICATE` when the name is registered, `CAPABILITY_CLOSED` after disposal.
 */
registerSource(source: CapabilitySource): () => void

/**
 * Read the current snapshot without waiting for a refresh.
 * @returns the last good index; a refresh that is running does not change it until it finishes.
 */
snapshot(): CapabilitySnapshot

/**
 * Re-read every source. Calls made while a refresh runs share that run.
 * @returns the snapshot the run built. A failing source never rejects the run; see {@link SourceReport}.
 * @throws CapabilityError `CAPABILITY_CLOSED` when the catalog is disposed before or during the run.
 */
refresh(): Promise<CapabilitySnapshot>

/**
 * Search the current snapshot.
 * @param query - text, kind, and limit.
 * @returns matches ordered by descending score, then ascending id.
 */
find(query: CapabilityQuery): readonly RankedCapability[]

/**
 * Read one entry.
 * @param id - entry id.
 * @returns the entry, or `undefined`.
 */
get(id: CapabilityEntryId): CapabilityEntry | undefined

/**
 * Read one entry that must exist.
 * @param id - entry id.
 * @returns the entry.
 * @throws CapabilityError `CAPABILITY_NOT_FOUND`.
 */
require(id: CapabilityEntryId): CapabilityEntry
```

Source: [`packages/experimental/capability-catalog/src/types.ts`](../../packages/experimental/capability-catalog/src/types.ts)

<a id="ctxcapabilityinstalls--capabilityinstallservice"></a>

### `ctx.capabilityInstalls` — `CapabilityInstallService`

Service mounted on `ctx.capabilityInstalls`.

```ts cordis-catalog
/**
 * Register the installer of one kind.
 * @param installer - installer to add.
 * @returns the disposer that removes it.
 * @throws Error when an installer of that kind is registered.
 */
registerInstaller(installer: CapabilityInstaller): () => void

/**
 * Resolve a request into the exact change a person approves, without changing anything.
 * @param request - entry id, scope, the requesting Agent, and the model's reason.
 * @returns the plan.
 * @throws CapabilityError `CAPABILITY_NOT_FOUND`, `CAPABILITY_SCOPE_DENIED`, or `CAPABILITY_INSTALL_UNSUPPORTED`.
 */
plan(request: PlanRequest): InstallPlan

/**
 * Install an approved plan and log `capability/installed` to the requesting Agent's Session.
 * @param plan - the plan that was approved.
 * @param agent - the requesting Agent.
 * @param approval - the recorded approval of this call; absent fails closed.
 * @param signal - cancellation of the call.
 * @returns the logged record.
 * @throws CapabilityError `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_NOT_FOUND`, `CAPABILITY_DIGEST_MISMATCH`,
 *   `CAPABILITY_ALREADY_INSTALLED`, or `CAPABILITY_INSTALL_FAILED`; the tool set is unchanged after each.
 */
install(plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal): Promise<CapabilityInstalledData>
```

Types: [Agent](core.md)

Source: [`packages/experimental/capability-catalog/src/install-types.ts`](../../packages/experimental/capability-catalog/src/install-types.ts)
<!-- END GENERATED cordis-surface -->
