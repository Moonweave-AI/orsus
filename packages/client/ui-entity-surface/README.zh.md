---
description: "客户端多态实体渲染核心：ctx.entityRegistry、ctx.entityRouter、三层徽章/悬停/嵌入卡片槽位与 [[ / @ 实体自动补全。"
kind: "package-reference"
---

# @moonweaveai/cantilune-client-ui-entity-surface

[English](README.md) | 中文

## 摘要

`@moonweaveai/cantilune-client-ui-entity-surface` 提供浏览器侧多态实体渲染核心：包含微任务批量水合与 120ms 防闪烁骨架屏的 `ctx.entityRegistry`、统一侧边预览/主面板路由 `ctx.entityRouter`、`entity.chip` 与 `entity.embed` 槽位组件，以及 `[[` 和 `@` 实体自动补全来源。各业务插件按需注册自身实体适配器，外壳层零硬编码依赖任何领域包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

各领域 UI 插件注入 `entityRegistry`（以及可选的 `entityRouter`），并在 `ctx.effect()` 中调用 `ctx.entityRegistry.register(...)` 注册适配器。位于 `AppFrame` 内的任意组件只需渲染 `<EntityChip kind id />`、`<EntityEmbedCard kind id />` 或在 Markdown 中书写 `[标题](dsh://<kind>/<id>)` 即可自动获得三层实体渲染与路由能力，无需逐层透传回调函数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 侧空插件声明入口 |
| [`src/client/registry.ts`](src/client/registry.ts) | `EntityRegistryService` 与 `EntityRouterService` |
| [`src/client/EntitySlots.tsx`](src/client/EntitySlots.tsx) | Tier 1 胶囊 + Tier 2 悬停卡（`EntityChipSlot`）与 Tier 3 嵌入卡（`EntityEmbedSlot`） |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器插件入口，挂载槽位、`[[` / `@` 补全来源与 `userText` 规则 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@moonweaveai/cantilune-entity-ref`](../../context/entity-ref/README.zh.md) — 前后端共享的 `dsh://` URI 编解码器与扫描器。
- [`@moonweaveai/cantilune-client-ui-layout`](../ui-layout/README.zh.md) — 挂载 `EntitySurfaceContext` 的外壳框架。

-----

<a id="model-experience"></a>
## 模型体验

不直接向模型注入提示词；当模型使用 `[标题](dsh://<kind>/<id>)` 引用实体时提供语义化富交互展示。

#### KV 缓存影响

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **展示丰富度取决于已挂载适配器** — 未注册适配器的实体类型将降级为中性标签胶囊，直至对应领域 UI 插件加载完成。

<a id="dev-note"></a>
### 开发笔记

<details>
<summary>维护者工作记录 — 点击展开</summary>

无。

</details>
