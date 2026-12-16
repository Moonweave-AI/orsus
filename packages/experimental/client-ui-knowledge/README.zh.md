---
description: "在命令面板中使用当前 Space 成员可读的证据提问。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-knowledge

[English](README.md) | 中文

## 概述

知识页从命令面板回答问题，使用提问者可以阅读的摘录。引用包括 Space 页面修订、Session 事件和当前记忆事实。Host 将提问者身份和引用标识保存在有数量上限的证据账本中。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将 Host 插件与常驻智能体、Space 注册表、space-peer-auth、Session 查询、记忆和 StorageDomain 一起挂载。将 Client 入口与命令面板、locale、UI 原语和生成的 Remote 加载器一起挂载。在命令面板选择「提问」或输入 `@`。可以选择示例，也可以输入问题并按 Enter。点击引用编号查看来源。打开页面或 Session 来源时，Host 会重新核对权限，并定位到引用的修订或事件。「新对话」会清空当前问答记录。关闭面板会保留记录，直到成员身份或权限变化，或者租约到期。

回答需要提问者所在 Space 中恰好有一名活跃的知识助理。助理的权限范围为只读，自主级别为 L0 或 L1。要配置一名助理，请创建一个用于知识助理岗位的智能体，并授予来源页面的读取权限。该助理的常驻状态必须为活跃，且已挂载的 Workforce 准入不得拒绝它承接外部工作。页面命中停留在该章程、普通导航和 `assertPageAction` 读取之内。Session 命中停留在提问者该空间的 `sessionBindings` 之内。事实须在当前有效、至少达到内部信任级别，且来源 Session 属于同一集合。

### 记忆浏览器

从侧栏打开记忆，或在命令面板输入 `#`。可搜索的记忆表格显示来源对话的当前名称；未命名或已删除的对话使用本地化标签。标题仅从当前成员可读的来源 Session 中批量读取，包括发现的本地 Session。来源标识只用于导航，不作为显示名称的回退值。

「询问记忆」显示读取预算实际选中的原始来源摘录、记录中的归属和引用标识。仅返回事实的提供方仍可显示事实回答。

工作区在面板内部滚动。计数表示已加载项目；来源视图显示最近 150 条片段记录。类型、信任等级、固定状态、暂停状态、层级和文本筛选在 Host 分页之前执行。快速跳转通过可取消的轻量请求搜索有权读取的事实，并打开当前页之外的结果；实体和社区建议来自已加载的图谱。搜索或替换筛选失败时显示错误并允许重试。「加载更多记忆」保留已有行，允许失败重试，并在本地最近记录或社区筛选隐藏全部已有行时保持可用。替换查询会取消旧分页并释放加载状态。

画布图谱将来源、关系和目标相同的记录合并为带计数的连线。初始快照最多包含 300 条边和 120 条实体摘要；事实分页不继续读取边。力导向模拟、图谱缩放、实体选择、局部邻域和时间筛选作用于已加载的投影，而非完整记忆数据库。

摘要视图按类别显示有权读取的画像、主题、实体、环境和已存储的历史时间线摘要，并在反思失败时展示内联错误与重试入口。操作流程视图展示电脑操作学习到的流程及其结构化环境指纹（`os`、`arch`、`appBundleId`、`appName`、`appVersion`、`displayScale`）、失败信号、恢复步骤以及批准、拒绝、弃用、替换和删除操作。工具栏提供显式会话入库操作，遗忘操作展示结构化 `D_closure` 删除回执条，且 `dispatchMemoryFocus`（`orsus:memory-focus`）支持从对话记忆标签直接聚焦到指定 `factId` 并高亮 `recalledFactIds`。客户端插件同时注册 **设置 → 记忆**（`settings.section`，`id: 'memory'`，`order: 26`），用于管理本地检索模型包、后台重建索引、内置 SQLite 与 PostgreSQL（`sslmode`、连接池、密码脱敏连接测试）、防复活备份与导出，以及包含 `retainFlush` 与一键修复的 `doctor` 健康诊断。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxQuestionChars` | 4000 | 问题的最大长度，按 UTF-16 码元计，裁剪前测量。 |
| `maxPageHits` | 5 | 访问检查之后保留的页面引用上限。 |
| `maxSessionHits` | 5 | 绑定检查之后保留的 Session 引用上限。 |
| `maxFactHits` | 5 | 来源 Session 检查之后保留的事实引用上限。 |
| `excerptChars` | 2000 | 摘录的最大长度，按 UTF-16 码元计。 |
| `maxThreads` | 200 | Host 保留的证据记录上限。 |

省略的字段使用默认值。显式配置的上限必须为正整数。

### 无障碍与响应式行为

回答在礼貌实时区域中更新。选择引用会展开有名称的来源列表，并将焦点移到对应的来源。长摘录会换行，问答记录在命令面板内滚动。按 Esc 关闭命令面板。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`knowledgePage` Remote 在决定和返回前重新核验确切的成员绑定、当前助手章程、可读页面修订和 Session 绑定。Host 存储域 `knowledge_threads` 保存来源标识。到达配置上限时，事务移除最早的记录。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 插件 |
| [`src/controller.ts`](src/controller.ts) | 成员身份和授权检索 |
| [`src/types.ts`](src/types.ts) | 回答、引用和 Remote 请求类型 |
| [`src/client/index.ts`](src/client/index.ts) | 词典和提问模式 |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | 问答记录、引用与写入控件 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [命令面板](../client-ui-command-palette/README.zh.md) — `@` 前缀是一种面板模式。
- [常驻智能体](../resident/README.zh.md) — `knowledgeAssistantCharter` 仍在常驻智能体包中。
- [空间对等认证](../space-peer-auth/README.zh.md)提供已验证的 Space Peer。
- [记忆](../memory/README.zh.md) — 事实召回；本包再按提问者的 Session 绑定检查。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包通过已授权检索回答，也没有注册模型输入或工具。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **摘录回答** — 回答拼接已授权的摘录。本包不调用模型。
- **Session 访问** — 会话搜索没有按主体检查。本包只搜索提问者当前空间绑定中的 Session，并丢弃其他命中。它只读取一页结果，因此被拒绝的命中可能占用该页名额。档案关闭 Session 索引时，回答仍会使用有权限的页面和记忆摘录，并提示此来源不可用。
- **事实** — 来源 Session 不在该绑定集合中的事实会被省略，包括其陈述、标题、标识和摘录。
- **写入** — 保存页面和创建任务会发布私有文档或未分配的任务草稿，其中只保留当前所有有效 Space 成员都可读取的固定版本页面链接。Session 和事实引用保留在答案中。文档不会保存问题、来源正文或标题。若没有可分享的页面链接，操作会被拒绝。
- **已保存的回答** — 写入成功后，可直接打开页面或任务。私有草稿任务会归入「项目与任务」中的 Space 专用「收集箱」项目。任务标题和新收集箱项目的初始名称沿用当前语言。切换语言后重试会返回同一任务。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
