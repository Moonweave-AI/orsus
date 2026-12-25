---
kind: upgrade-guide
description: "The Agent cluster page has one view; the older workbench components and the wave focus functions are no longer exported."
---

# One Agent cluster view

English | [中文](guide.zh.md)

## Change

The Agent cluster page shows its map, its runs and its details in one view. The older workbench with its own map, timeline and lists was removed. The team panel in a chat shows a plain list of steps.

`@moonweaveai/orsus-experimental-client-ui-agent-team` no longer exports `SwarmWorkbench`, `HarnessFleetView`, `SwarmTimelineBar`, their property types, `requestSwarmWaveFocus`, `consumeSwarmWaveFocus`, `SwarmWaveFocusRequest`, `ALL_SWARM_VIEW_IDS`, and `buildPreviewSwarmModel`. Its `apply` function is asynchronous and returns the function that removes the plugin.

## Migration

1. Replace embedded workbench components with a link to the Agent cluster page.
2. Await `apply` when you call it yourself, and call the returned function to remove the plugin. The plugin loader does this already.
