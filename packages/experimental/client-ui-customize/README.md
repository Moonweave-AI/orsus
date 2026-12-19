---
description: "Web Customize and Settings pages over the workspace store: plugins, discovery, connectors, skills, agent autonomy, allowances, and credential references."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-customize

English | [中文](README.zh.md)

## Summary

This package is a Web Client plugin. It registers a Customize panel and two Settings sections, ported from the design lab. Customize lists plugins, a catalog of installable plugins and connectors with a source filter, connectors, and skills, with a side panel and a full plugin page for each plugin. The Agents section sets agent autonomy and lists and revokes allowances, and the Credentials section manages credential references. The sections appear in the settings shell next to Appearance, Models, and the other sections. Each page reads the workspace store and runs the actions of the `workspace-people` kinds.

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

Enable the package in a Web profile that mounts the workspace domain and the `workspace-people` Host plugin; the organization profile does. The Customize panel uses the id `customize-workspace` and the sections use the ids `agents` and `credentials`; all of them wait for a signed-in Space member.

| Page | Reads | Runs |
|---|---|---|
| Customize | `plugin` (plugins and connectors), `skill`, `person` | `setPluginEnabled`, `installPlugin`, `inspectExtensionSource`, `installExtensionFromSource`, `importMcpServersJson`, `removePlugin`, `reauthConnector`, `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, `restoreSkill` |
| Settings | `credential`, `allowance`, `person`, `plugin` | `createCredential`, `rotateCredential`, `deleteCredential`, `setAutonomy`, `revokeAllowance` |

A refusal shows its reason in a notice, a reversible change offers Undo, and a change that needs an approval says it went to the Inbox. For capability installs, `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_DIGEST_MISMATCH`, and `CAPABILITY_SCOPE_DENIED` map to localized recovery copy with pending draft references, Inbox navigation links, and retry, re-inspect, or rollback actions without calling `setPluginEnabled`.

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
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | Agents and Credentials settings sections |
| [`src/client/PluginPage.tsx`](src/client/PluginPage.tsx) | Plugin detail page |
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

- **Automations and Discover facets** — the lab Automations tab uses separate schedule and automation kinds, and `AddFromInternetDialog`, `ExchangeDialog` (`mcp.json` import/export), and Marketplace catalog registration are available; richer Discover facets (capability, permissions, featured) still wait on additional Host registry metadata.
- **Old pages stay** — the `customize` panel and the settings dialogs of `ui-plugin-manager`, `ui-plugin-market`, `ui-permission-presets`, and `ui-settings-*` remain until the navigation and the web bundle point at these panels.
- **Workspace default autonomy** — the default has no readable entity yet, so the Agents section shows per-agent overrides only.
- **Credential secrets** — a credential reference is added here, and the secret is entered in the provider settings.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
