---
description: "通过共享 Data Tree 解析空间修订和有界会话消息。"
kind: "package-reference"
---

# @moonweaveai/cantilune-data-sources

[English](README.md) | 中文

## 概述

通过 [Data Tree](../data-tree/README.zh.md) 提供权威页面树、不可变页面正文和可见会话消息。存储、访问控制和会话历史仍由原有提供方持有。适配器把任务和已验收证据的修订注册为保留根。

## 目录

- [使用此包](#use-this-package)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

与 `dataTree`、`spaceRegistry`、`sessionQuery` 一起加载。注册和观察订阅遵循 Cordis 所有者生命周期。每个引用包含 `sourceKind`、逻辑空间 `scopeId` 和稳定的 `objectId`；`root` 列出对应源的顶层对象。空间沿用页面 ID，会话沿用 Session ID；消息 ID 为 `event:<URL 编码的会话 ID>:<序号>`。

页面版本选择不可变正文修订。名称和位置仍是当前元数据，并具有独立的 `stateRevision`；元数据修改同时比较完整状态和正文修订。恢复会创建新修订。固定正文不代表固定历史标题或层级；需要保留这些观察结果时创建快照。块锚点在所选修订内解析。

会话版本为 `prefix:<序号>` 和 `event:<序号>`。前缀描述不可变的已观察日志截面，仅包含元数据。列出会话可获得有界的可见用户与助手消息对象，再读取精确消息。原始工具参数、系统上下文和隐藏事件不会暴露。新增事件不会改变翻页游标固定的前缀。委派调用方只能读取自己的会话或明确授予的会话对象，并仍受当前源绑定约束。

修改在页面队列内重新检查 Host 的同步授权回调。读取重新检查当前工作集、主体权限和精确版本。此适配器拒绝跨空间移动及挂载文件写入；挂载字节使用[文件适配器](../data-files/README.zh.md)。提交结果不确定的修改保留未知结果，不盲目重放写入。

保留根涵盖跨来源的实际执行读取引用、全部历史任务候选的产物及固定输入（包括未通过验收的选择）、全部历史验收的候选产物和审核输入，以及每个交付基线的原始输入、审核输入、输出和每次已验收交付的输出。页面头部变化、后继决定或普通页面引用被移除后，这些根仍然保留。所属项目和任务的可见性以及精确修订授权会过滤返回的根。Data Tree 保留规划不会删除源字节；[Space 回收站过期和显式清除](../space/README.zh.md#known-limitations-and-deferred-work)仍采用各自独立的策略。

<a id="further-exploration"></a>
## 延伸阅读

- [工作区子系统](../../../docs/subsystems/workspace.zh.md)
- [Data Tree](../data-tree/README.zh.md)

<a id="model-experience"></a>
## 模型体验

通过 `@moonweaveai/cantilune-cantilune-tools` 的有界数据工具间接呈现。

#### KV Cache 影响

没有直接影响；本插件不组装模型请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- 会话历史只读，前缀不能作为可变文档恢复。外部或已清除的页面字节明确报告不可用，不替换为较新内容。源快照报告已观察或已验证的一致性，不宣称跨会话与页面存储的事务。

<a id="dev-note"></a>
### 开发备注

测试源授权、精确字节窗口、陈旧元数据拒绝、隐藏消息过滤及会话持续追加时的翻页。

运行 `build:artifacts` 后，执行 `node --import tsx/esm packages/workspace/data-sources/tests/space.perf.ts` 可运行无阈值诊断。新的普通 Node 子进程使用私有 SQLite 存储，测量合成 1 MiB 页面精确读取、20 次修订、元数据与查询组合以及四个并发受限读取方。JSON 报告延迟样本、堆内存与 RSS、失败数；不包含浏览器、网络、模型、原生会话生命周期、多 Host、远程存储、受限堆及崩溃恢复。
