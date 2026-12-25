# v6 refactor plan

This plan used the v6 prototype. See the [current Design Lab location](README.md). The goal is to align the product's UI, interaction and backend with it, remove redundant or meaningless flows, and stay responsive. The detailed gap analyses, with file references, are [shell and Space](research/v6-shell-space.md), [organization and agents](research/v6-org-agents.md) and [work and insight](research/v6-work-insight.md). Where this plan and an analysis differ, this plan wins.

## What changes
- Navigation has two groups (Workspace: Home, Inbox, Messages, Org and agents; Team features: Projects, Calendar, Goals, Automations, Dashboards) plus Plugins. Signals, Members and Workforce destinations are removed.
- A strict hierarchical breadcrumb replaces the history trail. One side-peek panel replaces stacked drawers; at most one right-side panel is open.
- The sidebar has a unified Space tree, an inline Files tree and Work sessions. `/files` is one tabbed, splittable editor with save and new file. Space holds only documents and databases.
- Organization, members and workforce become one page: force graph, role list, roster, and a drawer that creates an agent directly.
- Signals is deleted end to end. Goals drop the north star and gain participants. Direct messages open idempotently and an agent answers without an @mention.

## Rules that bind every work package
- Security enforcement outlives the ceremony around it. Before deleting a hiring or offboarding path, move credential-grant enforcement, admission, revocation and its crash reconciliation, and budget checks somewhere every composition mounts. An agent without a budget account is not admitted when budget is mounted.
- Workforce admission is the only thing that refuses agents whose probation failed or ended, because their resident record stays active. No composition may drop Workforce while it keeps A2A or handoff successors until that refusal moves into a mounted owner; A2A must require it explicitly and fail closed.
- Per-plugin read, ask and write are enforced by the tool providers. Never remove the read-lease check without a replacement that denies unattested tools. `read` must be proven unable to write; a stored agent with no permission map gets `read`.
- Never lose stored data silently. Keep reading legacy values (dashboard `signal-radar` cards, `signal` automation triggers, chat refs and duty triggers, in-flight offboarding records). Keep the `north_stars` table declared and read-only so the JSON backend does not erase its rows.
- Never drop drafts. Dirty sheets and editor tabs may refuse dismissal.
- A connection reset keeps the side peek because the shell receives no identity-change signal. Every peek body must withdraw or refresh its own data when the identity or authority changes.
- Remove a member-administration surface only after its replacement ships; member invite, role and sign-in setup stay reachable without the organization profile.

## Defaults chosen without the owner (reversible; override at any time)
- Governance freeze stays as a safety control. Team templates are removed with requisitions.
- `a2a`, `rituals`, `task-market` and `org-profile` are removed from compositions first; package deletion follows only when nothing imports them.
- Conversational rule creation loses its entry point; its review code stays while stored Sessions may hold pending proposals.
- Autonomy caps and untrusted-input limits still apply to `write`. No per-assignment autonomy and no standing or temporary role kind.
- Owner decision: the organization profile verifies prompts only when the Host owner submits them in a resident's own thread and that Session has never received unverified input. The code default stays off.
- Owner decision: only the Space owner, or the current automation authorizer for automation approvals, decides approvals. Non-owner escalation and fallback approvers cannot decide.
- Owner decision: resident agents call MCP like any other agent; the layer under every kind of agent is the same. A risk is not closed by removing a capability from one agent kind.
- Owner decision: Host-secret read protection applies to every agent. It is enforced wherever the platform can enforce it; elsewhere the agent keeps its shell and the missing protection is shown.
- Owner decision: run the desktop acceptance once the six fix branches are merged and the build passes; per-file coverage comes after it. Acceptance items touched by later code changes are checked again.
- Not built from the lab: the task "Discuss in Channel" link (carries no context) and the mock plugin bundle list.

## Owner's acceptance requirements
These come from the owner's orchestration brief and add to or override the sections above. No mocks, stubs or placeholder markers ship.

- Shell: the main panel, top bar, sidebars and right panels meet the viewport edges with no outer margin and no corner radius, separated by hairlines. Scrims are light and unblurred. No team-scope bar or content-source banner appears on any page.
- Messages: channels and direct messages are one page with `channel` and `dm` kinds and a deterministic get-or-create for a direct message. A message or header action escalates a channel or direct message into a work session that carries a context reference. Work sessions stay separate in the sidebar; Space shows no channel, agent or member entry.
- Organization: one page owns teams, roles, members and agents. Both tabs share the header, tab and filter rows with no vertical shift, and every action opens in place without navigation. The force graph draws every object and distinguishes filled and vacant roles and assigned and unassigned agents and members; neither graph has its own inspector column. Teams are name, responsibility and parent; roles are name, responsibility, team and optional holder. Purpose, charter-version approval, domains, requisition, assembly, probation and offboarding leave the UI and the active model; stored history stays readable.
- Agents: configuration is exactly model, system prompt and plugin permissions, saved from the Host's real plugin registry shared with the plugin page. `read` blocks writes, `ask` raises an approval in the Inbox, `write` allows; unselected plugins are unavailable.
- Planner: month, week and day views show task due dates, project milestones and blocks, open items in the side peek and persist drag scheduling.
- Files: the sidebar section is the directory tree; the workbench has per-pane tab bars, moves the active file to the other pane, and offers edit, preview and live modes with `Cmd+S` or `Ctrl+S`. Writes go through the mount-authorized Space file Remotes, because `workspace-files` is Session-scoped and read-only by design.
- Data: projects belong to a team and link objectives; the Inbox aggregates tool approvals, mentions, assignments, escalations and automation failures and resolves them in place; dashboards report task progress, goal progress, automation health and agent load; automations bind a team or channel and an executor.
- Coordination: only the lead edits `org-system-profile/cordis.patch.yml`, `scripts/product-package-policy.ts` and dictionaries shared across packages during parallel work; a package agent reports the change it needs.
- Final gates: `typecheck`, `lint`, `duplication`, `test:coverage`, `build`, `hygiene` and `doc-sync` pass, including failures that predate this refactor.
- Live acceptance on a real `orsus web` with the organization profile: edges have zero radius and gap; at most one right panel is ever visible; the two organization tabs do not shift; a standalone agent, a vacant role and a teamless member appear in the graph and open in place; agent configuration survives reload; channel and direct messages persist, agents answer, and escalation works; month, week and day views and goal participants persist; no Signals or north star remains; the Space tree, Files tree, split view and save work; zero console and page errors.

## Batches
Work packages in one batch have non-overlapping paths. Generated catalogs, shared docs, snapshots, `apps/web` end-to-end tests and the upgrade guide are reconciled when a batch merges.

| Batch | Package | Scope | Analysis |
| --- | --- | --- | --- |
| 1 | S0 shell contracts | `ui-layout`, `ui-primitives`: breadcrumb sources, side peek, right-panel coordinator, flat panel styles. The old trail export stays until batch 4. | shell WP0 |
| 1 | I1 remove Signals | The whole Signals slice with legacy read tolerance; `space-peer-auth` protocol. | work WI1 |
| 1 | O1 resident model | `resident`: v4 domain and migration, optional role, plugin permissions, rename, pause gates threads. | org WP1 |
| 2 | S1 navigation | `ui-sidebar`, `ui-sidebar-right`, `ui-plugin-manager`, `ui-schedule`, `ui-workspace`. | shell WP2 |
| 2 | S2 file creation | `api/space-controller`: no-clobber, symlink-safe create. | shell WP1 |
| 2 | O2 enforcement | Provider-attested leases for read, ask and write. | org WP2 |
| 2 | O3 security extraction | Credential access always installed; revocation and reconciliation extracted; budget fail-closed with backfill. | org WP3 |
| 2 | W2 goals, W3 messages | Participants and north star; `openDirect` and agent replies. | work WI2, WI3 |
| 3 | O4 agent Remotes | Direct create, update, archive, restore. | org WP4 |
| 3 | S3 Space and Files | `ui-space` store extraction, then Space pages and the `/files` workbench. | shell WP3, WP4 |
| 3 | W4 to W7 | Home, Inbox, Planner; Work; Plugins; Automations and Dashboards. | work WI4 to WI7 |
| 4 | O5 org UI, O6 profile | One organization page and the two-tab agent profile, including member administration. | org WP6, WP7 |
| 4 | Cleanup | Remove ceremony code, the trail, dead packages; catalogs, snapshots, upgrade guide, performance and browser checks. | org WP8, WP9; shell WP6 |

A batch merges into `org/v6/integration` only after each branch's focused tests, type checks and an independent review pass, and `pnpm run build` passes on the merged result.

## Failures observed before batch 2
These fail without the batch-2 changes, so final gates must fix them. The list covers only the files that were run.

- Web end-to-end, 28 cases: `shortcuts-desktop`, `shortcuts-panels`, `shortcuts-workspace`, `shortcuts` and `workspace-management` under `apps/web/tests`.
- Unit, 7 files: `document-preview-license-bundle` in `ui-sidebar-documentpreview`; `project-force-graph`, `project-workbench.host`, `sidebar-assembly`, `space-page`, `team-workbench` and `verification-assembly` in `ui-space`.
- Unit, one case each: `registration.client` in `client-ui-home-inbox` and `plugin` in `tool-resident`.
- Session snapshots: `cordis-inspect-resident` and `resident-identity`.

## Follow-ups found in review
Each item is open.

- Budget: limits are charged at turn end, only providers that report a cost are counted, and compaction, title and review calls appear uncharged. Add per-step charging or keep documenting these as soft limits.
- Approval cancellation (fixed after the owner authorized it): a clicked approval now follows the member identity, not the permission-refresh signal. It is cancelled on sign-out, another member or Space, a lost lease, a new connection generation, a refused, failed, empty or different local-owner lookup, lost availability, or disposal; the 15 s limit stays. The Client can send while a permission refresh is still pending, so the Host's membership and recipient checks are what refuse a decision after permission loss.
- Approval text: an item's title and body render without the invisible-character marking used for tool-call arguments; `list` returns full arguments for settled rows too; check the approval shown for the controller's own `inbox.decide` call.
- Resident main thread: a Space or Teams send injects native context and permanently ends prompt verification for that thread. Show the reason or offer a clean thread.
- Verification residual risks: tool results never lower trust; keep the trusted Host-context sources under review, bump the input-trust projection version with any rule change, and drop the owner mark when a mod rewrites prompt text.
- Agent Remotes: review `agentApproval` in the controller's `charter-access.ts`, the resolver disposer ordering, and whether a resident shell that can read the local owner credential can call the owner Remotes.
- Agent Remotes: a creation that fails before the resident is stored can orphan a persona page; a trashed persona page blocks archive and restore approval; only unfinished archives resume at startup; org-assigned role titles are absent from the model identity.
- Agent Remotes: a custom composition without `storageDomain` no longer starts the controller; confirm the upgrade guide and the persistence declaration for storage domain `resident_agent_journal`.
- Channel duty end-to-end: the "Open Inbox" notification never appears and no `watchApprovals` frame arrives.
- Automations: acknowledge the persisted `binding` rule field; review the added `automationsPage/disable` peer endpoint; rules have only a dry run, not a run-now action; a rule is toggled through the editor and Save; `TaskManagerPage.tsx` keeps an unused split-pane path.
- Agent profile: three archive and restore tests fail with a session flush error, possibly because dependencies were installed without build scripts (unverified); confirm after a full build.
- Agent profile: `resident_charter_propose` proposals have no apply path; memory correction has no browser caller (`listFacts`, `correctFact`); sending a message from the profile waits for a direct-channel seam; role assignment keeps a narrow race; a reload loses drafts and pending retries.
- Budget: effective limits can still rise on upgrade (a stricter stored daily limit yields to the charter); no API raises a persisted ceiling; with no charter limit a looser hand-created account falls back to the last named value. Duty usage excludes triage, threads without deliveries, pre-upgrade turns and pruned rows.
- Project graph: no message-assignee action or expand-all; Gantt details remain; the UI no longer calls `graphInspect`; the graph keeps ECharts; confirm older builds do not drop `teamId` and `objectiveIds` when rewriting a project.
- Files: no focused tests cover the sidebar tree, breadcrumbs or session wiring.
- Files: `saveProject` now requires data-files and refuses backslash or reserved-trash names. A reported cap near 1 MiB did not reproduce (1.49 MB saved with default settings); check the limit over the wire.
- Security review: the Host-only `DataAccess.assertDelegatedGrant` lets a page grant replace the files source role check (the adapter then authorizes the mount as `owner`); confirm no wire or model path can set it, that delegated reads stay internal, and that page saves now obey the files-source limits and no longer recreate a missing file.
- Organization page: update `organization-chart.e2e.ts` and its overlay; pending workforce requests have no UI and the Inbox review link for them does nothing; dashboards still read `workforce`; `resident.profile*` slots are not rendered; team history UI is gone and its data stays; check 0px tab shift and 390px layout.
- Data links: `updatePage` agent assignment does not sync the agreement owner; planner `deleteBlock` has no revision check; task assignment is owner-only.
- Cleanup: the navigation trail stays because Space, Workspace, Sidebar and Home still call it; without production callers but not deleted: `activateProbation`, `proposeCharter`, `CommitmentLedger`, bus and org handoffs, `space.handoffTask` and the `requisition` Inbox kind; no shipped caller issues new credential grants; `a2a-call` automation rules still parse and fail without peers.
- Peer proof: App Center calls still go without a member proof and run with the Host owner authority on loopback; confirm a signed-in non-owner member cannot use them. The dark-theme scrim changed from 60% to 16%; check it visually.
- Resident isolation residual risks: resident shell network stays open; same-user sockets and services (Docker, tmux, SSH to localhost), resident-granted MCP servers, `~/.ssh`, browser and desktop data, external storage roots, temp files beside an external credential file and unscrubbed env secrets are not covered; a symlink can be swapped between check and open; Linux bubblewrap denial is untested on Linux and misses paths that do not yet exist; Landlock, Windows, SSH and unconfined modes refuse resident shells.
- Approvals: confirm no decidable Inbox item reaches only non-owners, and no one is offered a decision that will be refused.
- Runtime parity: residents differ from other agents in Host-secret read isolation, in refusing shells where the backend cannot enforce it (including Windows), and in refusing unattested tools. MCP servers run in the Host without read isolation (accepted for now).
- Read protection for every agent: the permission check refused the edit that also removed the resident shell refusals. The owner then chose add-only: ordinary agents gain the protection and a notice, and resident restrictions stay as they are.
- Git execution: only Host snapshot and worktree Git are hardened. Git run by the user, an IDE or an agent shell, configuration-change races, `core.worktree` and `ls-remote` remain.
- Resident isolation: attachment paths under the Harness home are not excepted; the SSH strict policy schema rejects `readDeny`; Seatbelt blocks `open`, `osascript` and process inspection. `requireReadIsolation` defaults to false (organization profiles set it).
- Approval routing: a human-sent `approval` without an automation record can no longer be approved; recipients of removed or reassigned rules can reject; a human-sent org proposal takes its owners from the first addressee's active Spaces, else the sender's, which can show it to owners of several Spaces; added recipients have no audit entry; persona-page or charter changes reroute only at the next membership change or restart.
- Check in the unified pass: `client-ui-org` registration spec "Vacant role: Reviewer"; ui-space `verification-assembly` spec 60-second timeout.
- Ordinary-agent read protection impacts to review: file tools cannot reach Harness homes (settings, profiles and plugins, logs, storage), or targets of direct home symlinks including a symlinked `skills`; confined macOS shells, terminals and PTC lose `open`, Apple events, launchd job creation, inspection of other processes and unlisted sysctls; bubblewrap hides `/run/user/<uid>` sockets. Persistent shells, terminals and PTC show no notice, and unconfined ones may give the model none. MCP, unattested tools and other readers are not covered.
- Owner decision: ordinary agents may read the `.env` in the Host's working directory; the Harness-home `.env`, other credential files and resident restrictions stay covered.
