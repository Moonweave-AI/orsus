---
description: "Enable team collaboration, tools, and the Web roster and task board with one experimental bundle."
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-agent-team-profile

English | [中文](README.zh.md)

## Summary

`orsus-experimental-agent-team-profile` enables [Agent Teams](../agent-team/README.md) collaboration, tools, and Web UI with one bundle for profiles that do not include the shipped workspace layer. Delegate work to teammates and view members, shared tasks, and teammate sessions. Ordinary subagent delegation and overlapping global child controls are disabled; Workflow can still create fresh children. The shipped Web and Desktop composition already mounts Agent Teams through [`org-system-profile`](../org-system-profile/README.md); install this bundle on `headless` or a custom `orsus-base` profile.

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

### Install into a profile

Add the package to an initialized profile, then run a task that asks the Lead to delegate work:

```sh
orsus plugin --profile headless add @moonweaveai/orsus-experimental-agent-team-profile
orsus --profile headless "Use Agent Teams to split this task between two teammates, wait, and summarize."
```

The profile must already contain `@moonweaveai/orsus-base`, whose Subagent services and provider rows this layer consumes. Removing the package with `orsus plugin --profile <name> remove @moonweaveai/orsus-experimental-agent-team-profile` removes the bundle from the profile's ordered layer list.

Web and Desktop already include these rows through `@moonweaveai/orsus-experimental-org-system-profile`, and loading a profile with that workspace layer drops any redundant `@moonweaveai/orsus-experimental-agent-team-profile` bundle selection automatically while leaving `dependencies` untouched. For a custom Web profile without the workspace layer, add this package explicitly:

```sh
orsus plugin --profile custom-web add @moonweaveai/orsus-experimental-agent-team-profile
```

User patches targeting `ui-agent-team`, `agent-team`, or `tool-agent-team` apply in both compositions.

### What you get

The layer adds the Agent Teams domain and its scoped creation, roster, messaging, interruption, waiting, and task-board tools. Direct delegation uses `spawn_teammate`, which supports fresh and fork context. The `subagent` and `subagent_fork` tools and overlapping global child controls are disabled. Workflow retains the base profile’s `spawn` provider, while the underlying Subagent services and both providers remain available to teammates and workflow.

In Web and Desktop conversations, the [Team UI](../client-ui-agent-team/README.md) displays the member roster and shared task board and opens teammate sessions. The same bundle switch controls the tools and browser UI. The Plugins page reads the bundle's [icon](icon.svg) from its `package.json.icon` declaration, including while the bundle is disabled.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package's runtime content is [`cordis.patch.yml`](cordis.patch.yml). Applied after `orsus-base`, the patch disables `tool-subagent-control`, `tool-subagent-list-agents`, `tool-subagent`, and `tool-subagent-fork`, and inserts the Team service, tools, and UI with explicit providers and limits. The UI plugin has an inert Host entry; only the Web Client loader mounts its browser entry, so headless needs no Web server.

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Ordered patch over `orsus-base` |
| [`src/index.ts`](src/index.ts) | Empty module entry; the patch is the runtime content |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — incubation status and publication policy.
- [Agent Teams service](../agent-team/README.md) — durable roster and task board, plus direct messaging.
- [Agent Teams tools](../tool-agent-team/README.md) — the Team-scoped model tool surface.
- [Agent Teams browser UI](../client-ui-agent-team/README.md) — roster, task board, and teammate session navigation.
- [Base bundle](../../bundle/base/README.md) — the profile layer this patch extends.

-----

<a id="model-experience"></a>
## Model Experience

### Team policy and tools

#### What the model sees

The Team policy and schemas belong to [`@moonweaveai/orsus-experimental-tool-agent-team`](../tool-agent-team/README.md). This bundle changes composition only: Team-scoped `list_agents`, `send_message`, and `interrupt_agent` replace the disabled global continuable-child controls. `spawn_teammate` is the direct delegation tool. Workflow’s `agent()` calls create fresh one-shot children; their prompts must contain the context needed for their tasks.

#### Token effect

The bundle adds the Team policy and tool schemas described by `@moonweaveai/orsus-experimental-tool-agent-team`; it adds no prompt text of its own.

#### KV Cache effect

The shared system prompt and tool schemas remain prefix-stable while the bundle patch and configured tool schemas remain unchanged. Team identity is appended through runtime-context snapshots; [Team tools](../tool-agent-team/README.md#model-experience) define snapshot reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Covered by the workspace layer** — Web and Desktop mount Agent Teams through `org-system-profile` and drop this bundle from workspace-enabled profile bundle lists; `headless`, `sdk`, and `acp` profiles do not enable it unless added explicitly.
- **Workflow child tools** — the [Team tool visibility limitation](../tool-agent-team/README.md#known-limitations-and-deferred-work) also applies to workflow children.
- **Shared checkout** — every teammate observes the same working directory; this bundle adds no worktree isolation or filesystem locking.
- **Preset-scoped child controls** — Web presets can still mount continuable Subagent controls in their own scope; this top-level bundle does not replace those registrations.
- **Base profile required** — the patch depends on row ids and Subagent providers supplied by `orsus-base`; it is not a standalone profile.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
