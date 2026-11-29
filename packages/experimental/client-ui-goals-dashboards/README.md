---
description: "View shared goals with linked projects, read one set of work counts, and edit owner-only MCP and field-ownership policy."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

This plugin serves a Web Goals panel, a Host work metrics service, an Automations page rule provider, and one owner-only settings card. Goals reads the objective tree and key results, and shows each goal with its owner, contributors, linked projects, dates, and days left. `ctx.workMetrics` is the one Host source of the pending-decision, due-task, running-agent, and goal-progress counts. The automation editor writes a trigger, flat conditions, and actions, dry-runs a sample, and reads run history. The app center records MCP action classes, allowed residents, and which side owns each external field. Page reads recheck Space access. The app center rechecks the local Host owner. The Host serves `goalsPage`, `automationsPage`, and `appCenterPage`, and provides `ctx.workMetrics`.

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

Mount the Host plugin beside Space, space-peer-auth, objectives, residents, human-inbox, the agent service, and automations. A missing service fails at load. Settings, autonomy, organization, and Space chat are read when mounted and are not required. Mount its `/client` entry in a Web composition with slots, locale, layout, renderer, sidebar, and the Plugins page to add the Goals sidebar entry, the automation editor, and the app center card. Each browser page waits for its Remote namespace and stays idle until the Host controller is mounted.

### Work metrics

`ctx.workMetrics` counts work for one verified Space member. Home, Inbox, and Goals take their counts from it, so the numbers agree. Every count covers only what that member may read.

| Member | Result |
|---|---|
| `read(member, { now?, signal? })` | `WorkMetrics`: `generatedAt`, `pendingDecisions`, `due` (`overdue`, `upcoming`), `runningAgents`, and `goals` (`active`, `achieved`, `atRisk`, `unmeasured`, `progress`). |
| `dueTasks(member, { now?, signal?, horizonHours? })` | The open dated tasks behind the due counts, each with `id`, `title`, `due`, and `mine`, uncut. |

`pendingDecisions` is the one "needs you" count: open inbox items of the decision kinds (approval, draft, requisition, proposal) and `question` items, which wait for the member's answer, that are not in the member's Later queue. Task reviews arrive as draft or proposal items. Alerts, reminders, and failures are listed in the Inbox but never counted, and Home and the sidebar use this number. A task is open unless it is cancelled, a verification task, or done and accepted. A task is overdue when its deadline has passed; a date-only deadline (midnight UTC) passes at the end of that UTC day. A task is upcoming when it is due within `workMetrics.dueWindowHours` (default 24, 1 to 720). `runningAgents` counts readable residents of the Space that have a running thread. `goals` is `null` when the member's Space is not the Space the goals are bound to; `progress` is the mean progress of active and achieved objectives, `null` when there are none. The same `goals` counts arrive as `summary` in the Goals tree response. The service has no Remote namespace; a Host controller passes the member it already verified.

A loopback-only local profile can set `spaceId` to `$local`. Leave `automations.spaceId` unset or set it to `$local`. The organization pages wait until the local Owner is authorized for the only active Space, then save that Space ID in StorageDomain. Afterward they serve only the saved Space, even when another Space is created. If the saved Space is archived or the local Owner is no longer authorized there, the pages refuse access. Use explicit IDs for managed or shared deployments.

### Automation editor

Sign in to Space before opening the editor. A change in member identity or permissions clears the loaded rules, draft, and run history.

The editor needs [`automations`](../automations/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md). Nest its settings under `automations`. A null `automations.spaceId` uses the Goals `spaceId`, so a deployment that only sets `spaceId` still loads.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    spaceId: space-1
    automations:
      spaceId: null
      maxListedRules: 100
      maxRuns: 50
      maxFieldChars: 500
      samplePageLimit: 50
      maxActions: 10
      maxConditions: 20
```

Every call needs an active human member of that Space, kind `local-user` or `account`, who signed in through `space-peer-auth`. Agents are refused. The allowlist entries are `automationsPage/list`, `automationsPage/save`, `automationsPage/deleteRule`, `automationsPage/disable`, `automationsPage/test`, `automationsPage/history`, `automationsPage/listRevisions`, and `automationsPage/restoreRevision`. Create sets the authorizer to the caller. Update, delete, and a dry run require that same caller to still authorize the rule and to be able to write its scope page. A reader who is not the authorizer can list the rule and read its history. History omits runs on records the caller cannot currently read. `authorizerActive` is false when the authorizer can no longer write the scope. A missing page, a page in another Space, an inactive page, and a page the caller cannot read are the same not-found result, so a probe does not confirm that a rule exists.

The page edits a flat draft. A nested condition tree stays locked and is stored unchanged until the authorizer unlocks it, which clears the rows. A rule's scope page is fixed at creation: an update that submits another one is refused, and the editor shows it read-only. A rule can be bound to an organization team or a chat channel the member can see. The binding is catalog metadata and does not change matching or dispatch. The agent of an ask-resident action is chosen from readable residents when the resident registry is composed. A stored-enabled rule with the retired `signal` trigger is listed as unsupported; `disable` turns it off without rewriting it. While the editor holds unsaved input, the Automations page refuses to close its side sheet. `test` calls `ctx.automations.test` with one sample record and never calls `ingest`. A sample outside the rule's scope is an unmatched dry run. A rule that has not been saved cannot be tested. A legacy Space trigger is read-only. A stored rule with a `signal` trigger stays listed as inactive: the editor shows its fields read-only, offers no `signal` choice for another rule, and refuses to save the rule until you choose another trigger. Refresh keeps an edited draft and the revision it started from, so Save reports a conflict instead of overwriting a newer revision. Discard changes and reload drops the draft and that revision. A stored numeric `eq` or `neq` value, including exponent form, stays a number when saved unless the value is retyped as non-numeric text. After a new rule fails without a verdict, the page asks the user to refresh before retrying.

The Rule creator uses a native `automation-rule` Session. A verified local member reviews the recorded proposal, selects a writable page, and enables or discards the rule from the transcript. The Host reads the exact completed reply through Session Query. Approval creates an enabled rule without granting standing approval for external actions. The first decision persists and survives reloads. Space accounts outside the local product session can use the manual rule builder when they have write access.

This plugin registers no sidebar entry or main panel for the editor. It registers its rules with the `scheduleAutomationRules` registry of [`client-ui-schedule`](../../client/ui-schedule/README.md), whose Automations page lists them beside scheduled tasks under the Rules type and opens the editor in a side sheet. The sheet shows the rule name, a live trigger, condition, and action summary, and the editor fields; permission checks, read-only rules, the authorizer notice, and the dry run are unchanged. Each rule row reads Inactive when it is disabled, comes from a legacy trigger, uses the `signal` trigger, or has a lapsed authorizer. Without `client-ui-schedule` the rule provider does not mount and the other pages still do.

The Runs tab shows execution history. Revision history reads the engine’s durable snapshots and can restore an earlier version as a new revision when the current revision still matches. Hold to confirm deletion.

### Goals

Mount the Host plugin beside `objectives` and `space-peer-auth`, and mount its `/client` entry in a Web composition with slots, locale, layout, renderer, and sidebar. The Host configuration requires `spaceId`: a nonempty Space identity without whitespace. The objectives service has no per-record Space identity. Set an explicit Space ID or use the local-only `$local` binding described above.

The page reads on opening and on Refresh. A summary row shows the work metrics' goal counts: overall progress, active, at-risk, and unmeasured objectives. Each goal is a card with its owner, contributors, linked projects, dates, progress bar, and key results; filter chips narrow the list, and the empty state offers one action. Numeric and currency targets show current and goal values, boolean targets show completion, and task rates show percentages. Objective progress is the Host's weighted mean of its own key results; child objectives do not contribute to their parent's progress. Missing sources retain the last value with a visible warning; no-data results display an explicit notice. Open a history disclosure to read every retained sample, including its local date, value, and measurement state.

Active editors can create objectives with a preset duration or custom dates, and pick contributors from the active people and unarchived residents of the Space, and link Space projects they can read. The owner is not offered as a contributor. A linked project is shown only to members who can read it; saving a replacement list keeps links to projects the editor cannot read. A contributor who has since left stays listed as a former member until removed, and cannot be added again. Owners can change the title, status, and reporting period of their draft and active objectives. They can add key results in the objective editor, record check-ins, remove results they set, or delete an objective. Source tags identify manual measurements and results bound to a resolver.

An automatic key result measures the completion rate of active, non-cancelled tasks that inherit Space readership and whose current revision is readable by every active human member. The first measurement runs on creation. Later measurements follow the objective service's refresh schedule.

A goal has an optional description. Its owner and contributors post check-ins that record the author, text, the confidence assessed, and the time; posting applies that confidence to the goal. A check-in written by an agent is a draft that a contributor publishes or discards; only its author or the owner deletes a check-in, and deleting one leaves the confidence as it is. The card shows the newest check-in and folds the rest. Each key result shows its weight and who changed it last; the goal's progress is the weighted mean of those weights. A linked project shows its done and total tasks, its lead, and whether it is archived, when the viewer can read its workstream. Create takes the title, the description, and an optional first key result in one request, and a failed first key result leaves no goal behind. Owners set confidence from a check-in or the editor, and Space owners or admins can assign their own goals to another active human member. Archive hides a goal without prompting, keeps its key results and check-ins, and offers Undo; archived goals are listed under the goals and restored from there. Delete is permanent and needs the hold to confirm: it removes the goal's key results and check-ins, and a goal with sub-goals is refused.

### App center

The card is `app-center` on the Plugins page, order 48. It is not a Space-member route and is not on the space-peer-auth unary allowlist. A call is accepted only when the peer's principal kind is `owner`, the peer is still connected, space-peer-auth is mounted, and that lookup does not bind the peer to a Space member. Space member peers are also created with principal kind `owner`, so the member binding is the check that refuses them. A missing verifier refuses the call.

The card stores two volatile lists on this plugin. An MCP row names a server, an action class, and the residents allowed to use it. It does not store a command, environment, header, URL, or token. Those stay on the MCP client. When autonomy is mounted, a tool registered by the MCP client for a listed server uses the listed class, and a server that is not listed stays `external-send`. The server comes from the `mcpServer` field the MCP client sets on the tool definition, never from the tool name. A non-empty resident list admits only those residents: the autonomy gate rejects a call from any other resident at every level, and an empty list admits every resident. The list applies to resident Agents; other Agents do not pass the autonomy gate. Save results appear in a toast that stays visible if you leave the Plugins page. A sync row names an external tool, a field, and the owning side, `space` or `external`. Nothing copies values between the two sides.

Webhook rules, A2A exposure, information sources, and message connectors have no secret-free list or edit API here. The card shows a read-only notice for each and does not read their configuration. Connection secrets never reach the browser.

`maxServers` defaults to 32 (1–200), `maxResidents` to 24 (1–64), and `maxSyncFields` to 64 (1–200). `settingsNamespace`, when set, is the loader entry id used for settings writes; otherwise the card uses the entry that mounted this plugin. A write checks the owner, the revision fence, and the policy, then calls the settings service. Unknown fields, duplicate rows, and over-limit lists are refused and nothing is written. An invalid document in the plugin config prevents startup. An invalid document found after startup is withheld until the owner replaces it. This plugin turns off the generic settings form so the card is the editor.


### Accessibility and responsive behavior

Goals and Automations use native selects, inputs, disclosures, and labelled lists, so every control is keyboard operable in DOM order. The Goals tree is a named list. Each condition and action row in the editor is a named group (`Condition 1`, `Action 1`). Focus rings use `:focus-visible`; layouts adapt to the reading column. Goals and Automations accept a positive-integer `longListThreshold` prop (default 100; invalid values throw `GoalsDashboardsConfigError`). Above it, root objectives or run history use `content-visibility: auto`, so off-screen layout is skipped while items stay in the accessibility tree. Real-browser verification is not recorded; jsdom tests cover roles, labels, and CSS rules.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client mounts this package’s generated Remote methods before registering its pages.

The Host entry `apply` mounts `AppCenterController` on `appCenterPage`. The app center namespace is separate from `ctx.settings` and from autonomy. `read` and `replace` are the browser methods. `replace` rechecks the local owner before `settings.mutate`. A conflict or a policy rejection writes nothing. The browser keeps the draft when a save fails.

The `goalsPage` Remote namespace is separate from `ctx.objectives`. Every read rechecks verified membership and the configured Space before accessing the tree. Responses omit binding definitions and history actors. These shared objectives are visible to all verified members of the configured Space. Active human members with write roles can create objectives for themselves and add manual numerical key results to their own active or draft objectives. Only the objective owner can check in a manual result. Each measurement stores the verified member as its author. Failed queries show localized retry notices, and ordinary reload failures retain the previous tree. Authentication or Space denial withdraws the previous tree. Unmounting or replacing the port aborts the previous request and ignores its late result.

History is value history per key result, listed as samples, not reconstructed historical objective progress. Native disclosures retain keyboard access and narrow layouts wrap identity and title text. The macOS inset adds frame clearance to the page's 28px top padding.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: merged configuration and the controllers |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: the pages and the app center card, after the generated Host Remote is mounted |
| [`src/app-center/controller.ts`](src/app-center/controller.ts) | Owner-only app center controller and its settings writes |
| [`src/app-center/policy.ts`](src/app-center/policy.ts) | MCP and field-ownership checks, with no secret fields |
| [`src/app-center/mount.ts`](src/app-center/mount.ts) | Plugins page registration |
| [`src/goals/controller.ts`](src/goals/controller.ts) | Goals controller and its Space binding |
| [`src/goals/metrics.ts`](src/goals/metrics.ts) | `ctx.workMetrics` service and goal counts |
| [`src/automations/controller.ts`](src/automations/controller.ts) | Automation editor controller and its configuration |
| [`src/automations/mount.ts`](src/automations/mount.ts) | Dictionary and rule provider registration |
| [`src/automations/Automations.tsx`](src/automations/Automations.tsx) | Editor page |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Space](../../workspace/space/README.md) owns the pages and projects that goals link to.
- [Space peer authentication](../space-peer-auth/README.md) owns the exact unary proof allowlist and verified member identity.
- [Objectives](../objectives/README.md) owns the records a goal card summarizes.
- [Automations](../automations/README.md) owns stored rules, dry runs, and dispatch. This page does not replace `ctx.automations`.
- [Experimental packages](../README.md) explains incubation status.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

Work metrics:

- Counts use the records the member can read now. They are not a historical series.
- A dashboard stored by an earlier release stays in the Space as a content page with the dashboard media type; nothing renders it as a dashboard.

Goals:

- Objectives have no Space field or record-level permissions. Configure one Space for the Host's entire shared collection; do not mix private goals into it.
- Human owner names come from the Space registry. Agent and circle owner labels use their stored identities.
- The page refreshes on opening, after writes, and on explicit reload. Measurement notices reflect the last stored state.
- Historical objective progress is unavailable; each key result displays its retained value history.

Automation editor:

- Conditions on the page are a flat all/any list. A nested tree stays locked until the authorizer unlocks it, which clears the rows. Create ignores the lock because there is no stored tree.
- Member, label, and day lists are comma-separated. A name that contains a comma does not round-trip.
- One Space. A null `automations.spaceId` uses the Goals `spaceId`.
- A dry run never performs an action. Scope cannot change after create. A legacy Space trigger cannot be edited here.
- List, page, action, and condition counts stop at the configured caps.
- The controller compares the revision it just read. The engine update has no expected revision; a change during that write is reported as invalid, and this package does not parse engine messages.
- A cancelled save or delete may already have been stored. The next list shows it.
- Only human members (`local-user` and `account`) may call. Agents are refused.

App center:

- **Owner only** — Space members are refused even though their peer principal kind is `owner`. The card is not on the unary allowlist.
- **No connection secrets** — commands, headers, tokens, and keys stay on the owning plugins and are not fields of this document.
- **Allow-list needs autonomy** — resident ids are applied only while the autonomy plugin is mounted and only to resident Agents.
- **Read-only integrations** — webhooks, A2A exposure, information sources, and message connectors have no secret-free list API on this branch.
- **Declaration only** — a sync row names the owning side and does not run a sync.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Host and browser entries have separate compiler configurations. The controller reads Space through the injected registry and matches ledger errors by name. It does not import the ledger implementation. This package shares its directory with the pages of the same capability, each in its own `src/<page>` folder. The Goals controller adapts existing objective data and owns no persistence or refresh timer. The app center lists are volatile fields of this plugin because the MCP client does not store an action class or a resident allow-list. `appCenterPage` stays off the Space-member unary allowlist. The generic settings form is disabled so the card remains the only editor. `editorSpaceId` uses `automations.spaceId` when it is set and otherwise the Goals `spaceId`. Shared registration files stay additive so another page in this package can merge beside the editor.

</details>
