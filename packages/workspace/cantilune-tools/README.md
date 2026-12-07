---
description: "Agent-scoped Cantilune space, project, content, task, review, and native execution tools over trusted application services."
kind: "package-reference"
---

# @moonweaveai/cantilune-cantilune-tools

English | [中文](README.zh.md)

## Summary

Agents can query and manage logical spaces, plan projects and tasks, edit page content, submit candidate artifacts, and operate native execution attempts. The Host selects four semantic capability groups for each Agent and supplies the authenticated application operations. Logical spaces remain independent of filesystem workspaces. Assignment and artifact submission preserve independent execution and acceptance decisions.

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

`canti_agent_dispatch` accepts `mode: "spawn" | "fork"`, or `sessionId` for a compatible existing member execution; the two selections are exclusive. The Agent chooses the execution form per node. Fresh context, inherited completed context, and continuation preserve the same project/task authorization checks. Ordinary native subagent tools remain available for scoped helpers, while direct content and graph tools handle work that needs no separate task execution. Result observation never starts another execution.

The web profile loads the `cantilune-tools` registry and four ordinary Cordis provider rows: `@moonweaveai/cantilune-cantilune-tools/space`, `/content`, `/work`, and `/agency`. Each provider has localized package metadata, a distinct package-owned SVG icon, and independent Loader enablement. The space controller calls `ctx.cantiluneTools.install(agent, execution, groups)` when preparing an authorized native execution scope. The returned disposer and Agent disposal remove that installation. Disabling a provider withdraws its tools from existing Agents; re-enabling it restores only the groups each installation selected. Providers register no global tools. The low-level `installCantiluneTools` function remains available for schema harvesting and explicit embeddings.

The `execution` callbacks capture the trusted principal, Session, work set, and runtime handles. Every operation rechecks current permissions, including replay. Mutations retain durable `requestId` receipts and reject the same identity with changed arguments. Updates compare the displayed revision before committing. Content reads return an opaque `expectedRevision` covering page properties and the body pointer; `revisionId` separately identifies the readable body. Space, project, task, plan, review, and attempt tools use integer revision tokens. A new plan starts at revision zero.

`createNativeTeamExecution` discovers real human and AI members with responsibilities, model, status, and task ownership eligibility. Lists contain at most 100 members, with descriptive fields capped at 4000 characters and explicit truncation markers. AI creation requires current team-management authority, a validated available model, and a permission preset constrained by the calling Session. New profiles receive selected-page access and no collaborators; creation never overwrites an existing profile. Delegated executions do not receive team-management authority. `canti_team_apply create` runs through the Space agent directory's `create`, which the resident profile controller provides as `AgentLifecycle`, so the new agent is a resident and the Space lists it as a directory agent, not as a Space agent record. The call refuses before reserving the request when no directory creates agents. A Space tool preset of `read-only` starts the agent with the `careful` permission preset and every other preset with `balanced`.

The operation catalog in `catalog.ts` maps each mutating operation to `routine`, `sensitive`, or `never` and to an autonomy action class. `classifyCantiluneCall` classifies every Cantilune tool call for the autonomy gate: reads are `read`, a `never` operation is a scope violation that no level overrides, and the `tool-resident` plugin registers it as the one classifier of these tools. `install(agent, execution, groups, audit)` takes an optional audit sink; with it, every executed catalog operation, applied or failed, writes exactly one row with its `kind`, outcome, `source: 'agent'`, and the session tool-call `origin`. A failed audit write is reported through the sink and never replaces the operation's result. A `tools/pre-execute` listener refuses `never` operations (spend, secret values, self-approval, self-escalation) before the autonomy gate and the service, denies with code `NEVER_OPERATION`, and writes a row with outcome `refused`. `canti_activity_undo` runs the inverse stored with an activity row through `registry.undoActivity`; it records its own row and refuses with `activity/changed-since` when the target changed.

`createContentCapabilities(registry, context)` supplies the shared space and content operations. Its fixed context authorizes reads, writes, lifecycle restoration, destinations, and separate space management. Block patches validate the complete detached document before appending one revision. `link` treats `targetId` as the writable source and `destination.parentNodeId` as the readable referenced node; `reference` selects citation, embedding, input, output, or source meaning and an optional exact revision and nested block. Omission creates a citation pinned to the permitted target revision. `unlink` removes the returned `referenceId`. Move and copy destinations may omit `parentNodeId` only when root creation is explicitly authorized. Copies retain their source identity; copied tasks begin independently of the source task's execution and acceptance. Run-bound writes await the trusted `onOutput` registration before returning; recording a new page as an output makes it accessible through the same fixed work set without widening the surrounding subtree.

The content provider also exposes the seven [Data Tree](../data-tree/README.md) tools. `createNativeDataExecution({ dataTree, access })` obtains current trusted source scopes, work-set restrictions, and actual Session/run identity from `access()` for each operation. The model supplies logical targets, current or pinned versions, ranges, and finite budgets; it cannot supply its principal or widen its work set. Query lists one container level; content reads default to 65536 bytes and lists to 50 items. Service configuration bounds complete JSON results. Source failures retain explicit statuses such as `forbidden` or `version_unavailable`; a successful tool execution can therefore contain an unresolved source result. Unknown write outcomes and partial snapshots remain explicit. Tool results and pure presentation summaries are persisted through normal Session tool execution.

Composed Hosts supply `verifyDataEvidence` to the agency and work operations. Dispatch, candidate artifact submission, and task-reference changes resolve exact pinned page evidence through Data Tree before creating their business records. Existing page permissions, work-set checks, retained revisions, declared output destinations, and independent acceptance remain mandatory. Standalone page-ledger embeddings may omit that additional resolver.

Tool definitions reject model-supplied actor fields and undeclared operations. Data change requests expose only their closed source-operation schema. Domain and infrastructure failures throw through the native failed-call pipeline. Canonical results retain the owning domain's JSON fields; callers do not parse an encoded JSON string to recover identifiers.

`createNativeProjectExecution` and `createNativeWorkExecution` reuse logical project pages, immutable formal plans, shared task associations, and existing task transitions. Project detail reads include current active and draft formal plans with their own revision. New task pages initialize readable empty text; their objectives remain in the task agreement. Task agreements support collaborators, priority, budget, and a writable output destination; detail reads also report blockers, failed checks, human submissions, domain manual actions, acceptance facts, and up to 100 readable dependency statuses. Manual actions do not grant the separate review authority. Task input references and revision/block output evidence pin readable revisions and preserve validated nested block identities; source descriptors are rejected because these relations address stored Cantilune pages. Task revision tokens include page properties, agreement, relations, active plan revision, references, and run facts; formal plans use their own aggregate revision. Independent review authority comes from the trusted context. An executing Agent cannot approve its own work, and agent reviewers require a task-authorized rule. An optional runtime submission hook lets the exact executing attempt request review with evidence; successful submission ends that attempt's active tool delegation. The trusted Host can admit background independent review from retained submission authority; an authorized coordinator can also use `canti_review_request` or an admitted `canti_project_run`. Ordinary review-report tasks and attempt ids do not grant independent decision authority.

`canti_task_query` returns `submittedAttemptId` separately from the actual independent `reviewId`. Its `independentReview` reports the current source attempt’s latest authorized receipt, including candidate identity, decision protocol, criterion requirements and results, phase, reviewer Session, decision, findings, and structured failure details; absence means no admitted review. Successful reviewer reads appear separately in `observedReads`, bounded to 100 entries with their complete currently visible count; exact versions, returned ranges, truncation, and source retention remain distinct from declared producer inputs and acceptance. Current delegated scope and source permissions filter these references. Criterion requirements and results are bounded to 100 entries with complete counts; each result exposes at most 100 currently readable exact evidence references and reports truncation. `canti_review_request` keeps selected immutable evidence by default; explicit `evidence: working` requires the displayed `expectedCandidateId`, preserves fixed inputs, and cannot replace an active reviewer’s candidate. Working drift remains separate from selected-version acceptance. New review approval requires every captured criterion passed with retained evidence; concrete change requests can retain undetermined criteria. Whole-project automatic acceptance requires `canti_project_run` admission, including a fresh request identity after explicit cancellation. Standalone task reviews do not schedule project milestones or delivery.

`canti_review_decide` uses `findings` only for blocking defects. Approval requires `findings: []`; nonblocking suggestions belong in `comment`. Rejecting or requesting changes requires concrete findings. After a successful durable decision, the reviewer finishes without further tool calls.

Project reads include complete authorized task counts, distinct human and AI participant totals, and explicitly mapped phase and milestone states. Delegated visibility filters those aggregates before pagination; bounded attention task IDs, participant rows, and stage rows report truncation independently of their totals. Plan mappings require readable associated tasks during writing and activation. [Project participation and stage evidence](../space/README.md#access-and-durable-writes) retain their domain meaning without creating membership or acceptance.

`canti_project_run` can adopt existing submitted candidates under explicit project authorization. The primary reviewer and delivery member differ; each task uses a reviewer independent of its assignee and submitted producer, falling back to the delivery member when needed. Plan phase and milestone `taskIds` link actual business tasks to staged verification; an empty milestone mapping inherits its phase mapping. Explicit project admission uses those mappings for staged checks. A mapped milestone receives a separate delivery-member verification task reviewed by the primary reviewer before milestone acceptance and final delivery. Explicit admission leaves unmapped milestones to final delivery; automatic verification-only admission declares all accepted business outputs as their evidence scope. `ProjectRunRecord.taskAttemptBaselines` excludes closed historical attempts only for a fresh explicit project admission; an adopted open attempt consumes one slot, and replay retains its existing budget. `ProjectRunRecord.verificationOnly` and `verificationSourceDigest` retain that restriction and accepted input identity; original business tasks cannot be dispatched in that mode. Titles never imply task associations.

Unversioned whole-page `relations.outputRefs` declare exact output destinations. Every destination requires current actor and delegated write access; this creates no page grant. A single destination resolves `outputPageId`; multiple destinations require an explicit matching primary, and conflicting existing primaries reject. These references retain `pin: head`; revision/block output references remain read-only evidence. Dispatch includes only authorized destinations in the attempt work set, and native submission and acceptance require candidates on every declared page. A same-name replacement cannot satisfy that obligation.

Task relations accept explicit `dependencies` with `requires: 'submitted' | 'accepted'`; legacy `dependencyTaskIds` requires accepted completion. Supplying both forms or repeating a task with conflicting requirements is rejected before creation. Detail reads return the normalized requirements and bounded `dependencyStates` with current status and `satisfied`, using the same retained-candidate and acceptance checks as dispatch. Returning an upstream submission for rework invalidates its submitted prerequisite until a new candidate is submitted.

`canti_artifact_submit` can retain `files: [{ path, evidence? }]` alongside existing pinned `items`; use an empty `items` list when submitting only files. The Host reads bounded regular files inside the exact executing Session's current directory and rejects outside paths, escaped symlinks, read-only Sessions, and another attempt's Session. Stored bytes become file pages under the writable task with real digests and fixed output references; no mount is required. Invalid sources or file reads fail before command reservation, and committed replays do not read files again. Repeated candidate versions preserve their original evidence and append supplements to `evidenceHistory`. Retry instructions include stored `failedChecks` so the worker receives the review findings. Artifact registration changes the task revision; its response includes `taskRevision` for an immediate task transition and `attemptRevision` for the attempt, retaining `revision` as the attempt revision. After intervening changes, read the task again.

`createNativeAgencyExecution` fixes the authorizer, work set, and executing member. Dispatch requires a ready task assigned to an active member, one authorized associated logical project or resource binding, and explicit readable input revisions; Agent calls also require the space's Agent-start setting. Selecting the associated project ID, a page binding, or a provider reference selects no additional filesystem workspace and claims no provider execution capability. The Host records the actual Session directory; ordinary unmounted dispatch inherits its initiating chat directory, while explicit mounts and reused Sessions retain their directory rules. Composed tools and current permissions govern filesystem access. Mount-bound reuse requires the conversation directory to resolve to the selected workspace. Selected resource type, identity, and version remain fixed; a changed reference requires a new explicit dispatch. Selected nested blocks retain their revision and block range through retries. Explicit inputs can retain multiple revisions of one page for before/after comparison; identical selections deduplicate, while conflicting block selections of one revision reject. Read-only default reads use the first selected revision, and explicit reads permit only the retained revisions under current permissions. Instructions identify the actual space, task, project, execution resource, output destination, and input pins. An active task plan takes precedence; otherwise the active project plan carries its explicit owner, level, version, and revision. The Host attaches and activates a real Session before dispatch succeeds. Supplying `sessionId` reuses only that member's conversation with the same authorizer; omission creates a fresh Session. The dispatch schema exposes only `limits.maxTokens`; unsupported `maxTurns` and `timeoutMs` fields are rejected before reservation. Private events and controls require the attempt's authorizer; event reads recheck all exact inputs before and after bounded loading, and unavailable runtime events are reported explicitly. Controls compare run revisions, retries create a new attempt, and candidate artifacts preserve source versions, digests, and evidence for later review. Attempt observations retain the execution’s original candidate history separately from the selected immutable acceptance and its reviewed candidates. `taskAcceptance` identifies the selected run and distinguishes historical acceptance from current applicability. Selected acceptance artifacts and reviewed inputs are permission-filtered, bounded to 100 entries each, and report their complete counts independently. Admitted dispatch inputs and registered candidate outputs retain pinned task references without granting access or accepting work. A failed runtime or result write retains an unresolved command receipt so an identical retry cannot duplicate uncertain side effects.

Successful native content and data reads carry the actual logged tool-call identity, exact source version, returned range, digest, truncation and retention metadata. Their trusted observers finish before the tool result is acknowledged; they neither select candidates nor approve content. Direct embeddings without a logged call identity do not publish execution read evidence.

Task detail exposes `selectedCandidateId` for review compare-and-set, current selected-version applicability, and `workingCopy` drift with at most 100 visible page IDs per input/output list; `complete` distinguishes scoped or truncated results. `recheckRequired` follows current applicability when a selected candidate has historical acceptance; unaccepted candidates need no recheck, and tasks without a candidate retain the legacy flag. Task revision tokens exclude informational applicability and working-copy projections while retaining durable candidate, requirement, relation and attempt changes.

Project-filtered task queries select the canonical business cohort, excluding marked verification tasks while retaining ordinary tasks regardless of title. Progress totals cover that full authorized cohort before pagination. Summary rows contain compact review status/counts and a `view:get` descriptor; complete findings, criteria and read records remain in detail. Unfiltered summaries identify verification work explicitly.

Hosts may bound repeated read authorization to each synchronous task or project metadata projection through `withReadObservation`. Graph queries use the shared graph access factory with separate initial and post-persistence checks. Observation scopes expire before an asynchronous wait.

Trusted project dispatch labels selected accepted upstream artifact bindings separately from frozen input snapshots and writable output heads. Attempt observations expose `taskAcceptance.selectedCandidateId` and `workingCopy` drift independently of selected-version acceptance; later working edits never retarget the task’s candidate.

Task tools atomically replace each input or output reference set; dispatch and artifact submission retain missing exact references in one batch per kind. The [Space reference writer](../space/README.md) preserves matching identities, rechecks current delegation before commit, and leaves unchanged sets unwritten.

`project_graph_overview`, `project_graph_expand`, `project_graph_path`, `project_graph_inspect`, `project_graph_changes`, `project_execution_next`, and `project_checkpoint` use the shared [Project Graph service](../project-graph/README.md). Read the overview, selected neighborhood, task agreement, then exact Data Tree evidence. Results retain source watermarks and permission-scoped revisions, with explicit byte limits and continuation. `DEPENDS_ON` points from dependent to prerequisite. Readiness candidates do not authorize execution; checkpoints retain metadata, not atomic source bytes. Changes with `requiresRefresh` require a fresh overview. Repeated endpoint nodes on later pages must merge by ID.

`project_command` routes one typed business intent to an installed project, plan, task, dispatch, artifact or execution capability. The target runs through its normal pre-execute, approval, guard and result policies, preserving nested execution identity and deferred context. It retains the owner's current revision checks and durable request identity, including unknown-outcome reconciliation; it does not write graph edges or bypass a disabled provider. `project_review_request` invokes the existing independent review owner. A written candidate or successful run is not acceptance.

The legacy `canti_project_query view: graph` selector delegates to the same service and returns its new node and edge protocol. `maxChars` now supplies a conservative UTF-8 byte budget. See the [migration guide](../../../docs/upgrade-guide/v0.2.1-rc.2/project-graph-query/guide.md) for changed fields. Successful business mutations update the derived graph without a second graph write.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [parameter maps](src/parameters.ts) infer callback arguments and define the model schemas. The [installer](src/index.ts) creates a child of the exact Agent context and publishes the selected definitions through `ctx.tools`. Each executor also checks the immutable calling Agent. Registration failures undo already published definitions; normal cleanup follows the owning Cordis effect.

Default task lists contain ordinary business tasks; exact task reads still address verification tasks. Full task reads expose `selectedOutputs` only for revisions authorized by the current work set. These outputs describe the selected candidate or accepted version, independently of reference registration and later working-copy edits. The scoped workflow directs agents to reuse stable project verification cases and to keep original inputs, selected evidence and history separate.

The [content application operations](src/content.ts) use the existing ledger and queued write preconditions. The ledger owns durable command receipts and reports uncertain outcomes without repeating a pending mutation. Native Agent lifecycle remains with the supplied runtime operations. The adapter neither stores a second task ledger nor implements an Agent loop.

The Host [event reader](../../api/space-controller/src/native-events.ts) obtains an immutable live or persisted Session observation and returns only events within the attempt's inclusive `[sessionSeqFrom, sessionSeqTo]` range. An active attempt uses the observation's current cut; a closed attempt without a recorded end fails explicitly. The reader rechecks the range after asynchronous loading. Observation checks the attempt authorizer and every pinned input before and after that read, and pages at most 100 events per call.

The [public-profile replay](../../api/space-controller/tests/execution.e2e.ts) adapts recorded operations to native content reads, block patches, and task review requests. It verifies durable output, the complete logged tool schemas, session confinement, and independent human acceptance through the shipped web profile. The [conversation replay](../../api/space-controller/tests/conversation.e2e.ts) checks current read-only presets, revoked cached writes, separate actor scopes, and Session restoration.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tool authoring](../../../docs/cookbook/adding-a-tool.md) defines validation, failures, presentation, and execution identity.
- [Space ledger](../space/README.md) owns durable content and work records.
- [Space controller](../../api/space-controller/README.md) binds native executions to their authorized context.

-----

<a id="model-experience"></a>
## Model Experience

### Scoped tool schemas

#### What the model sees

Independent review findings may identify an original prerequisite with `sourceTaskId` only when the full project execution authorizes that repair. Report defects omit it. Project workers receive retained failed checks and the reopening reason; the scheduler performs bounded source repair and waits for independent acceptance before downstream verification resumes. The same receipt cannot reopen the source twice. The selected groups expose the schemas in the [generated tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-cantilune-tools). Other Agents and the global registry receive none of this installation's tools. The space group also registers [native workflow guidance](src/workflow.ts), beginning “Cantilune projects, plans, tasks, and personnel.” It covers read-only workspace inspection, relevant metadata and content discovery, authorized planning and assignments, execution follow-up, independent review, and verified completion. Ambiguous workspace inspection considers application records and directory context without authorizing writes or resource grants. Technical failures require inspection and reconciliation of the exact retained decision before retrying. Version drift requests independent read-only revalidation of existing outputs, and candidates remain unchanged during active independent review. Historical approval alone does not establish current acceptance. Coordination returns control to the durable scheduler once no independent work remains; it does not create runtime goals or shell waits to poll native workers. Workers receive explicit plan ownership and candidate state; authorized rework uses a new attempt and preserves review evidence. Numerical checks derive from pinned original sources; a contradictory plan or criterion blocks work for explicit replanning instead of changing required results silently. Normal system-prompt admission logs that scoped instruction; guidance alone does not establish that a model followed it.

#### Token effect

Data Tree guidance selects container metadata → exact version → required byte range. It avoids repeated full-source scans and exposes unavailable historical bytes before a larger read. Each selected definition contributes its description and parameters to tool assembly. Selecting fewer groups reduces that fixed schema contribution. The space group adds fixed workflow instructions to the system prompt and no user message. Graph-first navigation adds fixed guidance but avoids repeated full plans and documents; focused reads and unchanged receipts reduce subsequent result text without rewriting history.

#### KV Cache effect

An unchanged selected group set keeps its definitions and workflow instructions stable. Group selection or definition changes replace the corresponding contribution; provider cache handling remains provider-owned.

### Tool results

#### What the model sees

Successful operations return the owning domain's structured JSON and render that same value as text. Native failures carry the thrown operation error. Content reads identify untrusted page material; artifact submission returns candidates for later review.

#### Token effect

Results append to tool history. Discovery accepts at most 100 items per requested page; content reads accept at most 100 references and a total character limit up to 100000. The application callbacks enforce the corresponding complete-result bounds.

#### KV Cache effect

Results append after existing history. The package does not replace earlier messages or rewrite earlier tool results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Page block patches expose the declared prose block types. Richer nested blocks require a typed schema extension.
- Physical file movement, copying, and trash require an authorized Host adapter. A deployment without one rejects those variants explicitly.
- Application callbacks own revision and durable replay enforcement; an installer without authenticated application operations is unsupported.
- Personnel management creates AI profiles only; existing profile updates and human invitations use the application settings.

<a id="dev-note"></a>
### Dev Note

None.
