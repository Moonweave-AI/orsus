---
kind: upgrade-guide
description: "The Modal primitive no longer accepts the backdropBlur prop, and dialog scrims no longer blur the page."
---

# Removed Modal backdrop blur

English | [中文](guide.zh.md)

## Change

- `Modal` in `@moonweaveai/cantilune-client-ui-primitives` no longer accepts `backdropBlur`. No scrim blurs the page.
- The `--dsx-scrim` theme token is `rgb(15 23 42 / 16%)` in the light and dark themes. Dialogs, sheets, and side peeks use it through `--dsw-alias-bg-mask-1`.

## Migration

1. Delete every `backdropBlur` attribute you pass to `Modal`.
2. Type-check your Client package and confirm that no `backdropBlur` error remains.
