---
description: "同构 dsh:// 实体引用 URI 编解码器、无损词法扫描器与 Cordis 前缀注册服务。"
kind: "package-reference"
---

# @moonweaveai/cantilune-entity-ref

[English](README.md) | 中文

## 摘要

`@moonweaveai/cantilune-entity-ref` 定义了统一的实体引用 URI 语法（`dsh://<kind>/<id>[?space=<spaceId>][#<anchor>]`）、跳过代码块与转义字符的无损词法扫描器，以及允许插件注册自定义短前缀规则的 `ctx.entityRefs` Cordis 服务。Host 侧（反向链接索引）与 Client 侧（多态标签与卡片渲染）共同使用零依赖的 `@moonweaveai/cantilune-entity-ref/types` 入口。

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

在浏览器或同构模块中导入 `@moonweaveai/cantilune-entity-ref/types` 使用 `formatEntityUri`、`parseEntityUri`、`scanEntityRefs` 与 `extractEntityRefs`。在 Host Cordis 上下文中挂载 `@moonweaveai/cantilune-entity-ref` 以提供 `ctx.entityRefs`，并允许领域插件通过 `ctx.entityRefs.registerPrefix` 注册扩展前缀规则。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/types.ts`](src/types.ts) | 同构 `dsh://` URI 编解码器、无损扫描器与内置短前缀规则 |
| [`src/index.ts`](src/index.ts) | `EntityRefRegistry` Cordis 服务（`ctx.entityRefs`） |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [会话引用子系统](../../../docs/subsystems/session-reference.zh.md) — Host 与 Client 共享的引用契约。
- [Context 分组目录](../README.zh.md) — 同级请求上下文包列表。

-----

<a id="model-experience"></a>
## 模型体验

通过领域工具和提示词间接影响模型，引导模型使用标准 `[标题](dsh://<kind>/<id>)` 链接引用实体而非裸露 ID。

#### KV 缓存影响

本包自身不向请求中注入提示词令牌。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **仅作词法扫描** — 扫描器负责识别语法并跳过代码段，不验证被引用实体是否存在；存在性与详情水合由领域存储与 `ui-entity-surface` 负责。

<a id="dev-note"></a>
### 开发笔记

<details>
<summary>维护者工作记录 — 点击展开</summary>

无。

</details>
