---
description: "Web Customize and Settings pages over the workspace store: plugins, discovery, connectors, skills, agent autonomy, allowances, and credential references."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-customize

English | [中文](README.zh.md)

## Summary

This package is a Web Client plugin. It registers a Customize panel and a Settings panel, ported from the design lab. Customize lists plugins, a catalog of installable plugins and connectors, connectors, and skills, with a detail panel for each. Settings sets agent autonomy, lists and revokes allowances, and manages credential references. Each page reads the workspace store and runs the actions of the `workspace-people` kinds.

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

Enable the package in a Web profile that mounts the workspace domain and the `workspace-people` Host plugin; the organization profile does. The panels use the ids `customize-workspace` and `settings-workspace`, and they wait for a signed-in Space member.

| Page | Reads | Runs |
|---|---|---|
| Customize | `plugin` (plugins and connectors), `skill`, `person` | `setPluginEnabled`, `installPlugin`, `removePlugin`, `reauthConnector`, `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, `restoreSkill` |
| Settings | `credential`, `allowance`, `person`, `plugin` | `createCredential`, `rotateCredential`, `deleteCredential`, `setAutonomy`, `revokeAllowance` |

A refusal shows its reason in a notice, a reversible change offers Undo, and a change that needs an approval says it went to the Inbox.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Registers the panels, sidebar entries, and breadcrumbs |
| [`src/client/controller.ts`](src/client/controller.ts) | Customize model and commands over the store |
| [`src/client/settings-controller.ts`](src/client/settings-controller.ts) | Settings model and commands over the store |
| [`src/client/Customize.tsx`](src/client/Customize.tsx) | Customize page |
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | Settings page |
| [`src/client/types.ts`](src/client/types.ts) | Entity types merged into `WorkspaceKinds` |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workspace store](../client-workspace-store/README.md) — the cache and action API these pages use.
- [People kinds](../workspace-people/README.md) — the Host kinds and actions behind the pages.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Automations, requests, and the plugin page** — the lab tabs for schedules, automation rules, agent requests, and the full plugin page with setting fields are not ported; the old Plugins page still serves them.
- **Old pages stay** — the `customize` panel and the settings dialogs of `ui-plugin-manager`, `ui-plugin-market`, `ui-permission-presets`, and `ui-settings-*` remain until the navigation and the web bundle point at these panels.
- **Settings sections** — Appearance, Language, Notifications, Shortcuts, Models, and the workspace default autonomy are not ported; the default has no readable entity yet.
- **Credential secrets** — a credential reference is added here, and the secret is entered in the provider settings.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
