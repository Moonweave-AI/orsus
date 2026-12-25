---
description: "Choose session presets and the new-task default in Web, read what each mode does and what it declares. Settings saves profile-owned presets; Creator mode handles bundle compositions."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-agent-preset

English | [中文](README.zh.md)

## Summary

Choose session presets and the new-task default in Web, read what each mode does and what it declares. Settings saves profile-owned presets; Creator mode handles bundle compositions.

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

A composition that gives the conversation its own session identity sets `showInConversation: false` on the `ui-agent-preset` row (default `true`). The new-session chip and the session-header label are then not offered; the Settings section stays.

The main Settings pane lists presets with name badges, marks the active default, and offers each preset’s view or help actions.

Settings groups built-in and custom presets and highlights the default. **New session preset** saves its name, description, literal system instructions, and selected file read, edit, and search tools in the current writable profile. Sessions use their normal model and permission settings. Form-owned presets can be edited, duplicated or removed from the picker. Removal requires confirmation, excludes the current default, and retains the saved definition for Sessions that already use it.

**View configuration** opens the declared plugin list as read-only Loader YAML, including `!!js` conditions. Escape closes the viewer and restores focus. If the deployment provides the `cordis` preset and a conversation flow, Creator prepares an unsent draft to author a bundle or edit a preset supplied by a bundle. The draft opens in a fresh Session.

With Coding Tools off in General Settings, the new-session picker and Settings roster offer Standard, Creator, and custom presets; turning them on also offers PTC and Minimal. Default selection and the Creator entry remain available in both states. Choosing a healthy default also synchronizes the blank session on the current new-task surface. Creator starts a new task using the `cordis` preset.

Turning Coding Tools off clears all unapplied choices through the existing Developer tools subscription. Once the off value is accepted, every authenticated browser resets a saved built-in PTC or Minimal default to Standard. Saved Standard, Creator, and custom defaults (including named PTC or Minimal overrides) stay unchanged. The user can select an available preset again after turning Coding Tools off. Existing sessions keep their selected mode; New Session uses the current default. An existing mode's label remains visible even when that mode is absent from the menu. Turning Coding Tools back on does not restore the old default or cleared choice. If Standard is missing or broken, the default remains unchanged and an error is shown.

Known shipped presets offer mode details and usage examples in a read-only dialog. Minimal's guide explains image reading, automatic history compaction, and the idle-session `/compact` command. Its tabs preserve each page's scroll position; closing returns focus to the opening action. Help does not change the new-task default. The default badge replaces the card's group badge, and the preset id appears beside the title. Guide copy and examples belong to this package.

**Let the agent create a plugin** in the Plugins page's **Add plugin** arrow menu enters the same Creator flow as Settings. It submits no message and preserves unsent drafts. While the roster loads or Creator is unavailable, the menu item is disabled with an explanation. Both entries show a Toast with the reason if the Host refuses the preset switch.

Entering Creator selects `cordis` for the receiving blank Session without changing the new-task default or Coding Tools setting. If no workspace or blank Session is bound yet, the choice waits for that binding. After the choice is applied, the Creator Session keeps its preset; a later newly created Session uses the configured default, such as Standard.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`agentPresets/list` supplies the roster and marks the current default, and `agentPresets/read` one declaration's YAML for the viewer; default and form-owned preset changes write the `agent-preset-registry` settings namespace. Form writes use the settings revision shown at editor open and reject a concurrent edit. The picker, blank-session synchronization and read-only session label use recorded preset identities. Connection resets and settings updates refresh the roster. A choice made in a bound draft applies only to that Session. The roster identifies dedicated presets with locked selection. Their Sessions keep their recorded preset when Settings changes the default, and the picker disables switching when reopened.

`CreatePluginMenuItem` contributes to `plugins.add.actions` using the shared roster store. Its selection calls the owner's `onDismiss()` before the same `startCreatorDraft` callback exposed to Settings as `creatorDraft`. That callback stages `cordis` through `AgentPresetSeatController` and opens the task through `uiWorkspace.startSession` with explicit draft preservation and `agentPreset: 'cordis'`, so the Host composes the reused blank or new Session under Creator; without a target Workspace, the staged choice applies when a Session binding becomes available. The choice is consumed once applied. Both Coding Tools states use the same picker and selection store, and `AgentPresetSeat` renders refusals through the shared `Toast` component.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Scope](../../core/scope/README.md) — Registration isolation.
- [Agent](../../core/agent/README.md) — Session runtime.
- [Cordis](../../../docs/cordis-primer.md) — Plugin configuration and lifecycle.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected preset, whose plugins own model-visible capabilities.

#### KV Cache effect

Selection changes affect only later tasks; existing plugins and prompts remain unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Creator handles third-party tools and bundle-defined compositions. The direct form uses the profile’s installed file tools and inherits session-level model and permission policy.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
