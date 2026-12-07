---
kind: upgrade-guide
description: "The sidebar-files client plugin no longer provides ctx.spaceFiles or a Space Files panel."
---

# Space files panel moved to the Space UI

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-client-ui-sidebar-files` no longer provides the `ctx.spaceFiles` client service or registers its Space Files panel. Its `/client` entry point no longer exports the `SpaceFilesScope` and `SpaceFilesSource` types. `@moonweaveai/cantilune-client-ui-space` now owns Space files and registers the `space-files` panel, opened at `#/files`. No replacement service accepts a Space files source. The Session Files panel is unaffected.

## Migration

1. Remove `inject` entries for `spaceFiles`, every `ctx.spaceFiles` call, and imports of `SpaceFilesScope` and `SpaceFilesSource`.
2. Compose `@moonweaveai/cantilune-client-ui-space` wherever Space files are needed. Remove any code that supplied its own file source, and attach the folder to the Space as a linked project instead.
3. Type-check the client plugin, then open `#/files` and confirm that the linked folders are listed.
