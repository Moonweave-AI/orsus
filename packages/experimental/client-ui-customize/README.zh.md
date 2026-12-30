---
description: "Web 插件、应用、自动化和设置页：已连接应用、插件、MCP 服务器、技能、智能体自主程度、允许和凭据引用。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-customize

[English](README.md) | 中文

## 概述

本包是 Web 客户端插件，添加插件页和自动化页，以及空间、智能体、应用和凭据设置。插件页分为应用、MCP、插件和技能四个标签，为每个应用、MCP 服务器、插件或技能打开完整页面，并连接应用账号（含 Google Colab、微信和 QQ）。设置管理空间及其成员和智能体、已连接应用的通用规则、默认和每个智能体的自主程度、允许和凭据引用。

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

在挂载了工作区域和 `workspace-people` Host 插件的 Web 配置中启用本包；组织配置已经启用。插件面板的 id 是 `customize`，自动化面板是 `automations`。设置中新增 `workspace`、`agents`、`apps` 和 `credentials` 分区。它们都等待已登录的空间成员。启用 [`integrations`](../integrations/README.zh.md) Host 插件时，应用标签列出可连接的应用；否则只列出 MCP 服务器及其模板。

| 页面 | 读取 | 运行 |
|---|---|---|
| 插件 | `plugin`（插件和 MCP 服务器）、`skill`、`person` 和 `integrations` Remote | `setPluginEnabled`、`installPlugin`、`testConnector`、`inspectExtensionSource`、`installExtensionFromSource`、`importMcpServersJson`、`removePlugin`、`reauthConnector`、`createSkill`、`updateSkill`、`assignSkill`、`deleteSkill`、`restoreSkill`；`integrations` 的连接、检查、修改、断开、登录、读取、Webhook 和设置 |
| 自动化 | `schedule`、`automation`、`project`、`person` | `createAutomation`、`createSchedule`、`runNow`、`testAutomation`、`createWebhookSecret`、`setAutomationOn`、`setSchedulePaused`、`updateSchedule`、`updateAutomation`、`duplicateSchedule`、`duplicateAutomation`、`deleteSchedule`、`deleteAutomation` |
| 设置 | `space`、`credential`、`allowance`、`person`、`plugin` | `renameSpace`、`deleteSpace`、`inviteMember`、`removeMember`、`setMemberRole`、`createAgent`、`retireAgent`、`restoreAgent`、`createCredential`、`rotateCredential`、`deleteCredential`、`setAutonomy`、`setDefaultAutonomy`、`setAgentEnvironment`、`revokeAllowance` |

在插件列表中开启插件时，如果该组合包注册了 `plugins.bundle.activation`，页面会显示它的首次使用引导；引导的详情操作在设置标签页打开该插件的页面，页面没有可配置内容时打开概览。插件页的设置标签页容纳注册到 [`plugins.item`、`plugins.bundle.config` 和 `plugins.row.config`](../../client/ui-plugin-manager/README.zh.md#use-this-package) 的条目。页面还在标题旁绘制 `plugins.detail.badge`，在页头绘制 `plugins.detail.actions`，在概览中绘制 `plugins.detail.section`；添加菜单以 `plugins.add.actions` 条目开头。概览中列出的每个运行中的组件都有一个设置控件，用来打开为该组件注册的 `plugins.detail.section` 条目；`ui-plugin-manager` 提供根据组件配置 schema 生成的表单。

拒绝会在通知里说明原因，可撤销的修改提供“撤销”，需要审批的修改会提示已发到收件箱。对于能力安装，`CAPABILITY_APPROVAL_REQUIRED`、`CAPABILITY_DIGEST_MISMATCH` 和 `CAPABILITY_SCOPE_DENIED` 会映射为本地化恢复提示，展示待审草稿引用、收件箱跳转链接以及重试、重新识别或回滚操作，且不会调用 `setPluginEnabled`。若安装因软件包需要运行安装脚本而被 pnpm 中止，会弹出对话框列出这些软件包；**允许这些脚本并重试**会在 `approvedBuilds` 中带上它们的名称，再次执行安装。

把工作区默认、单个智能体或所有智能体提升为完全访问权限前，会先要求确认风险；取消后保持原来的模式，降低模式则立即生效。

应用按功能分组。每个详情页从顶部开始显示，返回后恢复原标签的滚动位置。模板直接打开对应服务器的连接设置。未连接的服务器会说明何时可以查看工具。

Windows 主机提供本机 QQ 和微信连接时，点击连接即可开启后台更新，自动发送保持关闭。对话框区分等待聊天通知、仅有预览和监听启动失败。

`#/plugins` 和 `#/plugins/<app>` 显示应用，`#/plugins/mcp[/<id>]` 显示 MCP 服务器和开箱即用模板，`#/plugins/plugins[/<id>]` 显示插件，`#/plugins/skills[/<id>]` 显示技能；所有 `#/customize…` 地址都会转到对应位置。插件列表不列出本机消息插件包，从微信和 QQ 的应用页面打开它的设置。连接状态严格区分已验证连通（带最近一次成功时间）、已登录但当前无法连接（带重试与明文原因）、登录已过期、已登录待验证和未连接，绝不因保存了凭据就显示绿色。应用页面列出可尝试的请求、应用定义带有呈现信息时的实时视图、智能体可以做什么（范围，以及每个操作的允许、每次询问或禁止）、账号、可触发自动化的变化、最近使用和基本信息。对发送或删除类操作选择允许时会再次确认，断开连接前会说明将删除什么。登录信息只在连接对话框中保留到 Host 保存为止。“自动化”页面的详情面板停靠在列表旁，窄宽度下排在列表下方；`N` 新建，`J` 和 `K` 切换条目，`Escape` 关闭面板。

还没有规则时，自动化面板提供智能体起草、从模板开始和手动创建三个入口。添加规则后才会显示规则筛选和批量操作。面板按空间和成员保留当前编辑器、尚未提交的描述和修改，切换页面或在同一标签页重新加载后仍可继续编辑。标签页最多保存八组空间和成员记录，每组最多八条草稿、131,072 个字符。过大的草稿会显示提示并仅保存在内存中。保存或丢弃会清除草稿。离开面板会取消正在生成的草稿，返回模板时不会再次请求模型。“预览步骤”只检查草稿，不会执行任务。开启规则后，打开已保存的规则即可立即运行、查看运行记录或暂停。新增的智能体步骤每次运行默认上限为 65,536 个 token。编辑步骤即可调整上限，也适用于原先预算较小的规则。 运行记录中的已发送通知可打开收件箱，新建页面可打开对应文档。无法显示智能体时会提示不可用，并隐藏内部编号。

含智能体步骤的规则在规则页上只有一个权限选项，用词与聊天一致：“请求批准”“帮我批准”（默认）和“完全访问权限”。回复草稿不提供该选项。

对空间角色为查看者（guest）的成员，自动化页面不提供新建、运行、编辑或暂停操作，规则开关处于禁用状态。其他自定义页面说明无法修改的原因：开关以及安装、连接、重新授权、移除、编辑和删除控件处于禁用状态，也不提供添加、导入或导出入口。

自动化列表下方的**会话提醒**列出智能体和成员用 Schedule 工具为会话设置的提醒：由谁设置、下次发送时间、所属会话和状态。**打开会话**进入该会话；删除前会先确认，因为提醒及其已保存的发送记录会一并移除。等待批准的提醒按丢弃处理。列表随变化实时更新，读取失败时提供**重试**；Host 不允许读取 Schedule 服务的调用方（例如非所有者的空间成员）看不到这一段，没有任何提醒时也不显示这一段。查看者能看到列表，但没有删除操作。

用户发起新修改时，上一条提示及其撤销按钮会立即移除。插件、连接或技能的开关在其修改进行期间忽略点击。加载失败的插件按拒绝代码说明发生了什么以及如何处理；插件页面另外显示代码和 Host 报告的内容。

使用“回答问题”模板或智能体为群消息提议的拟稿规则时，请选择一个 Orsus 群组及群内的一位智能体。即使模型建议了群组，也需要你亲自选择。成员发言后，在自动化的工作会话中核对草稿，再手动回复原消息。规则不会代为发送。

-----

<a id="understand-the-implementation"></a>

应用要求逐次确认的操作只提供**每次询问**和**禁止**两项。此前设为允许的操作会显示**每次询问**。

在已安装插件中打开**技能指令**，可查看当前可见的随包技能数量和正文。各项按插件包或声明的模块匹配。展开另一项会收起前一项。正文不可用时，可关闭提示返回该技能。

## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 注册面板、设置分区、侧栏入口、面包屑和 `ctx.pluginNavigation` |
| [`src/client/controller.ts`](src/client/controller.ts) | 基于存储的自定义页模型和命令 |
| [`src/client/directory/shared-directory.ts`](src/client/directory/shared-directory.ts) | 插件各部分共用的一次 `integrations.directory` 读取，在 Host 报告变化期间保留结果 |
| [`src/client/settings-controller.ts`](src/client/settings-controller.ts) | 基于存储的设置页模型和命令 |
| [`src/client/Customize.tsx`](src/client/Customize.tsx) | 插件页：标签、搜索、筛选、地址和对话框 |
| [`src/client/directory/`](src/client/directory) | 应用标签、应用页面、连接对话框、设置 › 应用，以及 `integrations` 数据源 |
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | 空间、智能体和凭据设置 |
| [`src/client/PluginPage.tsx`](src/client/PluginPage.tsx) | 插件详情页 |
| [`src/client/Automations.tsx`](src/client/Automations.tsx) | 自动化页 |
| [`src/client/automations/`](src/client/automations) | 带模板和智能体草稿的创建页、规则页、运行记录与 Webhook 密钥 |
| [`src/client/reminders.ts`](src/client/reminders.ts) | 从 Schedule Remote 读取的会话提醒 |
| [`src/client/BrandAppMark.tsx`](src/client/BrandAppMark.tsx) | 应用标志：来自 `brand-artwork.json` 和 `brand-ink-marks.tsx` 的绘图，其余用 `client-ui-primitives` 的 `AppMark` |
| [`src/client/InternetInstallDialog.tsx`](src/client/InternetInstallDialog.tsx) | 从互联网添加和添加插件市场对话框 |
| [`src/client/types.ts`](src/client/types.ts) | 合并进 `WorkspaceKinds` 的实体类型 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |

应用或目录条目的 `mark` 指明其标志。`simple-icons` 没有的标志，是按厂商公开的标志自行绘制的矢量图，使用 24 单位网格，不含文字元素、脚本或外部链接。原本为黑色的标志采用文字颜色，因此在深色模式下仍然可见。没有标志的标准沿用 `generic:*` 符号。这些标志用于识别产品，归各自所有者所有。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工作区存储](../client-workspace-store/README.zh.md) — 这些页面使用的缓存和操作接口。
- [人员实体](../workspace-people/README.zh.md) — 页面背后的 Host 实体和操作。
- [实验性包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这个浏览器插件不注册面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **安装进度** — 安装过程不显示实时输出，也无法取消。
- **构建脚本** — 需要批准依赖构建脚本的安装会被拒绝，页面没有批准入口。
- **没有手动刷新和仓库选择** — 已加载的列表没有刷新控件，任何安装都不提供 npm 仓库选择。
- **重启提示** — 只在下次启动时应用变更的 profile 不会收到提示。
- **不可用的已选项** — profile 和安装都不持有的已选组合包不出现在已安装视图中。
- **未绘制的插件插槽** — 页面不绘制 `plugins.tab` 条目。
- **智能体访问权限** — 插件页列出使用它的智能体，没有按智能体设置访问权限的控件。
- **插件市场筛选**——市场结果按类型、来源、类别和安装状态筛选，不按能力、权限或推荐状态筛选。
- **连接检查**——连接对话框没有“只检查不保存”的步骤；**连接**会先检查再保存。
- **重新进行浏览器登录**——新的浏览器登录可能新增一个账号，而不是更新原有账号。
- **凭据密钥** — 在这里添加凭据引用，密钥在提供方设置里填写。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
