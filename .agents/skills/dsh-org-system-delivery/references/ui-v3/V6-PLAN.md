# v6 refactor plan

The owner's v6 revision of the design lab is the design source of truth. The goal is to align the product's UI, interaction and backend with it, remove redundant or meaningless flows, and stay responsive. The detailed gap analyses, with file references, are [shell and Space](research/v6-shell-space.md), [organization and agents](research/v6-org-agents.md) and [work and insight](research/v6-work-insight.md). Where this plan and an analysis differ, this plan wins.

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
- Not built from the lab: "Discuss in Channel" (carries no context) and the mock plugin bundle list.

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
