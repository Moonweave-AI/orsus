---
description: "Experimental bundle that mounts the organization system on a Web or Desktop profile: residents, org, workforce, duties, objectives, task market, rituals, automations, budgets, Space chat, and the Web pages that activate today."
kind: "package-bundle"
---

# @moonweaveai/dsh-experimental-org-system-profile

English | [中文](README.zh.md)

## Summary

`dsh-experimental-org-system-profile` adds the whole [organization system](../org/README.md) to an initialized Web or Desktop profile with one `dsh plugin add`. It repeats every row of [`org-profile`](../org-profile/README.md) and adds the Host services for organization, workforce, duties, objectives, the task market, rituals, automations, Space chat, A2A, and the workforce and bus tools. It also mounts the Web pages: Home, Inbox, Planner, Org, Residents, Chat, Knowledge, the command palette, and Goals, Dashboards, and Automations. Defaults are conservative: no resident is hired without a human, no HTTP host is reachable from an automation, and A2A opens no listener.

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

The role templates use the `resident` Agent preset. It offers the bundled skills, the skill reader, shell, file, file search and web tools, and Session task tracking. Each approved charter selects its plugins, skills and configured MCP servers, and [plugin permissions](../autonomy/README.md) decide which calls run.

The automation rule creator uses a dedicated persona to draft the event, conditions and actions. The user reviews the proposal and selects its Space before enabling it.

### Install into a profile

Remove `@moonweaveai/dsh-experimental-org-profile` first when the profile has it: this bundle repeats its rows, so the row ids collide. Then add the bundle to an initialized Web or Desktop profile and start it:

```sh
dsh plugin --profile web add @moonweaveai/dsh-experimental-org-system-profile
dsh --profile web
```

Use `--profile desktop` for the desktop profile. From a source checkout, run `pnpm run build:artifacts` once, then add the package by path:

```sh
dsh plugin --profile web add link:/absolute/path/to/cantilune/packages/experimental/org-system-profile
```

The profile must already contain `@moonweaveai/dsh-base` and `@moonweaveai/dsh-web-app`, which supply storage, Space, Connection, the agent preset registry, and the Web client. `dsh plugin --profile web remove @moonweaveai/dsh-experimental-org-system-profile` removes the layer.

### Environment settings

A bundle patch carries no per-user values, so the bundle reads these variables when the rows load. Each has a safe default.

| Variable | Default | Effect |
|---|---|---|
| `DSH_ORG_OWNER_PRINCIPAL` | Local Space owner | Human principal that receives escalations from Org, Workforce, and Rituals. |
| `DSH_ORG_TRIAGE_MODEL` | `cantilune-official/deepseek-flash` | Low-cost model route that `duty` uses to triage events for a resident. Booting with no residents makes no model call. |
| `DSH_WATCHDOG_TOKEN` | unset | The `watchdog` row stays disabled until this credential is set. Also set `DSH_WATCHDOG_TOKEN_EXPIRES_AT`; the [watchdog](../watchdog/README.md#use-this-package) row fails at load without a valid expiry. |

### What you get

| Rows | Packages | Role |
|---|---|---|
| `resident`, `autonomy`, `human-inbox`, `memory-sqlite`, `tool-memory`, `tool-resident`, `space-peer-auth`, `resident-profile-controller` | [`org-profile`](../org-profile/README.md) rows; `autonomy` also sets `verifyHumanPrompts` | Residents, memory, human approvals, and the profile controller. |
| `org`, `workforce` | [`org`](../org/README.md), [`workforce`](../workforce/README.md) | Circles and roles; requisitions, probation, scorecards, and offboarding. The assembler provisions approved hires in the bound Space using the selected role template. Approved offboarding hands off open work, creates a private draft for owner review, revokes access, and archives the resident. Limits: 2 hires a week, 12 members per circle. |
| `duty` | [`duty`](../duty/README.md) | Event admission for residents. Heartbeat every 60 minutes, at most 100 activations a day across residents, 2 open threads per resident, 14 digest-only days. |
| `objectives`, `task-market` | [`objectives`](../objectives/README.md), [`task-market`](../task-market/README.md) | Shared objectives, and bids and awards. |
| `rituals`, `automations` | [`rituals`](../rituals/README.md), [`automations`](../automations/README.md) | Standups and reviews; rules with no allowed HTTP host. |
| `budget`, `agent-bus`, `space-chat`, `a2a` | [`budget`](../budget/README.md), [`agent-bus`](../agent-bus/README.md), [`space-chat`](../space-chat/README.md), [`a2a`](../a2a/README.md) | Spend ledger and breaker with account backfill for existing residents (5 USD a day unless the charter sets a limit), bounded resident messaging (6 hops, 30 messages an hour per pair), Space channels, and an A2A client that requires Workforce admission, with no server, caller, or peer. |
| `watchdog` | [`watchdog`](../watchdog/README.md) | Host side of the independent monitor; off without `DSH_WATCHDOG_TOKEN`. |
| `tool-workforce`, `tool-agent-bus` | [`tool-workforce`](../tool-workforce/README.md), [`tool-agent-bus`](../tool-agent-bus/README.md) | Model tools for workforce actions and bus messages. |
| `client-ui-home-inbox` | [`client-ui-home-inbox`](../client-ui-home-inbox/README.md) | Sidebar pages Home, Inbox, and Planner. |
| `client-ui-space-views`, `client-ui-command-palette` | [`client-ui-space-views`](../client-ui-space-views/README.md), [`client-ui-command-palette`](../client-ui-command-palette/README.md) | Space saved-view renderers and the command palette. |

Override any value through a user patch targeting the row id. A value outside a package's validated `Config` fails when the row loads. The `resident` row sets `requireBudgetAdmission` and `requireWorkforceAdmission`, so residents are refused while either owner is absent. Application startup fails when the composed `budget` or `workforce` entry does not load.

### Web pages

On this tree the sidebar navigation gains Home, Inbox, Planner, and Chat rows and an Organization group of Org chart, Residents, and Workforce. Goals and Dashboards join an Insights group, and Automations and the App center appear, once the organization is bound to its Space. Projects & tasks and Scheduled tasks sit in a Work group. The navigation and the Workspace and Session list split the sidebar 7:13; see [`ui-sidebar`](../../client/ui-sidebar/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package's runtime content is [`cordis.patch.yml`](cordis.patch.yml). Rows are listed after the services they inject, so a reader sees the dependency order; Cordis starts each row when its injected services exist. Rows whose services come from the Web application (`space-peer-auth`, `resident-profile-controller`, the Space-bound pages) stay pending on a profile without them, such as `headless`. A client package shares one row between its Host controller and its browser entry, and each page row mounts a generated Remote before it registers its page. The test [`profile.spec.ts`](tests/profile.spec.ts) keeps the `org-profile` rows identical, validates every row's resolved config against its package schema with and without the environment settings, and checks the order.

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Ordered patch over `dsh-base` and `dsh-web-app` |
| [`src/index.ts`](src/index.ts) | Empty module entry; the patch is the runtime content |
| [`tests/profile.spec.ts`](tests/profile.spec.ts) | Row order, parity with `org-profile`, config validation, conservative limits |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — incubation status and publication policy.
- [Org profile](../org-profile/README.md) — the resident layer this bundle repeats.
- [Duty](../duty/README.md) — event admission and the triage model.
- [Watchdog](../watchdog/README.md) — credential setup for the Host side.
- [Web application bundle](../../bundle/web-app/README.md) — the profile layer this patch extends.

<a id="model-experience"></a>
## Model Experience

None, as the bundle delegates model prompts and tools to the configured plugins.

#### KV Cache effect

The bundle adds no request tokens by itself; the mounted packages add their tool schemas and context blocks, which stay prefix-stable while the patch and the configured limits stay unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Opt-in only** — the package is not part of the installation's bundled set and no shipped profile enables it.
- **Goals pages need a Space** — A loopback Host persists its first unambiguous, owner-authorized Space. Archiving it suspends access. An explicit `DSH_ORG_SPACE_ID` selects the Space for a shared Host.
- **Web profile required** — Space and Connection come from the Web application bundle.
- **Replaces `org-profile`** — the two bundles cannot be selected together.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
