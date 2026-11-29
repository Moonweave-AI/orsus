---
description: "显示空间聊天频道与私信、从中开启的工作会话、带操作的结构化总线卡片，以及消息转任务。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-chat

[English](README.md) | 中文

## 概述

本包加入聊天页面。它是带侧栏入口的 Web 主面板，Host 控制器位于 `chatPage`，由 [`space-chat`](../space-chat/README.zh.md) 提供数据。同一个页面列出已登录成员的频道和私信，与同一空间的活跃成员创建群组频道，显示每个会话的消息和投影总线信封的结构化卡片，在频道中提供可提及常驻智能体的输入框，从会话或消息开启工作会话，并把消息转成空间任务。每个失败或部分完成的结果都会就地显示给成员。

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

侧栏把会话分为需要你、置顶、群组、频道和私信，隐藏的会话收在开关后。一个“新消息”面板带收件人栏：一位收件人打开私信，两位到配置上限之间创建带名称、目标和主导智能体的群组。群组详情面板编辑目标、主导智能体和成员，交接胶囊显示智能体之间的往来并可停止。Command-K 搜索消息。智能体头像来自 `open-bot-avatar`（MIT）：列表行用静态图像，仅打开的会话播放动画。`uiNewMessage` 命令为命令面板打开“新消息”面板。从会话启动的工作会话会与会话关联（`chat_link`，仅成员可读），并在会话标题栏和详情面板显示可打开该会话的状态标签；因为没有会话结束信号，不会回传摘要。 在群组中，输入框有“回复者”菜单，可把一条消息路由给指定智能体而不用群组规则，发送后恢复规则。标题下方的横幅列出等待查看者决定的智能体，并可打开与其的私信。有回复的消息显示回复数，点开可查看该消息及其回复；正在工作的智能体会显示它在处理的消息；详情面板列出会话中最新的文件。搜索可限定在当前会话，并可加载更早的结果。新建消息表单有“智能体”标签页，只列出智能体。已归档或退役的成员保留在历史中，成为只读成员。

在挂载了 [`space-chat`](../space-chat/README.zh.md)、[`agent-bus`](../agent-bus/README.zh.md)、[`resident`](../resident/README.zh.md)、[`org`](../org/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 半部；缺少服务会在加载时失败。把本包作为 Web Client 插件启用后，侧栏会出现「聊天」。浏览器半部挂载本包生成的 `chatPage` Remote 贡献，然后等待 `remote.chatPage`，因此在 Host 控制器挂载之前页面保持闲置。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-space-chat'
  config:
    spaceChat:
      messageLimit: 200
      contentMaxChars: 4000
```

### 页面必须由谁提供什么

| 提供方 | 提供内容 |
|---|---|
| Host | 下列 Remote 路由，由 `chatPage` 下的 `SpaceChatController` 提供，每条只为已核验的空间成员 Peer 执行。 |
| `space-peer-auth` | 成员的证明。它的一元允许列表恰好列出 `chatPage/listChannels`、`chatPage/createChannel`、`chatPage/openDirect`、`chatPage/workContext`、`chatPage/getTimeline`、`chatPage/getRunReply`、`chatPage/getAttachment`、`chatPage/listReferences`、`chatPage/post`、`chatPage/convertToTask`、`chatPage/reassign`、`chatPage/freeze` 和 `chatPage/escalate`。调用其他路由不会携带证明。 |
| `space-chat` | 频道、成员校验、送达结果、卡片操作和幂等转换。Host 控制器检查新频道的范围，并在调用者所在空间查找受邀成员。 |
| `agent-bus` 与 `org` | 卡片背后的信封和线程，以及频道和卡片目标显示用的圈子名称。 |
| `resident` 与空间注册表 | 常驻智能体和 principal 的显示名。 |
| 浏览器 | `remote.chatPage`、`slots` 和 `locale`；可选的 `uiWorkspace` 与 `inputTriggers` 服务一起提供工作会话操作。页面不需要宿主面板提供档案、路由或空间 id：空间就是已核验成员自己的空间。 |

每次调用都需要通过 `space-peer-auth` 登录的空间成员。Host 以 `space-chat/unauthenticated` 拒绝其他调用者，页面会提示成员先登录。还没有或尚未选择空间时，页面提供“创建或选择空间”，点击后打开空间首页。

### 配置

所有字段可选，位于 `spaceChat` 下。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `messageLimit` | 200 | 一次时间线返回的最新消息条数。更早的消息被省略时，页面会说明。 |
| `contentMaxChars` | 4000 | 消息文本和冻结原因的最大长度，按 UTF-16 码元计。更长的文本在调用服务之前被拒绝。 |
| `workContextMessages` | 20 | 从整个会话开启工作会话时引用的最新消息条数，1 到 200。 |
| `workContextMaxChars` | 16000 | 引用消息文本的最大长度，按 UTF-16 码元计，最大 64000。优先丢弃最早的消息；单条超限消息会被截断并标记。 |
| `agentStepPollMs` | 4000 | 智能体在打开的会话中工作时，读取智能体活动投影的间隔毫秒数，最小 1000。该投影没有变更推送，因此页面采用轮询。 |

### Remote 路由

| 路由 | 作用 |
|---|---|
| `chatPage/createChannel` | 创建当前空间内的频道，加入调用者和选中的活跃空间成员，并可填写频道主题。 |
| `chatPage/listChannels` | 成员在其成员列表中的会话，每个标明种类 `channel` 或 `dm` 并含成员名称；另返回联系人：成员所在空间中未归档的常驻智能体在前、活跃成员在后，已有当前私信的一并给出。 |
| `chatPage/openDirect` | 查找或创建与一位当前联系人的私信。发给 `createChannel` 的 `dm` 请求走同一路径。 |
| `chatPage/workContext` | 检查当前频道成员资格，返回引用一条消息或最新若干消息的草稿文本，并带频道和消息 id。不引用附件和内容引用。 |
| `chatPage/getTimeline` | 一个频道及其最新消息。投影消息带有其卡片。 |
| `chatPage/listReferences` | 搜索已验证频道成员可在当前 Space 打开的来源。 |
| `chatPage/getAttachment` | 验证当前频道访问权限后读取某条消息附带的文件。 |
| `chatPage/markRead` | 确认已读至该频道的一条消息并返回该成员剩余的未读数。 |
| `chatPage/listReferences` | 在频道输入框中查找目前可读的页面和已绑定会话。 |
| `chatPage/getAttachment` | 读取随指定频道消息保存的所选文件。 |
| `chatPage/post` | 存储消息，并为每个目标常驻智能体返回一条送达结果。 |
| `chatPage/convertToTask` | 以成员自己的空间调用 `convertToTask`。已有任务的消息返回该任务。 |
| `chatPage/reassign` | 向常驻智能体发送 `handoff` 并更改关联任务的负责人。 |
| `chatPage/freeze` | 以原因冻结卡片的总线线程。 |
| `chatPage/escalate` | 在卡片的总线线程上发送 `escalate`。 |
| `chatPage/leaveGroup`、`chatPage/deleteGroup`、`chatPage/restoreGroup` | 退出群组、以创建者身份删除群组、在保留期内恢复群组。这些 Remote 不在 peer-auth 证明允许列表中。 |
| `chatPage/editMessage`、`chatPage/deleteMessage`、`chatPage/restoreMessage`、`chatPage/reactMessage`、`chatPage/pinMessage` | 编辑或删除自己的消息、恢复删除、回应与置顶。 |

`space-chat` 或总线的拒绝会成为带来源和错误码的 `space-chat/rejected`，页面对已知错误码显示本地化文本。字段为空或过长的请求会成为 `space-chat/invalid-request`。其他失败会向上传播，页面显示通用提示。

### 页面显示内容

职责投递后，频道显示常驻智能体会话中对应原消息已经完成的 Markdown 回复。「打开运行」在侧边面板显示该回复。混有其他用户或频道输入的轮次不会显示。完整历史、推理和工具原始输出保留在会话中。直接送达频道会话的待审批事项由原生会话审批处理器接收时，会占用输入区。作出决定前重新验证当前频道访问权限及该消息的投递记录。若人类收件箱插件将常驻智能体的审批发给章程指定人员，则由这些人员在收件箱中作出决定。运行标题行中的「智能体操作」菜单要求操作者可编辑该常驻成员的人设页面。各操作都会打开确认弹窗，取消时焦点回到菜单按钮。「重新分配」让另一个频道智能体经职责准入接收原请求，并保留原有记录。「升级」把原请求送到章程指定的有效频道成员的收件箱。「冻结」要求填写原因，限制当前会话继续运行，并保留已排队的输入。

频道栏提供新建和刷新操作，分为两个区段。「频道」列出所有种类为 `channel` 的会话。「私信」列出所有联系人，常驻智能体在前并带「智能体」标签，各自显示未读数；选择尚无会话的联系人会创建一个，更早的重复会话列在联系人之后。通过侧边面板填写频道名称和主题，并选择 Space 中的活跃成员。选中频道后，消息按本地日期分组，时间线独立滚动，编辑框固定在其下方。点击标题栏中的头像打开成员名单。私信输入框没有提及选择器，因为人发的消息无需提及即可到达智能体。

当 Client 挂载了工作区导航时，会话标题栏和每条消息都提供「开始工作会话」。页面通过 `chatPage/workContext` 读取引用，然后打开一个新的原生会话，其未发送草稿把该引用显示为一个输入框引用标签。成员发送草稿之前，任何内容都不会到达模型；发送时标签被替换为引用不可信内容的框，会话日志把这段完整文本记录为该成员的消息，并带来源频道和消息 id。

| 部分 | 行为 |
|---|---|
| 频道 | 每个频道一个按钮，显示范围、成员数，投影频道还有圈子总线标签。未读数统计上次确认已读之后其他成员的消息，侧栏聊天入口显示所有频道的未读总数。滚动到可见时间线末尾时，确认已读至最后一条保留消息。默认打开第一个频道。 |
| 消息 | 由旧到新。频道成员中常驻智能体的提及 `@agent:<residentId>` 显示为 `@名称`。任务和页面引用显示为标签。带任务引用的消息表示已转换。「回复」引用同一频道中的消息，发布时保存引用。 |
| 卡片 | 投影的总线信封显示其动作（征集、投标、授予、移交、升级、会议等）、线程状态、优先级、截止时间、目标和冻结原因。 |
| 卡片操作 | 移交需要选择频道中的一个常驻智能体。冻结需要原因。升级会先请求确认。线程一旦冻结或关闭，三个操作都会禁用并给出说明。 |
| 转成任务 | 在成员所在空间的频道中，尚未关联任务的消息会在悬停、获得键盘焦点或使用触屏时显示此操作。 |
| 输入框 | 回车发送，Shift+回车换行，输入 @ 打开常驻智能体选择列表，使用方向键选择，按回车插入提及标记。「提到」按钮也可以在光标处打开列表。加号菜单可添加所选文件或图片，也可以插入获准访问的页面或会话引用。发送失败会保留草稿。每个频道的草稿在切换频道时各自保留。发送进行中文本框为只读，焦点不会丢失。「添加」打开系统文件或图片选择器，也可搜索有权读取的 Space 页面、文件页面及绑定会话。所选内容保留在草稿中，直到发送或移除。上传的文件供当前频道成员读取，打开引用时会重新检查查看者的来源访问权限。 |
| 送达结果 | 发送后，消息下方只显示没有收到它的智能体：跳过及原因（被静默时段拦下的私信会说明何时重发，时间按查看者的区域格式显示），或失败以及消息是否可能已送达。送达所有目标智能体的帖子不显示任何内容。页面按频道保留结果直到被关闭，因此成员切换频道后才返回的结果在回到该频道时仍会显示。有送达失败的频道在列表中带有「送达失败」标记，打开其他频道时页面还会显示带「查看」按钮的警告。任何失败都会作为警告播报。 |
| 部分结果 | 移交已发送但任务负责人写入失败时，页面显示警告，指明任务并说明负责人可能已更改也可能没有。任务已创建但没有写入消息链接时，页面显示警告，说明不要再次转换。 |

键盘使用：消息列表是带可访问名称、可聚焦的滚动区域，「提到」列表在按 Escape、在外部点按或焦点离开时关闭。每个控件都是原生按钮、下拉框、文本框或表单。打开卡片操作会把焦点移到其第一个字段，按 Escape 或「取消」会把焦点还给打开它的按钮。操作完成后焦点移到其结果。成功使用 `role="status"`，拒绝和部分结果使用 `role="alert"`。


### 无障碍与响应式行为

频道列表只有一个 Tab 停靠点。上、下、Home 和 End 移动键盘光标，回车或点击打开频道。时间线是带名称的 log，提及菜单可用 Esc 关闭。焦点环使用 `:focus-visible`，面板宽度低于 900px 时列表和对话每次只显示一个。`Chat` 接受正整数属性 `longListThreshold`（默认 100，无效值抛出 `SpaceChatConfigError`）；超过时消息使用 `content-visibility: auto`，跳过屏幕外布局，消息仍在无障碍树中。客户端测试覆盖时间线、已读回执和键盘交互。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 把 `SpaceChatController` 挂到 `chatPage` 命名空间；命名空间不叫 `spaceChat`，因为 Remote 命名空间同时会注册同名的 Context 服务。控制器从 `ctx.verifiedSpaceMember(invocation.peer)` 构造操作者 `{ kind: 'human', principal }`，从不从请求中读取操作者、作者或空间 id。`getTimeline` 对频道成员参与的每个总线线程只读取一次，以附上卡片。浏览器半部渲染返回的视图，并把每次失败的调用映射为本地化提示。

本包把 Host 与 Client 编译面分开。`src/chat/types.ts` 中的线上类型没有值导入，双方共用；`src/chat/controller.ts` 仅 Host 使用。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：配置和控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：页面注册 |
| [`src/chat/controller.ts`](src/chat/controller.ts) | 聊天控制器及其配置 |
| [`src/chat/types.ts`](src/chat/types.ts) | 线上类型和 `space-chat/*` 错误码 |
| [`src/chat/mount.ts`](src/chat/mount.ts) | 文案、主面板和侧栏注册 |
| [`src/chat/port.ts`](src/chat/port.ts) | `chatPage` Remote 命名空间的类型视图 |
| [`src/chat/SpaceChat.tsx`](src/chat/SpaceChat.tsx) | 页面：频道列表和窗格切换 |
| [`src/chat/Thread.tsx`](src/chat/Thread.tsx) | 单个频道：时间线加载、发送和送达结果 |
| [`src/chat/Message.tsx`](src/chat/Message.tsx) | 消息、卡片和卡片操作 |
| [`src/chat/Composer.tsx`](src/chat/Composer.tsx) | 输入框和提及列表 |
| [`src/chat/DeliveryResults.tsx`](src/chat/DeliveryResults.tsx) | 每个常驻智能体的送达结果 |
| [`src/chat/model.ts`](src/chat/model.ts) | 时间、提及解析和失败提示 |
| [`src/chat/locales.ts`](src/chat/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [空间聊天](../space-chat/README.zh.md) — 频道、送达和卡片操作。
- [智能体总线](../agent-bus/README.zh.md) — 卡片背后的信封和线程。
- [空间 Peer 认证](../space-peer-auth/README.zh.md) — 已核验的成员身份和路由允许列表。
- [组织图](../client-ui-org/README.zh.md) — 使用同一 Host 模式的相邻页面。
- [实验包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该插件不注册任何面向模型的输入。在此发送的消息通过 `space-chat` 到达常驻智能体，该帧与[聊天上下文引用](../space-chat/README.zh.md#model-experience)由 `space-chat` 负责；引用只有在成员从新会话发送时才作为其消息到达模型。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **无实时更新** — 页面在打开、刷新以及每次发送或卡片操作之后加载，不会跟踪他人发送的消息。
- **只能移交给常驻智能体** — 卡片可移交给频道中的常驻智能体。对已关联任务，`space-chat` 拒绝把负责人改为真人。
- **转换范围** — 只有属于成员自己空间的频道才能转换消息，且使用默认任务标题。
- **只有最新消息** — 时间线最多返回 `messageLimit` 条消息，不能翻到更早的消息。
- **送达结果和草稿只在页面内保留** — 它们能跨频道切换保留，但不会存储。重新加载页面后会丢失。
- **任务链接** — 任务显示为带 id 的标签，页面不会打开它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
