---
description: "在命令面板中使用当前 Space 成员可读的证据提问。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-knowledge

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

将 Host 插件与常驻智能体、Space 注册表、space-peer-auth、Session 查询、记忆和 StorageDomain 一起挂载。将 Client 入口与命令面板、locale、UI 原语和生成的 Remote 加载器一起挂载。在面板中以 `@` 开始提问并选择提问。`knowledgePage/ask` 需要已验证的 Space 成员 Peer。 Space 报告访问权限变化或当前成员连接租约结束时，面板会移除现有答案。

回答使用提问者所在空间中唯一处于活动状态的 `knowledge-assistant` 常驻智能体，其范围只读，自主级别保持在 L0 或 L1。页面命中停留在该章程、普通导航和 `assertPageAction` 读取之内。Session 命中停留在提问者该空间的 `sessionBindings` 之内。事实须在当前有效、至少达到内部信任级别，且来源 Session 属于同一集合。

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

回答是名为「回答」的礼貌实时区域，引用是有名称的列表。长回答和引用会换行，宽度低于 520px 时操作按钮纵向排列。按钮显示 `:focus-visible` 焦点环。Esc 由承载本面板的命令面板对话框处理。未做真实浏览器验证；jsdom 测试覆盖角色、标签和 CSS 规则。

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
| [`src/client/index.ts`](src/client/index.ts) | 词典和 `@` 面板模式 |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | 提问、引用、保存和任务控件 |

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
- **Session 访问** — 会话搜索没有按主体检查。本包只搜索提问者当前空间绑定中的 Session，并丢弃其他命中。它只读一页且不跟随游标，因此被拒绝的命中仍可能占住该页的一个位置。
- **事实** — 来源 Session 不在该绑定集合中的事实会被省略，包括其陈述、标题、标识和摘录。
- **写入** — 保存页面和创建任务会发布私有文档或未分配的任务草稿，其中只保留当前所有有效 Space 成员都可读取的固定版本页面链接。Session 和事实引用保留在答案中。文档不会保存问题、来源正文或标题。若没有可分享的页面链接，操作会被拒绝。
- **面板** — 提问模式使用 `@` 前缀。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
