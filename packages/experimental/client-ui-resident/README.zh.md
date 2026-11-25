---
description: "显示常驻智能体的章程、职责、带上限的自主权矩阵、线程和当前记忆事实，并通过常驻档案控制器提交事实更正和章程草稿。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

[English](README.md) | 中文

## 概述

本包在组织图和成员与智能体目录中显示单个常驻智能体的档案与记忆。页面显示已生效的章程、常驻职责、各操作类别的自主权级别与上限、当前线程，以及分页的当前记忆事实。有写权限的成员可以通过 Host 控制器 `residentProfile` 把事实标记为错误，或提交章程草稿。操作成员与时间由 Host 提供。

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

组织架构拥有 `resident.profile` 插槽，成员与智能体页面拥有 `resident.profile.directory` 插槽。两个插槽都接收常驻成员的 ID。打开档案的页面还可以传入圈子名称和返回操作。

| 部分 | 行为 |
|---|---|
| 概览 | 智能体头像、生命周期状态、模型和岗位，以及 Host 提供的预算用量与近期授权任务运行。 |
| 章程 | 已生效版本的角色、使命和职责。 |
| 能力配置 | 模型、系统提示词、技能、MCP 服务与插件。 |
| 常驻职责 | 每项职责的类型、输出、每日上限和自主权级别。 |
| 自主权矩阵 | 可横向滚动的表格，每个操作类别一行，显示章程授予的级别和该类别的上限。达到上限的行有标记。上限（对外发送、合并与部署、支出为 L2；人员编制为 L1）是策略常量，不是设置。 |
| 当前线程 | 每个线程的主题键、类型、状态和最近活动。 |
| 当前事实 | 按召回顺序显示的事实，每页 20 条，含生效起点、可信度和涉及对象。“加载更多”从最后一条已加载事实之后继续。某一页失败时显示错误和“重试”按钮，重复同一请求，首页也一样。 |

宿主页面提供会话导航时，发消息按钮可打开常驻智能体的主会话。调用者有权编辑身份页时，Host 会在首次联系时打开主会话。档案顶部汇总最近线程活动、每日预算上限、最高自主度与活跃线程数。记忆列表按内容或关联对象筛选当前已加载的事实，并显示原始会话和事件编号。

档案的章程、能力配置、职责、自主程度、记忆和会话各有独立标签。Host 提供运行与开销记录时，档案概览会显示近期任务运行及预算用量。启用 Duty 后，Space 所有者可以从档案操作菜单或「运行与授权」区暂停或恢复尚未归档的常驻成员接收职责。能力配置显示生效的章程模型和目录中的当前 Host 默认模型。运行配置显示生效的智能体预设、职责接纳、安静时段与按操作划分的授权。从成员操作菜单可以在组织架构中查看可见任职，也可以为符合条件的常驻成员打开原生下线草稿。已保存的试用通过结果等待运行生效时，档案会显示待转正，获授权的所有者可以用原评估重试。「编辑运行预设」可以暂存兼容的已注册预设。

### 将事实标记为有误

“标记为有误”打开一个表单，需要 1 到 500 个字符的原因。确认后调用 `correctFact`。Host 把失效时间设为当前时间，并记录该成员为操作者，因此该事实立即不再有效：页面移除它，重新读取也不再列出。表单打开时焦点移到原因输入框；确认后移到下一条事实（最后一条则移到提示）；按 Escape 或取消会把焦点还给该事实的按钮。已经失效的事实会随提示被移除。没有写权限的成员会就地看到拒绝信息，事实保持不变。

### 提交章程草稿

选择「编辑章程」打开侧栏抽屉，可以修改使命、职责、自主权级别、每日预算和智能体能力配置。能力编辑器从 Host 读取模型、技能、MCP 服务和插件，并保留系统提示词中的换行。提交时以当前章程为基准暂存已修改的字段。编辑器将已保存提案中的变更与当前版本对照。「使用 DSH 起草」会打开原生对话，提供相同的草稿与审批操作。Client 重启后可以在档案中重新审阅待处理提案。启用人类收件箱后，有权编辑身份页的成员可以批准并应用草稿。基准版本过期时，Host 会拒绝请求并返回当前版本。


### 无障碍与响应式行为

档案标签页支持方向键切换。各区块有无障碍名称，自主程度矩阵为可聚焦的滚动区域。窄屏下标签栏可滚动，指标摘要切换为两列。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client 导出通过 Cordis 效果注册语言词典，并为每个插槽注册一个档案占用者。占用者通过 `residentProfile` Remote 命名空间读写档案。章程编辑器分别读取 Host 模型目录和所选预设的插件清单，单个目录读取失败时仍显示其他可用选项，并提供重试。页面卸载或切换常驻智能体时取消读取请求。已提交的更正或草稿继续处理。

操作类别和上限复制自 [`resident`](../resident/README.zh.md) 的 `ACTION_CLASSES` 与 `AUTONOMY_CAPS`，因为来自其他插件的值导入无法进入浏览器包。任一副本偏离时，测试会失败。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言词典与插槽注册 |
| [`src/client/slots.ts`](src/client/slots.ts) | 档案插槽声明 |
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

- **Remote 命名空间** — `remote.residentProfile` 由控制器包生成的 `./remote` 贡献提供。Client 入口先挂载它，再注册插槽占用者；`src/client/port.ts` 中的类型视图在本包中手写声明。
- **草稿审批** — 保存后关闭编辑器会重新读取关联人类收件箱的提案。重新打开编辑器即可审阅和应用该提案。
- **草稿字段** — 编辑器支持修改智能体能力配置、使命、职责、自主权级别和每日预算。
- **更正只做失效** — 页面把事实标记为有误，但不写入替代事实。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
