---
kind: upgrade-guide
description: "出厂网页搜索改为调用 SearXNG 实例，不再使用 Cantilune Messages 搜索。"
---

# 出厂网页搜索使用 SearXNG

[English](guide.md) | 中文

## 变更

使用共享基础组合的部署原先以 `searchProvider: cantilune-official` 和 `web-search-cantilune` 插件搜索，或在网页搜索页把搜索改到 `cantilune-search-api`。该组合现在挂载 `web-search-searxng`，并把 `searchProvider` 设为 `searxng`。打包版和开发版桌面应用在启动时改写这些已保存的 profile 值，并启动准备在自身运行时里的 SearXNG，地址是 `http://127.0.0.1:8080`，且已启用 JSON。网页搜索页保存 `web-search-searxng.baseURL`，不再保存 Cantilune API 密钥、Messages 基础地址、搜索次数预算或 Search API 开关。除非 `fetchProvider` 指定另一家，`web_fetch` 仍使用本地 HTTP 提供方。已保存的 `searchProvider` 若为 `cantilune-official` 或 `cantilune-search-api`，桌面启动时会被改写；其他 profile 仍按下面的步骤处理。

## 迁移

1. 桌面版启动会自己完成。其他 profile 只有在不使用桌面运行时才需要另运行 SearXNG，并在 `search.formats` 中启用 `json`。
2. 在部署的设置文档或 `cordis.yml` 中，当 `web.searchProvider` 的值是 `cantilune-official` 或 `cantilune-search-api` 时删掉它，并删除 `web-search-cantilune` 设置节。从并非专门测试该包的覆盖层中去掉 `web-search-cantilune` 行。
3. 在 `web` 上保留或加入 `searchProvider: searxng`，并保留 `web-search-searxng` 行。把 `web-search-searxng.baseURL` 设为实例根地址；不设置则使用 `http://127.0.0.1:8080`。
4. 确认一次 `web_search` 调用返回该 SearXNG 实例的来源，且不发送 `CANTILUNE_API_KEY`。
