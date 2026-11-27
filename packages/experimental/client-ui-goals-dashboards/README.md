---
description: "View shared objectives, read dashboard pages, and edit owner-only MCP and field-ownership policy."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

This plugin serves two Web panels, an Automations page rule provider, and one owner-only settings card. Goals reads the objective tree and key results, and shows each goal with its owner, contributors, dates, and days left. Dashboards read cards on a Space content page. The automation editor writes a trigger, flat conditions, and actions, dry-runs a sample, and reads run history. The app center records MCP action classes, allowed residents, and which side owns each external field. Page reads recheck Space access. The app center rechecks the local Host owner. The Host serves `goalsPage`, `dashboardPage`, `automationsPage`, and `appCenterPage`.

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

Mount the Host plugin beside Space, space-peer-auth, objectives, residents, and automations. A missing service fails at load. Settings, autonomy, workforce, organization, and Space chat are read when mounted and are not required. Mount its `/client` entry in a Web composition with slots, locale, layout, renderer, sidebar, and the Plugins page to add the Goals, Dashboards, and automation editor sidebar entries and the app center card. Each browser page waits for its Remote namespace and stays idle until the Host controller is mounted.

### Dashboards

A dashboard with measurable cards can save its first summary. **Draft with an agent** opens a native Session with current authorized measurements. Review and copy the answer, then use the return action to save it. The Host records the dashboard as the source of the first summary and retains existing sources on rewrite. Built-in task states in charts follow the active locale. Objective labels retain their authored text. A completed Trash keeps its Undo available across the Space access refresh. If cards have no measured data, the Host refuses creation.

Dashboard pages need no Space id: every page belongs to the caller's Space. `maxCards` defaults to 24, `maxTitleLength` to 80, `maxSummaryLength` to 4000, `maxSources` to 16, and `taskSampleLimit` to 200. Raise a limit in cordis.yml when a deployment needs a larger document or sample.

The list shows readable dashboard titles, summaries, and card types. Each tile previews the first chart with its current values available to the caller. Open a dashboard to see its current cards, or use New dashboard to create an empty one. A failed reload keeps the previous page. Authentication or authorization failure withdraws it. Unmounting or replacing the port aborts the previous request.

A line card can show up to 64 manual check-ins from the last seven days. Each point uses the recorded timestamp and the current target. A card with no measurements shows an empty-state message.

Summary cards show the author's current Space display name when available and the generation time in UTC, formatted in the active language.

Members with write access can add live card types, change their order, remove cards, edit an existing summary, or move the page to Trash. Undo restores the trashed dashboard and its revisions while access is still valid. New dashboards start private. Authorized sharers can enable Space-member reads on dashboards that inherit Space access. Turning sharing off removes inherited reads. Ownership and explicit grants follow the Space access policy.

The Space pulse shows completed tasks, mean objective progress, automation rule health (enabled rules and the success share of runs finished in the last seven days; scheduled tasks are not counted), and open tasks assigned to agents. A capability that is not composed shows as unavailable, not zero. A metric opens its readable source records in the shell side peek, which reads its own copy and withdraws it when access changes; Expand opens the owning panel. The page registers a breadcrumb for itself and the open dashboard. A stored `workforce` card is unavailable without the workforce service.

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

The page reads on opening and on Refresh. Numeric and currency targets show current and goal values, boolean targets show completion, and task rates show percentages. Objective progress is the Host's weighted mean of its own key results; child objectives do not contribute to their parent's progress. Missing sources retain the last value with a visible warning; no-data results display an explicit notice. Open a history disclosure to read every retained sample, including its local date, value, and measurement state.

Active editors can create objectives with a preset duration or custom dates, and pick contributors from the active people and unarchived residents of the Space. The owner is not offered as a contributor. A contributor who has since left stays listed as a former member until removed, and cannot be added again. Owners can change the title, status, and reporting period of their draft and active objectives. They can add key results in the objective editor, record check-ins, remove results they set, or delete an objective. Source tags identify manual measurements and results bound to a resolver.

An automatic key result measures the completion rate of active, non-cancelled tasks that inherit Space readership and whose current revision is readable by every active human member. The first measurement runs on creation. Later measurements follow the objective service's refresh schedule.

Owners can set confidence and add check-in notes, and Space owners or admins can assign their own goals to another active human member. Deleting a leaf moves it out of the visible tree. Undo restores its status and measurements.

### App center

The card is `app-center` on the Plugins page, order 48. It is not a Space-member route and is not on the space-peer-auth unary allowlist. A call is accepted only when the peer's principal kind is `owner`, the peer is still connected, space-peer-auth is mounted, and that lookup does not bind the peer to a Space member. Space member peers are also created with principal kind `owner`, so the member binding is the check that refuses them. A missing verifier refuses the call.

The card stores two volatile lists on this plugin. An MCP row names a server, an action class, and the residents allowed to use it. It does not store a command, environment, header, URL, or token. Those stay on the MCP client. When autonomy is mounted, a tool registered by the MCP client for a listed server uses the listed class, and a server that is not listed stays `external-send`. The server comes from the `mcpServer` field the MCP client sets on the tool definition, never from the tool name. A non-empty resident list admits only those residents: the autonomy gate rejects a call from any other resident at every level, and an empty list admits every resident. The list applies to resident Agents; other Agents do not pass the autonomy gate. Save results appear in a toast that stays visible if you leave the Plugins page. A sync row names an external tool, a field, and the owning side, `space` or `external`. Nothing copies values between the two sides.

Webhook rules, A2A exposure, information sources, and message connectors have no secret-free list or edit API here. The card shows a read-only notice for each and does not read their configuration. Connection secrets never reach the browser.

`maxServers` defaults to 32 (1–200), `maxResidents` to 24 (1–64), and `maxSyncFields` to 64 (1–200). `settingsNamespace`, when set, is the loader entry id used for settings writes; otherwise the card uses the entry that mounted this plugin. A write checks the owner, the revision fence, and the policy, then calls the settings service. Unknown fields, duplicate rows, and over-limit lists are refused and nothing is written. An invalid document in the plugin config prevents startup. An invalid document found after startup is withheld until the owner replaces it. This plugin turns off the generic settings form so the card is the editor.


### Accessibility and responsive behavior

Dashboards, Goals, and Automations use native selects, inputs, disclosures, and labelled lists, so every control is keyboard operable in DOM order. Dashboard cards are labelled regions, and a line chart is an image with a text alternative. The Goals tree is a named list. Each condition and action row in the editor is a named group (`Condition 1`, `Action 1`). Focus rings use `:focus-visible`; layouts adapt to the reading column. Dashboards, Goals, and Automations accept a positive-integer `longListThreshold` prop (default 100; invalid values throw `GoalsDashboardsConfigError`). Above it, cards, root objectives, or run history use `content-visibility: auto`, so off-screen layout is skipped while items stay in the accessibility tree. Real-browser verification is not recorded; jsdom tests cover roles, labels, and CSS rules.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `dashboardPage` Remote namespace is separate from objectives and workforce. The browser uses `list`, `get`, `create`, `edit`, and `setTrashed`. Edit applies one card change against the expected head and preserves other card definitions on the Host. `save` replaces the complete document, and `rewriteSummary` is available for a routine duty. `rewriteSummary` stamps the authenticated member and the current time onto one agent-summary card. A caller who cannot read a page receives the same not-found result as a missing page. Tasks, embeds, and summary sources that the caller cannot read are omitted or marked denied without their titles. Objective cards read the shared objectives only for members of the Goals `spaceId`; other viewers see an unavailable card. Objective and workforce failures become an unavailable card. An aborted read still rejects the whole request.

Cards live in the revision text of a content page whose media type is `application/vnd.cantilune.dashboard+json`. This package does not add a page kind. The saved database view kind `dashboard` is unchanged and still stores no config. A stored revision can hold a `signal-radar` card, a kind nothing writes: reads validate and leave it out, the revision text and its history stay unchanged, and a write that contains one is refused. The next saved revision does not contain the card. The Host parser is a copy of the Space parser so this package does not take a runtime dependency on the ledger. A contract test compares them. Principals of kind `local-user`, `account`, or `agent` may call. `automation` may not. A routine that rewrites a summary must present a verified member peer.

The sidebar entry is `dashboards`, order 14. The editor has no entry of its own. Native controls keep keyboard access. The card grid collapses to one column at 390px. The editor stacks fields and wraps history in the reading column. The macOS inset adds frame clearance to the page's 28px top padding. Hover styles apply only when the device supports hover.

The Client mounts this package’s generated Remote methods before registering its pages.

The Host entry `apply` mounts `AppCenterController` on `appCenterPage`. The app center namespace is separate from `ctx.settings` and from autonomy. `read` and `replace` are the browser methods. `replace` rechecks the local owner before `settings.mutate`. A conflict or a policy rejection writes nothing. The browser keeps the draft when a save fails.

The `goalsPage` Remote namespace is separate from `ctx.objectives`. Every read rechecks verified membership and the configured Space before accessing the tree. Responses omit binding definitions and history actors. These shared objectives are visible to all verified members of the configured Space. Active human members with write roles can create objectives for themselves and add manual numerical key results to their own active or draft objectives. Only the objective owner can check in a manual result. Each measurement stores the verified member as its author. Failed queries show localized retry notices, and ordinary reload failures retain the previous tree. Authentication or Space denial withdraws the previous tree. Unmounting or replacing the port aborts the previous request and ignores its late result.

Sparklines plot persisted values against their sample times, break at missing-source or no-data samples, and render single samples as dots. History is value history per key result, not reconstructed historical objective progress. Native disclosures retain keyboard access and narrow layouts wrap identity and title text. The macOS inset adds frame clearance to the page's 28px top padding.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: merged configuration and the controllers |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: the pages and the app center card, after the generated Host Remote is mounted |
| [`src/app-center/controller.ts`](src/app-center/controller.ts) | Owner-only app center controller and its settings writes |
| [`src/app-center/policy.ts`](src/app-center/policy.ts) | MCP and field-ownership checks, with no secret fields |
| [`src/app-center/mount.ts`](src/app-center/mount.ts) | Plugins page registration |
| [`src/goals/controller.ts`](src/goals/controller.ts) | Goals controller and its Space binding |
| [`src/automations/controller.ts`](src/automations/controller.ts) | Automation editor controller and its configuration |
| [`src/automations/mount.ts`](src/automations/mount.ts) | Dictionary and rule provider registration |
| [`src/automations/Automations.tsx`](src/automations/Automations.tsx) | Editor page |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Space](../../workspace/space/README.md) stores the content page and its revision text.
- [Space peer authentication](../space-peer-auth/README.md) owns the exact unary proof allowlist and verified member identity.
- [Objectives](../objectives/README.md) and [workforce](../workforce/README.md) own the records a dashboard card summarizes.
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

- Burndown and workload use the tasks the caller can read now. They are not a historical series.
- A task sample stops at `taskSampleLimit`. The card says the sample is capped.
- Workforce rows count only residents whose persona page is in the caller's Space and readable now.
- Card ids, titles, authors, and source ids share `maxTitleLength`. A deployment with longer ids raises that limit.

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

Host and browser entries have separate compiler configurations. The controller reads Space through the injected registry and matches ledger errors by name. It does not import the ledger implementation. Do not add a `dashboard` page kind to the domain schema; old readers would reject the record. The flat saved-view kind `dashboard` stays a view with no config. This package shares its directory with the pages of the same capability, each in its own `src/<page>` folder. The Goals controller adapts existing objective data and owns no persistence or refresh timer. The app center lists are volatile fields of this plugin because the MCP client does not store an action class or a resident allow-list. `appCenterPage` stays off the Space-member unary allowlist. The generic settings form is disabled so the card remains the only editor. `editorSpaceId` uses `automations.spaceId` when it is set and otherwise the Goals `spaceId`. Shared registration files stay additive so another page in this package can merge beside the editor.

</details>
