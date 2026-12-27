---
description: "Experimental workspace bundle selected by the shipped Web template and Desktop: residents, org, workforce enforcement, duties, objectives, automations, budgets, Space chat, and the organization Web pages."
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-org-system-profile

English | [中文](README.zh.md)

## Summary

`orsus-experimental-org-system-profile` is the workspace layer shipped in the `web` profile template and the Desktop application. It mounts the [organization system](../org/README.md): the resident stack together with the Host services for organization, workforce enforcement, duties, objectives, automations, Space chat, and the bus tools. It also mounts the Web pages: Home, Inbox, Planner, Org, Residents, Chat, Knowledge, Customize, Files, the command palette, and Goals, Dashboards, and Automations. Defaults are conservative: no agent is created without a human, and no HTTP host is reachable from an automation.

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

When the Desktop profile runs with Electron IPC, authorized host browser tools and the dock use the same isolated agent tab. Container and remote targets retain the browser in their bound environment. A missing desktop tab provider blocks host navigation in this mode.

The role templates use the `resident` Agent preset. It offers the bundled skills, the skill reader, shell, file, file search and web tools, and Session task tracking. Each approved charter selects its plugins, skills and configured MCP servers, and [plugin permissions](../autonomy/README.md) decide which calls run.

The automation rule creator uses a dedicated persona to draft the event, conditions and actions. The user reviews the proposal and selects its Space before enabling it. The locked `automation-rule` preset drafts schedules and resident instructions with tool execution disabled.

### Install into a profile

The shipped `web` template and the Desktop application select this bundle automatically (`WORKSPACE_BUNDLES`), and opening a stored profile that lists `@moonweaveai/orsus-web-app` inserts it behind that layer:

```sh
orsus web
orsus --profile web --dump-default-config
```

To create a custom Web profile or link a local checkout copy over it after running `pnpm run build:artifacts`:

```sh
orsus custom --from-default-profile web
```

The profile layers `@moonweaveai/orsus-base` and `@moonweaveai/orsus-web-app` ahead of this bundle to supply storage, Space, Connection, the agent preset registry, and the Web client.

### Environment settings

A bundle patch carries no per-user values, so the bundle reads these variables when the rows load. Each has a safe default.

| Variable | Default | Effect |
|---|---|---|
| `ORSUS_ORG_OWNER_PRINCIPAL` | Local Space owner | Human principal that receives escalations from Org. |
| `ORSUS_ORG_TRIAGE_MODEL` | `orsus-official/deepseek-flash` | Low-cost model route that `duty` uses to triage events for a resident. Booting with no residents makes no model call. |
| `ORSUS_WATCHDOG_TOKEN` | unset | The `watchdog` row stays disabled until this credential is set. Also set `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT`; the [watchdog](../watchdog/README.md#use-this-package) row fails at load without a valid expiry. |

### What you get

| Rows | Packages | Role |
|---|---|---|
| `resident`, `autonomy`, `human-inbox`, `memory-pipeline`, `tool-memory`, `tool-resident`, `space-peer-auth`, `resident-profile-controller` | [`resident`](../resident/README.md), [`autonomy`](../autonomy/README.md), [`human-inbox`](../human-inbox/README.md), [`memory-pipeline`](../memory-pipeline/README.md), [`tool-memory`](../tool-memory/README.md), [`tool-resident`](../tool-resident/README.md), [`space-peer-auth`](../space-peer-auth/README.md), [`resident-profile-controller`](../resident-profile-controller/README.md) | Residents, memory with profile-local legacy discovery, human approvals (`verifyHumanPrompts` enabled), and the profile controller. |
| `org`, `workforce` | [`org`](../org/README.md), [`workforce`](../workforce/README.md) | Circles and roles; admission, credential grants, and access revocation over stored lifecycle records. `workforce` lists `ORSUS_API_KEY` as readable by residents without a grant; every other credential needs a grant. |
| `duty` | [`duty`](../duty/README.md) | Event admission for residents. Heartbeat every 60 minutes, at most 100 activations a day across residents, 2 open threads per resident, 14 digest-only days. |
| `objectives` | [`objectives`](../objectives/README.md) | Shared objectives. |
| `environment`, `environment-binding` | [`environment`](../environment/README.md) | Agent environments, and a default `host` binding for every Agent with a logged `environment/bound` event. Residents opt into `own` or `project` environments through the charter. |
| `automations` | [`automations`](../automations/README.md) | Rules with no allowed HTTP host. |
| `budget`, `agent-bus`, `space-chat` | [`budget`](../budget/README.md), [`agent-bus`](../agent-bus/README.md), [`space-chat`](../space-chat/README.md) | Spend ledger and breaker with account backfill for existing residents (5 USD a day unless the charter sets a limit), bounded resident messaging (6 hops, 30 messages an hour per pair), and Space channels. |
| `watchdog` | [`watchdog`](../watchdog/README.md) | Host side of the independent monitor; off without `ORSUS_WATCHDOG_TOKEN`. |
| `tool-agent-bus` | [`tool-agent-bus`](../tool-agent-bus/README.md) | Model tools for bus messages. |
| `client-ui-home-inbox` | [`client-ui-home-inbox`](../client-ui-home-inbox/README.md) | Sidebar pages Home, Inbox, and Planner. |
| `client-ui-space-views`, `client-ui-command-palette` | [`client-ui-space-views`](../client-ui-space-views/README.md), [`client-ui-command-palette`](../client-ui-command-palette/README.md) | Space saved-view renderers and the command palette. |

Override any value through a user patch targeting the row id. A value outside a package's validated `Config` fails when the row loads. The `resident` row sets `requireBudgetAdmission` and `requireWorkforceAdmission`, so residents are refused while either owner is absent. Application startup fails when the composed `budget` or `workforce` entry does not load.

Resident Sessions cannot read Harness secret and state files, and their shell commands run only where the sandbox can enforce that: macOS, or Linux with bubblewrap. See [resident read isolation](../resident/README.md).

### Web pages

On this tree the sidebar navigation gains Home, Inbox, Planner, and Chat rows and an Organization group of Org chart, Residents, and Workforce. Goals joins an Insights group, and Automations and the App center appear, once the organization is bound to its Space. Projects & tasks and Scheduled tasks sit in a Work group. The navigation and the Workspace and Session list split the sidebar 7:13; see [`ui-sidebar`](../../client/ui-sidebar/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Docker environments use the [Host egress service](../environment-egress/README.md) through the administrative tunnel. If that service is missing, the profile refuses outbound provisioning instead of assigning an unrestricted bridge.

<details>
<summary>Implementation internals — click to expand</summary>

The package's runtime content is [`cordis.patch.yml`](cordis.patch.yml). Rows are listed after the services they inject, so a reader sees the dependency order; Cordis starts each row when its injected services exist. Rows whose services come from the Web application (`space-peer-auth`, `resident-profile-controller`, the Space-bound pages) stay pending on a profile without them, such as `headless`. A client package shares one row between its Host controller and its browser entry, and each page row mounts a generated Remote before it registers its page. The test [`profile.spec.ts`](tests/profile.spec.ts) checks the resident-stack rows and order, and validates every row's resolved config against its package schema with and without the environment settings.

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Ordered patch over `orsus-base` and `orsus-web-app` |
| [`src/index.ts`](src/index.ts) | Empty module entry; the patch is the runtime content |
| [`tests/profile.spec.ts`](tests/profile.spec.ts) | Row order, resident-stack composition, config validation, conservative limits |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — incubation status and publication policy.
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

- **Non-Web starts omit it** — `headless`, `sdk`, `sdk-minimal`, and `acp` templates do not select this bundle.
- **Goals pages need a Space** — A loopback Host persists its first unambiguous, owner-authorized Space. Archiving it suspends access. An explicit `ORSUS_ORG_SPACE_ID` selects the Space for a shared Host.
- **Web interface layer required** — Space and Connection come from `@moonweaveai/orsus-web-app`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
