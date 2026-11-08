---
kind: upgrade-guide
description: "Shipped web search calls a SearXNG instance instead of Cantilune Messages search."
---

# Shipped web search uses SearXNG

English | [中文](guide.zh.md)

## Change

A deployment that used the shared base composition searched with `searchProvider: cantilune-official` and the `web-search-cantilune` plugin, or switched search to `cantilune-search-api` from the Web search page. That composition now mounts `web-search-searxng` and sets `searchProvider: searxng`. The desktop application, packaged and development, migrates those saved profile values on launch and starts the SearXNG instance prepared into its own runtime at `http://127.0.0.1:8080` with JSON enabled. The Web search page stores `web-search-searxng.baseURL` and does not store a Cantilune API key, a Messages base URL, a search-use budget, or the Search API switch. `web_fetch` stays on the local HTTP provider unless `fetchProvider` names another one. A saved `searchProvider` of `cantilune-official` or `cantilune-search-api` is rewritten on desktop launch; another profile still needs the steps below.

## Migration

1. Desktop launches do this themselves. For another profile, run SearXNG only if that profile does not use the desktop runtime, and enable `json` under `search.formats`.
2. In the deployment's settings document or `cordis.yml`, delete `web.searchProvider` when its value is `cantilune-official` or `cantilune-search-api`, and delete the `web-search-cantilune` section. Remove a `web-search-cantilune` row from any overlay that is not an explicit test of that package.
3. Keep or add `searchProvider: searxng` on `web` and a `web-search-searxng` row. Set `web-search-searxng.baseURL` to the instance origin, or leave it unset to use `http://127.0.0.1:8080`.
4. Confirm a `web_search` call returns sources from that SearXNG instance and does not send `CANTILUNE_API_KEY`.
