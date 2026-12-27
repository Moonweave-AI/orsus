---
description: "使用与调试实验性的 Web Agent Teams 面板和智能体集群页面。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-agent-team

[English](README.md) | 中文

## 概述

本包向 Web 会话添加 Agent Teams 面板，让用户检查当前 roster 和共享任务板，并导航到 teammate 会话。面板从命令面板的“智能体团队”条目打开；团队有 teammate 或任务后，也可从会话页头的“集群”按钮打开。它从共享 Session store 读取 Lead Session 的 `agentTeam` 投影，Host 投影 frame 使其保持最新而无需刷新控件，并让 child history 导航保持在稳定的 addressed-subagent 路径上。通过实验性 Agent Teams bundle 选用。它不扩展稳定 API Proxy、不存储 Team 状态，也不注册面向模型的输入。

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

在工作会话或可写消息的输入工具栏中选择**调用 CLI** 终端图标。选择主机目录和外部执行工具。CLI 仅接收单独提交的任务。主机集群保留结果并在原会话中显示，不向频道成员发消息。CLI 使用自身账户和文件权限。支持转发审批请求的工具会在任务旁显示请求。若缺少执行工具，请在当前配置中启用所示插件，重启 Orsus，登录 CLI 并选择**检测 CLI**。

在工作会话侧栏或管理页展开**消息中的 CLI 任务**，按频道、引擎和任务名称选择原结果。列表仅显示当前空间内你本人发起且频道仍可写的任务。缺少发起人标识的旧记录不显示。打开结果不会重新执行任务或发送消息。

通过 [`@moonweaveai/orsus-experimental-agent-team-profile`](../agent-team-profile/README.zh.md) 启用本包。这个组合包同时提供团队服务、工具与 Web 界面。Web Client loader 挂载 `/client` export；root Host export 不执行行为，本包也没有用户配置字段。

### 检查并导航 roster

面板展示一个会话的团队：等待答复的请求及其按钮、每个成员当前在做什么、团队任务，以及一个为本会话打开智能体集群页面的按钮。面板保持打开时，任务和成员更新会直接出现。请求背后的工作区记录只在面板或页面打开时读取。会话或 Session 列表正在加载时，面板显示加载提示；加载结束后仍无 Team 值时，显示不可用提示。

Space 的默认团队仍使用预设名称时，面板和页面会根据工作区团队记录中的显示键，按界面语言显示团队名称。

空间角色为查看者（guest）的成员无法发送消息，输入框中不显示“集群”开关。

成员行展示持久名称、状态、当前步骤或角色，以及共享 `modelSelection` 投影在可用时提供的模型。当前会话带有“当前会话”标签且不可选择，provisioning 与 failed 成员同样不可选择。在 teammate 会话中选择 Lead 会直接打开 Lead Session。选择 active teammate 会打开其普通 continuable 子会话地址。Host 在打开历史时校验 parent、child 与 mode；后续人类提示词使用同一 addressed-subagent 会话。

### 查看智能体集群

“智能体集群”页面（`#/cluster`）展示每个智能体正在做什么，成员也可以在此操作。页面的数字和列表来自 Host 汇总的同一个工作集合（`querySwarmWork`）：对话、侧边对话、任务、运行，以及尚未开始的进行中目标、项目和自动化，各自带有实际状态。Host 答复前页面显示加载状态，无法答复时显示错误和“重试”。“实时”为每个智能体绘制一条泳道，未分配的工作单独列出；`#/cluster/map` 绘制智能体及其工作，展开节点后显示其下记录的步骤、智能体和工具；`#/cluster/queue` 默认展开已完成的工作。任何缩放级别下点击节点都会展开。图谱的搜索还会向 Host 查询尚未展开的轨迹，每次返回有限条数，可点按钮查看更多。

实时状态来自唯一的流 `residentProfile.followAgentStates`。本包是它唯一的读取者：它写入头像、首页和本页读取的共享活动与实时工作存储，因此同一变化在所有地方、所有窗口同时出现。连接丢失时两个存储被清空，重新连接后的第一帧整体替换它们。

成员可以答复请求、向正在工作的会话发送消息、暂停或恢复智能体、停止其工作、发起新目标、添加步骤以及调整队列顺序。含多个问题的请求，或仍由其会话持有的提问，改为在收件箱或该会话中打开。发送消息和停止作用于当前正在运行的工作所在的会话。详情栏还可以打开智能体的组织档案、把没有组织记录的团队成员加入组织，以及打开任务目标背后的项目。操作失败会显示在页面上。正在使用某个智能体的消息或回答输入框时，详情栏停留在该智能体；页面打开期间，未发送的文字按智能体分别保留。包含多个智能体、或由另一会话牵头的任务目标，另有一个调整计划的输入框，按任务目标分别保留草稿，文字发到牵头会话。发起新目标按“一项工作一个会话”的规则打开会话，并复用空白会话。文字正在发送的输入框保持锁定，离开后再次显示时也是如此。团队菜单可把页面限定到某个团队，“详情”展示发生过什么、交接内容、谁能改什么以及工具与副本。

### 查看任务板

从两个任务起，面板用与智能体集群页面相同的地图绘制团队任务，包括依赖、折叠、平移和缩放。只有一个任务时显示一行及其状态，没有任务时直接说明。

任务下方列出提示性写入范围的重叠警告。Team agent 通过工具创建和更新任务；面板不提供任务编辑控件。当投影报告某条持久 Team 记录被拒绝时，面板在最后有效的成员与任务上方显示该失败。

-----

超过 30 行的泳道、队列列表和未分配工作只绘制窗口附近的行。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client export 通过 Cordis effect 注册 locale dictionary、标题栏按钮与面板、输入框控件、智能体集群页面及其侧边栏入口，并挂载 resident profile Remote namespace。Dispose plugin fiber 会移除它们。

面板渲染在会话容器外，固定在视口右侧。命令面板条目打开面板并把焦点移入其中；点击外部或按 Escape 关闭，焦点回到打开它的控件；切换会话也会关闭。成员与任务来自 `useSessions`、`useSessionStatus` 与 `useSession`：Lead 身份来自当前 Session 的 subagent 地址，Team 视图来自 `projectionsBySession[lead].values.agentTeam`。请求及其答复经由智能体集群页面的 store 与操作。

| 文件 | 职责 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | locale、导航与 slot registration |
| [`src/client/TeamPanel.tsx`](src/client/TeamPanel.tsx) | 会话的团队面板：请求、成员、地图与面板交互状态 |
| [`src/client/SwarmPage.tsx`](src/client/SwarmPage.tsx) | 智能体集群页面 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |
| [`src/index.ts`](src/index.ts) | 不执行行为的 Host entry |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Agent Teams bundle](../agent-team-profile/README.zh.md)——挂载本 Client plugin 的公开 opt-in bundle。
- [Agent Teams service](../agent-team/README.zh.md)——权威 roster、task 与投影行为。
- [会话 UI](../../client/ui-conversation/README.zh.md)——稳定 header slot 与 addressed-subagent 导航表层。
- [实验性包](../README.zh.md)——孵化状态与发布规则。

-----

<a id="model-experience"></a>
## 模型体验

无直接影响，因为该浏览器 projection 不注册面向模型的输入。

#### KV Cache 影响

无直接影响；Team 工具与普通会话提交负责后续任何模型可见用途。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **没有 mailbox timeline**——投影视图只承载 roster 与任务；不显示 peer 消息。
- **晚启用插件** — 在已经打开的会话中启用 Agent Teams 后，需要刷新页面才能接收其 Team 投影。
- **模型可用性** — 仅当共享 store 包含该成员的持久选择或请求时才显示模型。冷缓存中缺少的值会保持缺失，直到正常 Session 加载或实时更新提供它们。
- **普通 child continuation**——导航后发送的人类消息使用稳定 addressed-subagent 提示词路径，而不是 Team peer mailbox。
- **没有 lifecycle 或 workspace control**——panel 不能 spawn、rename、delete 或 interrupt teammate，write scope 仍只是提示性 metadata。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
