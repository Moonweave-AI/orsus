---
description: "Polymorphic client entity surface core: ctx.entityRegistry, ctx.entityRouter, Tier 1/2/3 chip/hover/embed slots, and [[ / @ entity triggers."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-entity-surface

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-client-ui-entity-surface` owns the browser-side polymorphic entity rendering layer: `ctx.entityRegistry` (microtask-batched hydration with a 120ms anti-flicker skeleton), `ctx.entityRouter` (unified SidePeek vs main-panel navigation), the `entity.chip` and `entity.embed` slot renderers, and unified `[[` and `@` entity autocomplete sources. Release and experimental domain UI plugins register their own adapters without coupling the shell to any domain package.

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

Domain UI plugins inject `entityRegistry` (and optionally `entityRouter`) and call `ctx.entityRegistry.register({ kind, peek, fetchBatch, subscribe, search, open, renderChip, renderHover, renderEmbed })` inside `ctx.effect()`. Any view inside `AppFrame` can render `<EntityChip kind id />` or `<EntityEmbedCard kind id />` or emit `[Title](orsus://<kind>/<id>)` in Markdown with zero callback prop-drilling.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host-side no-op plugin manifest entry |
| [`src/client/registry.ts`](src/client/registry.ts) | `EntityRegistryService` and `EntityRouterService` |
| [`src/client/EntitySlots.tsx`](src/client/EntitySlots.tsx) | Tier 1 pill + Tier 2 HoverCard (`EntityChipSlot`) and Tier 3 embed (`EntityEmbedSlot`) |
| [`src/client/index.ts`](src/client/index.ts) | Client plugin entry wiring slots, `[[` / `@` triggers, and `userText` rules |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@moonweaveai/orsus-entity-ref`](../../context/entity-ref/README.md) — shared isomorphic `orsus://` URI codec and scanner.
- [`@moonweaveai/orsus-client-ui-layout`](../ui-layout/README.md) — shell frame providing `EntitySurfaceContext`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package only renders browser-side entity chips, hover previews, and embed cards without adding model inputs or tools.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Adapter coverage determines richness** — kinds without a registered adapter fall back to a neutral label pill until their domain UI plugin mounts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
