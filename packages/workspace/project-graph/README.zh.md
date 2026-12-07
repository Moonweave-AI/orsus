---
description: "通过有界关系、精确证据引用与持久化项目检查点导航当前项目事实。"
kind: "package-reference"
---

# @moonweaveai/cantilune-project-graph

[English](README.md) | 中文

## 概述

通过统一的授权图谱读取项目当前的阶段、里程碑、任务、成员、执行尝试与验收证据。展开邻域或追踪依赖，无需复制源文档正文。比较保留的观测结果，并保存重启后仍可读取的元数据检查点。任务完成与验收仍由现有业务模块判定。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在 `spaceRegistry` 与 `storageDomain` 之后挂载此服务。调用方提供已认证的主体与项目身份、稳定的委派范围键，以及当前页面读写权限回调。权限回调由 Host 提供；模型参数不能授予访问权。Host 可通过 `withObservation` 在每次同步重建内验证共享授权。首次投影与持久化后的复核分别打开范围；重建结束后，范围内回调即失效，不能跨异步等待保留授权。相关业务模块通过 `registerSource` 提供当前记录，并通过 `ctx.effect` 管理返回的清理函数。

概览搜索及执行者、阶段、状态和节点类型筛选在分页前应用于完整的当前授权投影；包含关系中的祖先提供导航上下文。每个响应在条目与字节上限内重复返回每条边的两个端点。概览与邻域响应包含图谱修订、当前来源水位、观测时间，并明确标记观测一致性。完整序列化 UTF-8 字节包含节点、边、元数据与续页游标。续页绑定主体、项目、委派范围、查询与当前授权修订；权限或事实变化后必须重新查询。返回结果前，服务在持久化观测后再次检查当前授权。

概览默认展示当前事实。设置 `history: true` 可包含保留的核验别名、被替代的执行、计划、决定及旧产物版本，并以 `details.historical` 标记。inspect 和 expand 接受相同的显式历史选项，不放宽当前权限。当前任务产物来自选定产物投影，历史 `references.output` 记录不会成为当前产物。游标与变更基线绑定历史选项；切换视图时重新读取概览。历史图记录及其原始证据保持不变。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxPageSize` | `100` | 每个响应中节点与边条目总数上限。 |
| `maxResultBytes` | `65536` | 完整序列化响应字节上限。 |
| `maxProjectionBytes` | `4194304` | 完整内存投影的准入字节上限。 |
| `maxObservations` | `32` | 每个主体与范围保留的比较基线数。 |
| `maxDepth` | `8` | 邻域或路径最大跳数。 |
| `maxCheckpoints` | `1000` | 每个主体与范围的持久检查点数。 |

变化查询比较已持久化的指纹。当前权限检查后不返回已移除的身份，并通过 `requiresRefresh` 通知消费者替换旧视图。过期或不同范围的基线会明确失败。项目检查点保留观测元数据水位，不保存源文件字节；读取检查点会重新检查当前访问权，写入要求当前项目写权限。相同请求 ID 与标题返回已有检查点；字段变化会产生冲突。

执行下一步查询解释依赖就绪状态、分配情况、当前写权限与活动尝试。已完成但验收已失效的任务仍会显示，并建议请求复核；这些任务不会成为调度候选。任务详情将留存的历史回执、选定证据身份、工作副本变化与当前验收及待复核原因分别呈现。工作副本的后续修订既不会抹去先前决定，也不会继承其批准。成功的空间工具读取形成独立于声明输入的固定版本 `USES` 关系；选定候选保留实际读取关联，不复制正文。候选任务仍有启动条件：现有执行模块在实际调度时检查当前版本、执行者归属、工作范围、工具能力、沙箱可用性与未知结果。证据引用区分可读取、仅元数据、不可用与未观测的来源版本；来源适配器决定所请求字节是否仍可读取。`setTaskOwner` 在调用方提供当前任务协议修订（来自 `details.taskRevision` 或 `taskRevision()`）时以比较并交换替换 `ownerPrincipalId`；过期修订失败。`independentAcceptance` 与 `assertIndependentReviewer` 拒绝撰写过候选、当前拥有任务或担任执行人的验收者，因此制作者与审核者保持不同。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

服务每次读取都从 Space 记录重建授权元数据，并在 `project_graph` 存储域保存有界指纹观测。持久化后重新观测来源，以检测并发事实或权限变化。贡献者继续负责自身的评审、执行与证据授权；贡献节点还必须关联可访问的所属页面。来源记录保持权威且可独立替换。图谱修订只用于比较，不能作为业务修改的前置条件。

[投影](src/projection.ts)推导关系，[服务](src/index.ts)管理限制与持久观测，[所有权](src/ownership.ts)比较并交换任务负责人并列出候选作者，[类型](src/types.ts)定义 Host 与 Client 共用结果。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Space 事实与验收](../space/README.zh.md)
- [Data Tree 来源引用](../data-tree/README.zh.md)
- [工作区工具](../cantilune-tools/README.zh.md)
- [Linear 里程碑](https://linear.app/docs/project-milestones)：围绕项目成果聚合任务。
- [W3C PROV 数据模型](https://www.w3.org/TR/prov-dm/)：区分实体、活动与主体。
- [GraphRAG 研究](https://arxiv.org/abs/2404.16130)：逐步收窄查询范围；此服务不生成嵌入或全局摘要。
- [Cedar 授权](https://docs.cedarpolicy.com/auth/authorization.html)：每次读取都检查当前主体、资源与操作。

<a id="model-experience"></a>
## 模型体验

### 项目导航

#### 模型看到的内容

没有直接内容。`@moonweaveai/cantilune-cantilune-tools` 将有界授权图谱结果写入 Session 工具日志。

#### Token 影响

此服务不添加提示词或工具声明。消费者决定结果文本，条目与完整响应字节限制约束每次查询。

#### KV 缓存影响

此服务不添加提示词或工具声明，也不改写已有 Session 历史。消费者的结果页会追加 token；来源或权限变化会产生新的图谱修订与结果文本。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 观测覆盖独立来源读取，不代表共享事务或原子数据快照。
- 查询在应用输出限制前重建完整的已授权元数据投影；大型项目仍承担来源扫描成本。
- 检查点仅保留元数据，不能恢复文件、继续 Agent 或逆转业务修改。
- 变化基线会按配置的保留数量过期；移除身份后需要刷新视图。
- 没有已注册 Data Tree 来源的外部资源保留声明元数据，并将可用性标记为未观测。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
