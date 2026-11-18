---
description: "显示常驻智能体的章程、职责、带上限的自主权矩阵、线程和当前记忆事实，并通过常驻档案控制器提交事实更正和章程草稿。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

[English](README.md) | 中文

## 概述

本包声明插槽 `resident.profile`，并以一个常驻智能体的档案与记忆页占用它。页面显示已生效的章程、常驻职责、各操作类别的自主权级别与上限、当前线程，以及分页的当前记忆事实。有写权限的成员可以把有误的事实标记为错误，或提交章程草稿；两者都经由 Host 控制器 `residentProfile`，操作成员与时间由 Host 提供。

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

在挂载了 [`resident-profile-controller`](../resident-profile-controller/README.zh.md) 的 Host 上，把本包作为 Web Client 插件启用；Host 导出不做任何事，本包没有配置字段。Client 入口挂载控制器生成的 `residentProfile` Remote 贡献，然后等待 `remote.residentProfile` 服务，因此在没有该控制器的 Host 上插槽保持无占用者。

### 显示档案

知道某个成员是常驻智能体的页面，用所有者属性 `{ residentId }` 渲染 `resident.profile`。没有占用者时，该插槽不渲染任何内容。

| 部分 | 行为 |
|---|---|
| 页头 | 圆角方形头像（智能体为圆角方形，人类为圆形）、名称、生命周期状态和已生效的章程版本。 |
| 章程 | 已生效版本的角色、使命和职责。 |
| 常驻职责 | 每项职责的类型、输出、每日上限和自主权级别。 |
| 自主权矩阵 | 可横向滚动的表格，每个操作类别一行，显示章程授予的级别和该类别的上限。达到上限的行有标记。上限（对外发送、合并与部署、支出为 L2；人员编制为 L1）是策略常量，不是设置。 |
| 当前线程 | 每个线程的主题键、类型、状态和最近活动。 |
| 当前事实 | 按召回顺序显示的事实，每页 20 条，含生效起点、可信度和涉及对象。“加载更多”从最后一条已加载事实之后继续。某一页失败时显示错误和“重试”按钮，重复同一请求，首页也一样。 |

宿主页面提供会话导航时，发消息按钮可打开常驻成员已有的主会话。档案顶部汇总最近线程活动、每日预算上限、最高自主度与活跃线程数。记忆列表按内容或关联对象筛选当前已加载的事实，并显示原始会话和事件编号。

### 将事实标记为有误

“标记为有误”打开一个表单，需要 1 到 500 个字符的原因。确认后调用 `correctFact`。Host 把失效时间设为当前时间，并记录该成员为操作者，因此该事实立即不再有效：页面移除它，重新读取也不再列出。表单打开时焦点移到原因输入框；确认后移到下一条事实（最后一条则移到提示）；按 Escape 或取消会把焦点还给该事实的按钮。已经失效的事实会随提示被移除。没有写权限的成员会就地看到拒绝信息，事实保持不变。

### 提交章程草稿

选择「编辑章程」打开草稿表单。可修改使命、职责、各类别的自主权级别、每日费用和 token 上限。选择的级别不得超过该类别的上限。提交时只发送被修改的字段，并以已生效版本作为基准版本。控制器保存草稿；已生效的章程保持不变，页面显示“草稿已保存”、草稿 id 和“等待批准”。在章程字段再次修改之前，提交保持禁用，同一修改不会被保存两次。把草稿路由到人类收件箱将在后续阶段提供。基于过期基准版本的草稿会被拒绝，并返回当前版本。


### 无障碍与响应式行为

各分区是带名称的区域，自主权矩阵是可聚焦的滚动组，被截断的常驻智能体名称以 `title` 保留完整文本。按钮和字段显示 `:focus-visible` 焦点环。宽度低于 520px 时，档案使用 12px 栏边距，失败行和操作行纵向排列。未做真实浏览器验证；jsdom 测试覆盖角色、标签和 CSS 规则。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client 导出通过 Cordis 效果注册语言词典和 `resident.profile` 的一个占用者。占用者以 `port` 接收 `residentProfile` Remote 命名空间，页面只通过它读写。每个 Remote 调用都解析为一个结果；失败按控制器错误码映射为本地化消息。页面卸载或切换到另一个常驻智能体时，读取请求会被取消；已发出的更正或草稿不会被取消。页面绝不会在新的常驻智能体 id 下绘制上一个智能体的档案。

操作类别和上限复制自 [`resident`](../resident/README.zh.md) 的 `ACTION_CLASSES` 与 `AUTONOMY_CAPS`，因为来自其他插件的值导入无法进入浏览器包。任一副本偏离时，测试会失败。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言词典与插槽注册 |
| [`src/client/slots.ts`](src/client/slots.ts) | `resident.profile` 插槽声明 |
| [`src/client/port.ts`](src/client/port.ts) | `residentProfile` Remote 命名空间的类型视图 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |
| [`src/profile/ResidentProfile.tsx`](src/profile/ResidentProfile.tsx) | 档案加载、章程、职责、自主权矩阵和线程 |
| [`src/profile/Facts.tsx`](src/profile/Facts.tsx) | 分页的当前事实与事实更正 |
| [`src/profile/CharterDraft.tsx`](src/profile/CharterDraft.tsx) | 章程草稿表单 |
| [`src/profile/model.ts`](src/profile/model.ts) | 纯函数：上限、草稿补丁、原因检查和失败消息 |
| [`src/index.ts`](src/index.ts) | 不做任何事的 Host 入口 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [常驻档案控制器](../resident-profile-controller/README.zh.md) — Host 端点、授权和错误码。
- [常驻智能体](../resident/README.zh.md) — 章程、自主权上限和线程。
- [记忆](../memory/README.zh.md) — 有效期事实与更正。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **尚无页面挂载该插槽** — 知道哪些成员是常驻智能体的空间页面必须渲染 `resident.profile`；在此之前，本插件没有可见界面。
- **Remote 命名空间** — `remote.residentProfile` 由控制器包生成的 `./remote` 贡献提供。Client 入口先挂载它，再注册插槽占用者；`src/client/port.ts` 中的类型视图在本包中手写声明。
- **草稿保持惰性** — 在人类收件箱存在之前，草稿只保存而不走批准路由，页面也不列出待处理草稿。
- **草稿字段** — 表单编辑使命、职责、自主权级别和每日预算上限；其他章程字段不能在此编辑。
- **更正只做失效** — 页面把事实标记为有误，但不写入替代事实。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
