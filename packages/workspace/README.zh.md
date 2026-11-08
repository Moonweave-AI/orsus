---
description: "workspace 组地图：持久工作区实体家族、用户目录的持久记录与经会话头验证的会话归属关系，供浏览本组的用户与维护者阅读。"
kind: "package-group"
---

# packages/workspace

[English](README.md) | 中文

## 概述

workspace 家族保存基于目录的项目和独立逻辑空间。用户可以浏览目录项目及其会话，移除项目时不会删除文件夹或历史记录。逻辑空间组织页面、任务、Agent 和项目，无需绑定目录。已授权 Agent 通过 Cantilune 工具适配器操作同一组应用服务。持久目录分组需要会话存储和持久化后端。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`workspace`](workspace/README.zh.md) | 提供命名且有序的项目，并按目录归组在其中运行的会话 | `ctx.workspaceRegistry` |
| [`space`](space/README.zh.md) | 保存工作空间的页面、代理和评论，并记录哪些项目文件已经接入 | `ctx.spaceRegistry` |
| [`data-tree`](data-tree/README.zh.md) | 协调稳定身份、版本、引用、有界快照与持久化来源变更 | `ctx.dataTree` |
| [`data-sources`](data-sources/README.zh.md) | 将授权空间页面与可见 Session 内容适配到 Data Tree | — |
| [`data-files`](data-files/README.zh.md) | 适配挂载文件，支持稳定的系统内移动、版本保留与可恢复写入 | — |
| [`cantilune-tools`](cantilune-tools/README.zh.md) | 通过可信应用操作提供按 Agent 限定的空间、内容、工作与原生执行语义工具 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [Workspace 子系统](../../docs/subsystems/workspace.zh.md)——项目及其会话的权威功能约定。
- [领域 KV 存储 Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.zh.md)——项目记录背后的存储设计。
- [Workspace UI 产品流 Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md)——首次启动如何从会话历史构建项目，以及 GUI 如何排序。
- [历史删除 Workspace 注册记录决策](../../.agents/notes/archived/feature/2026-07-27-workspace-registration-deletion.md)——为什么移除项目绝不会删除其文件夹或会话。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
