---
kind: upgrade-guide
description: "The /plugins/events stream is gone, and a running Host watches client bundles only when asked."
---

# Stop reading the plugin event stream

English | [中文](guide.zh.md)

## Change

Before, `orsus web` served a server-sent event stream at `/plugins/events` and checked every client bundle twice a second. Now open pages receive plugin changes over the existing Connection socket, and the current graph is answered on the authenticated `GET /api/plugins/graph` route. Bundle files are watched only when `client-hmr` has `watch: true`; the Web composition sets it when `ORSUS_DEV_CLIENT_WATCH=1`, which `pnpm run dev:web` does. `pollIntervalMs` no longer defaults to 500 and applies only together with `watch`.

## Migration

1. Replace any reader of `/plugins/events` with a read of `/api/plugins/graph`.
2. If you rebuild client plugins beside a Host that you start yourself, start it with `ORSUS_DEV_CLIENT_WATCH=1`. Add `pollIntervalMs` on `client-hmr` if the filesystem delivers no change events.
3. Verify by rebuilding one plugin and seeing the open page reload it.
