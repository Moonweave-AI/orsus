---
description: "Inspect the four native Cantilune capability groups in the Official Plugins list."
kind: "package-reference"
---

# @moonweaveai/dsh-client-ui-settings-cantilune-tools

English | [中文](README.zh.md)

## Summary

Open **Plugins** to inspect the native Cantilune space, content, task, and execution capabilities beside the existing Official plugins. Each card opens a detail page with actual configured Host entries, effective enablement, and lifecycle state. Missing configuration and unavailable reads remain explicit.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The Tools tab in Built-in plugins groups the active Host’s tool inventory by capability. Expand a group to inspect its concrete Loader entries.

<a id="use-this-package"></a>

The shipped Web profile serves four Official cards: **Cantilune spaces and projects**, **Cantilune content**, **Cantilune tasks and review**, and **Cantilune agent execution**. Select a card to read its capabilities and current Host entry state. **Refresh status** rereads the inventory without editing configuration. A failed refresh keeps previous entries visible and marks their current state unconfirmed.

An enabled entry is not necessarily active: the detail page shows its effective enablement separately from the reported lifecycle. Disabling a native group controls native tool availability; other configured tools, filesystem access, and approval rules retain their existing Session composition and permissions.

## Understand the implementation

<a id="understand-the-implementation"></a>

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry serves the Client companion without adding another Host service. The Client contributes four `plugins.item` pages and shares one inventory read through `remote.pluginInventory`. Module identities select real Loader entries; the companion does not synthesize inventory rows. Profile change notifications and reconnection refresh the snapshot. Request generations prevent older reads or disposed contributions from replacing current state, and all registrations and subscriptions leave with the owning fiber.

</details>

## Further Exploration

<a id="further-exploration"></a>

- [ui-plugin-manager](../ui-plugin-manager/README.md) — Official cards and the existing Plugins page.
- [plugin-inventory](../../host/plugin-inventory/README.md) — current Host entry and lifecycle facts.
- [cantilune-tools](../../workspace/cantilune-tools/README.md) — native capability groups and their application operations.

<a id="model-experience"></a>

## Model Experience

None, as this companion renders plugin status without registering model tools or prompts.

#### KV Cache effect

None; the companion does not assemble model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only status** — these pages inspect the Host inventory; existing PluginManager controls own configuration and lifecycle writes.

### Dev Note

<a id="dev-note"></a>

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
