---
description: "Isomorphic dsh:// entity reference URI codec, lossless prose scanner, and Cordis prefix registry for host and client consumers."
kind: "package-reference"
---

# @moonweaveai/cantilune-entity-ref

English | [中文](README.zh.md)

## Summary

`@moonweaveai/cantilune-entity-ref` defines the single canonical entity reference URI grammar (`dsh://<kind>/<id>[?space=<spaceId>][#<anchor>]`), a zero-dependency lossless scanner that extracts inline and standalone-embed entity references without matching code blocks or escaped syntax, and the `ctx.entityRefs` Cordis service for plugin-registered shorthand prefix rules. Both Host plugins (for backlink indexing) and Client bundles (for polymorphic chip and embed rendering) share the pure `@moonweaveai/cantilune-entity-ref/types` entrypoint.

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

Import `@moonweaveai/cantilune-entity-ref/types` in browser-safe or isomorphic modules for `formatEntityUri`, `parseEntityUri`, `scanEntityRefs`, and `extractEntityRefs`. Mount `@moonweaveai/cantilune-entity-ref` on a Host Cordis context to expose `ctx.entityRefs` and let domain plugins register additional shorthand prefix rules via `ctx.entityRefs.registerPrefix`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | Isomorphic `dsh://` URI codec, lossless scanner, and built-in shorthand prefix rules |
| [`src/index.ts`](src/index.ts) | `EntityRefRegistry` Cordis service (`ctx.entityRefs`) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session-reference subsystem](../../../docs/subsystems/session-reference.md) — sibling reference contracts across Host and Client UIs.
- [Context group map](../README.md) — sibling request-context packages.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through domain tools and prompts that instruct models to cite entities with canonical `[Title](dsh://<kind>/<id>)` links instead of raw opaque IDs.

#### KV Cache effect

This package adds no prompt tokens on its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Lexical scanning only** — the scanner recognizes syntax and skips code spans and fenced blocks, without verifying that referenced entity IDs exist in storage; entity hydration and existence checks belong to domain stores and `ui-entity-surface`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
