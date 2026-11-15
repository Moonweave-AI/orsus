---
description: "在命令面板中提问，并保存当前空间成员可读的引用回答。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-knowledge

[English](README.md) | 中文

## 概述

知识页从命令面板回答问题，只使用提问者可以阅读的摘录。引用包括空间页面修订、Session 事件和记忆事实，随后可以把该回答保存为页面或任务。Host 在每次调用时重新检查空间成员身份，并把已授权的上下文记入仅供日志使用的 Session 事件。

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

将 Host 插件与常驻智能体、Space 注册表、space-peer-auth、会话查询、记忆和 sessions 一起挂载。将 `/client` 入口与命令面板、locale 和 UI 原语一起挂载。在面板中以 `@` 开始提问，选择提问，然后保存为页面或创建任务。`knowledgePage/ask`、`knowledgePage/saveAsPage` 和 `knowledgePage/makeTask` 都在 space-peer-auth 的精确一元允许列表上。

回答使用提问者所在空间中唯一处于活动状态的 `knowledge-assistant` 常驻智能体，其范围只读，自主级别保持在 L0 或 L1。页面命中停留在该章程、普通导航和 `assertPageAction` 读取之内。Session 命中停留在提问者该空间的 `sessionBindings` 之内。只有来源 Session 属于同一集合的事实才会被纳入。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxQuestionChars` | 4000 | 问题的最大长度，按 UTF-16 码元计，裁剪前测量。 |
| `maxPageHits` | 5 | 访问检查之后保留的页面引用上限。 |
| `maxSessionHits` | 5 | 绑定检查之后保留的 Session 引用上限。 |
| `maxFactHits` | 5 | 来源 Session 检查之后保留的事实引用上限。 |
| `excerptChars` | 2000 | 摘录的最大长度，按 UTF-16 码元计。 |

缺少字段或非整数值会在插件加载时失败。


### 无障碍与响应式行为

回答是名为「回答」的礼貌实时区域，引用是有名称的列表。长回答和引用会换行，宽度低于 520px 时操作按钮纵向排列。按钮显示 `:focus-visible` 焦点环。Esc 由承载本面板的命令面板对话框处理。未做真实浏览器验证；jsdom 测试覆盖角色、标签和 CSS 规则。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

Host 控制器是 `knowledgePage` Remote 服务。它只在内存中保留线程，以便保存为页面和创建任务时重新检查引用。Session 日志通过 `appendPluginRecord` 接收 `plugin:client-ui-knowledge/context`，该事件被标为可忽略。控制器不回读这条日志。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 插件 |
| [`src/controller.ts`](src/controller.ts) | 成员身份、检索、日志记录、页面与任务写入 |
| [`src/types.ts`](src/types.ts) | 回答、引用和插件记录类型 |
| [`src/client/index.ts`](src/client/index.ts) | 词典和 `@` 面板模式 |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | 提问、引用、保存和任务控件 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [命令面板](../client-ui-command-palette/README.zh.md) — `@` 前缀是一种面板模式。
- [常驻智能体](../resident/README.zh.md) — `knowledgeAssistantCharter` 仍在常驻智能体包中。
- [空间对等认证](../space-peer-auth/README.zh.md) — 三个 `knowledgePage` 路由是精确一元端点。
- [记忆](../memory/README.zh.md) — 事实召回；本包再按提问者的 Session 绑定检查。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包把已授权的检索记入仅供日志使用的插件记录，并且不把该记录发送给模型。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **摘录回答** — 回答拼接已授权的摘录。本包不调用模型。
- **仅日志记录** — `plugin:client-ui-knowledge/context` 不进入模型可见表面。
- **进程寿命** — 线程活在 Host 进程中。重启会丢掉保存为页面和创建任务使用的索引，即使 Session 日志仍在。
- **Session 访问** — 会话搜索没有按主体检查。本包只搜索提问者当前空间绑定中的 Session，并丢弃其他命中。它只读一页且不跟随游标，因此被拒绝的命中仍可能占住该页的一个位置。
- **事实** — 来源 Session 不在该绑定集合中的事实会被省略，包括其陈述、标题、标识和摘录。
- **写入** — 保存为页面和创建任务只复制仍然通过检查的引用。被丢弃的引用的摘录不会写入。保存的页面或任务仅提问者可见（受众为 `private`），因为其摘录可能来自其他成员无法阅读的来源。Space 注册表在页面发布之前写入该受众，因此其他成员永远看不到它。之后提问者可以自行放宽访问。
- **面板** — 提问模式使用 `@` 前缀。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
