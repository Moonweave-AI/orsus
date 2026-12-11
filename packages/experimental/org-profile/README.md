---
description: "Experimental profile layer for resident agents, long-term memory, human approvals, and resident profiles."
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-org-profile

English | [中文](README.zh.md)

## Summary

`orsus-experimental-org-profile` gives agents durable [resident](../resident/README.md) identities, [zero-Docker embedded long-term memory](../memory-pipeline/README.md), and a [human inbox](../human-inbox/README.md) for approval requests. Apply the bundle to an initialized Web profile to use the memory and charter tools and the [Space-authenticated resident profile](../resident-profile-controller/README.md).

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

Add the package to an initialized Web profile, then start it:

```sh
dsh plugin --profile web add @moonweaveai/orsus-experimental-org-profile
dsh --profile web
```

The profile must already contain `@moonweaveai/orsus-base` and `@moonweaveai/orsus-web-app`, which supply storage, the agent preset registry, Space, and Connection. `dsh plugin --profile web remove @moonweaveai/orsus-experimental-org-profile` removes the layer from the profile's ordered bundle list. Open the command palette and start with `@` to ask the provisioned knowledge assistant from a verified Space member login.

### What you get

| Row | Package | Role |
|---|---|---|
| `resident` | [`resident`](../resident/README.md) | Resident registry, revisioned charters, and one Agent per work thread. Limits: `maxResidents` (24) and `threadIdleCloseMinutes` (120). |
| `human-inbox` | [`human-inbox`](../human-inbox/README.md) | Durable human approval queue and audit for resident Agents. |
| `memory-pipeline` | [`memory-pipeline`](../memory-pipeline/README.md) | `ctx.memory` and `ctx.memoryEngine` provider with bitemporal facts, zero-Docker embedded storage default, automatic legacy `memory.sqlite` migration, and Orsus `ctx.llm` binding. Settings: `storageMode` (`embedded`), `consolidationCron` (`0 3 * * *`), and `untrustedRecallWeight` (0.3). |
| `tool-memory` | [`tool-memory`](../tool-memory/README.md) | Resident memory tools for the model. |
| `tool-resident` | [`tool-resident`](../tool-resident/README.md) | The charter read tool. |
| `space-peer-auth` | [`space-peer-auth`](../space-peer-auth/README.md) | Binds profile calls to a human Space sign-in. |
| `resident-profile-controller` | [`resident-profile-controller`](../resident-profile-controller/README.md) | `residentProfile` Remote RPC for profiles, facts, corrections, and charter drafts. |
| `command-palette` | [`command-palette`](../client-ui-command-palette/README.md) | Global command palette. |
| `client-ui-knowledge` | [`client-ui-knowledge`](../client-ui-knowledge/README.md) | Authorized, cited retrieval for a verified Space member. |

Override any value through a user patch targeting the row id. A value outside a package's validated `Config` fails when the row loads.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package's runtime content is [`cordis.patch.yml`](cordis.patch.yml). Applied after `dsh-base`, it adds the rows above. `space-peer-auth`, `resident-profile-controller`, and `client-ui-knowledge` wait for Web services. The `headless` profile reports these three rows as pending at startup. Resident threads create Agents through the profile's agent preset registry, so a charter's `presetId` must name a registered preset.

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Ordered patch over `dsh-base` |
| [`src/index.ts`](src/index.ts) | Empty module entry; the patch is the runtime content |
| [`tests/loader-smoke.e2e.ts`](tests/loader-smoke.e2e.ts) | Boots `dsh --profile headless` with the patch and verifies persisted approval decisions without a model key |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — incubation status and publication policy.
- [Resident](../resident/README.md) — registry, charters, and work threads.
- [Memory](../memory/README.md) — the memory service definition.
- [Resident profile controller](../resident-profile-controller/README.md) — the human-facing profile RPC.
- [Base bundle](../../bundle/base/README.md) — the profile layer this patch extends.

-----

<a id="model-experience"></a>
## Model Experience

### Resident stack composition

#### What the model sees

This bundle changes composition only. The memory tools are described by [`tool-memory`](../tool-memory/README.md#model-experience), the charter tools by [`tool-resident`](../tool-resident/README.md#model-experience), and resident identity and recalled memory by [`resident`](../resident/README.md#model-experience). The bundle adds no prompt text of its own.

#### Token effect

The bundle adds the tool schemas and context blocks of the packages it mounts; it adds no tokens of its own.

#### KV Cache effect

The shared system prompt and tool schemas stay prefix-stable while the patch and the configured limits stay unchanged. Resident identity and recalled memory arrive as runtime context blocks defined by the mounted packages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Opt-in only** — the package is not part of the installation's bundled set yet and no shipped CLI, Web, SDK, ACP, or Python profile enables it.
- **Web profile required for the profile page** — Space and Connection come from the Web application bundle; `headless` runs the resident stack without the controller.
- **Preset required** — opening a resident thread needs the agent preset registry and the charter's preset, which `headless` does not provide.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
