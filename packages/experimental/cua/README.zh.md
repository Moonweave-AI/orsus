---
description: "复用 Computer Use 应用和窗口对象，通过已授权并记录日志的平台操作完成任务。"
kind: "package-library"
---

# @moonweaveai/orsus-cua

[English](README.md) | 中文

## 概述

在当前回合中，用户可允许当前辅助进程访问所有应用。回合结束或用户撤销授权后，该许可失效。系统权限、受保护的操作和其他工具仍各自执行检查。

检查应用、跨 PTC 调用保留窗口对象，并通过正常工具执行链发送动作。平台提供方负责原生执行；本库负责对象 API、请求校验、应用授权和图像接纳。变量持久性由外部 PTC 运行时负责。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

根据本机平台挂载 [macOS 提供方](../cua-macos/README.zh.md)，或注册 Windows、Linux 宿主机驱动。外部 PTC 宿主从 `@moonweaveai/orsus-cua/bridge` 导入 `connectCua` 并提供当前的 `tools.cua` 绑定。Windows 和 Linux 辅助进程的应用授权仅在当前任务内生效。可通过 `getCapabilities` 查看当前驱动支持的方法。

共享的 `cua` 工具按智能体的当前环境选择可执行的提供方。隔离桌面没有可用驱动时，调用返回 `COMPUTER_ENV_UNSUPPORTED`。原生后端会在审批后和回放时再次核对环境绑定。其他提供方负责共享工具时，原生后端的流程工具仍可用。

`waitForNode` 的首次读取和后续轮询共用一个超时期限，到期立即停止观察。回放时可以在派发输入前重试失效的目标。输入结果不明或操作后读取失败时会停止。回放保留水平和垂直滚动量，缺少方向和距离的旧步骤需重新录制。

单窗口任务直接使用 App 方法。`getApp` 读取初始辅助功能状态；需要指定窗口时使用 `getWindows` 和 `getWindow`。重新读取一个应用或窗口范围会替换其中的元素编号，不使其他窗口的快照失效。键盘输入跟随应用焦点。请求参数校验失败时，在分派前返回包含方法、参数和要求的可读消息。

观察方法会输出并返回结果。使用 `void await app.getAXState()` 只展示一份内容，或使用 `emit:false` 后打印一次返回文本。截图返回包含 `bytes`、`mimeType`、`pixelWidth`、`pixelHeight` 和 `windowId` 的 `CuaScreenshot`，图片输出回调接收同一个对象。选择文件后缀或声明图片时使用其中的 MIME 类型；格式可能是 PNG、JPEG、WebP 或 GIF。每张截图只进入一次附件处理链；`emit:false` 只抑制对象层的输出。

`tools.cua` 直接返回操作结果。截图结果保留图片 Base64，并增加供工具渲染使用的持久 `attachment` 引用；模型内容只包含坐标元数据和一张图片，不包含编码字节。截图前要求附件服务可用，并解析当前模型路由；该模型看不了图片时，本轮内改用能看图的已配置模型，结果中会说明。只借用没有报告故障、且配置中指定的凭据已存储的提供方；之后若因登录、余额或“未找到”错误失败，会再换一个提供方试一次，仍不行就改为用窗口文字工作。图片接入或保存失败会拒绝调用。对象桥接保留截图字节和已校验的元数据，不重复上传或输出同一张图片。

应用授权发生在启动、观察、截图和输入之前。任务许可绑定已选择的应用实例；长期许可要求平台验证可执行文件身份。撤销会关闭受影响的 Agent 连接，因此旧对象必须重新选择目标。取消、超时或重新连接后均不重放输入。

应用具有稳定身份时才提供“始终允许”。macOS 使用可执行文件路径及其签名要求。Windows 使用可执行文件的真实路径加有效的 Authenticode 签名者，否则加文件的 SHA-256；安装在 `WindowsApps` 或 `SystemApps` 下的应用商店应用使用包系列名称。Linux 使用 Flatpak 或 Snap 应用标识，否则使用真实路径加 SHA-256。无法读取、或可被其他账户替换的文件，只对当前运行的进程授权。命令行外壳、终端、脚本和语言宿主、用于运行其他应用的 Electron，以及 Windows 资源管理器和应用商店框架窗口，无论签名如何都不会被长期允许。用户可在“设置 › 电脑操作 › 已允许控制的应用”中收回决定。

选择“拒绝”后，只有当有人在被询问的对话中发消息时，问题才会再次出现：本机所有者，或其请求引出该次拒绝的那个人。智能体、定时任务、Webhook 的消息以及重复投递的聊天消息不算。

无法运行的辅助进程会说明原因：Windows 将 PowerShell 限制为受限语言模式时为 `HELPER_CONSTRAINED`，进程在首次回复前结束时为 `HELPER_BLOCKED`。两者都不是缺少权限。

动作返回 `dispatched:true, verified:false`；请读取新状态以验证结果。坐标操作默认使用最近返回截图中的像素；成功观察窗口或显示器后，传入 `relative: true` 可使用 0～1000 的整数比例。Host 在返回截图前解析附件归一化和当前模型的图片缩放规则，再将输入换算为原生窗口或显示器 point。窗口尺寸变化会使截图映射失效，绝对坐标遇到 `SCREENSHOT_REQUIRED` 时需要重新截图。窗口缩放后以 `WINDOW_CHANGED` 拒绝旧坐标；单纯移动窗口不改变窗口内坐标。

同一条模型回复中的调用按顺序执行，模型在全部执行完之前看不到任何结果。除 `metadata` 方法外，任一调用失败后，`CuaLookAgainGate` 会以 `LOOK_AGAIN_REQUIRED` 拒绝其后的 `pointer-move` 和 `input` 调用且不派发，直到该 Agent 的下一条模型回复开始。它只约束其看到开始的回复中由模型直接发出的调用：`run_code` 子派发（程序在下一次调用前已读到每个结果）以及模型回复之外的调用都不会被拒绝。本包、环境桌面和 Host 屏幕的 `cua` 工具都让每次调用经过该门控，其指引都包含 `CUA_BURST_GUIDANCE`：把可预期的步骤作为一条回复中的多个调用发送，并以截图结尾。

`getCapabilities` 返回 `fullDisplay: boolean`。当 `fullDisplay` 为 `true` 时，`screenshot`、`click`、`drag`、`scroll`、`typeText` 和 `pressKey` 接受不含 `appHandle` 的显示器级参数，并保留 `relative: true` 的千分比整数坐标；当 `fullDisplay` 为 `false` 时，显示器级调用返回 `FULL_DISPLAY_UNSUPPORTED`。输入方法（`click`、`typeText`、`pressKey`、`setValue`、`paste`、`drag`、`performSecondaryAction`）接受可选的 `intent`（`send`、`submit`、`delete`、`publish`、`pay`、`none`），在原生分派前由 Host 移除。`annotate` 通过 `cua/activity` 绘制带编号和标签的覆盖标记，不发送操作系统输入并原样返回 `marks`。每个输入动作和 `annotate` 通过 `output.presentationMeta` 在持久化的 `tool/result` 和 `tool/ptc-dispatch` 事件上附加可重放的步骤元数据（`marks`、`tier`、`intent`、`frameAttachmentId`），同时保持模型可见文本简洁。每次操作系统输入分派前，执行器调用 `cua/before-action` Cordis 瀑布流（`CuaBeforeAction` → `CuaBeforeActionResult`），默认返回 `{ kind: 'allow' }`，`refuse` 抛出 `NativeError`，`ask` 经由 `ctx.approval` 处理并在不可用或被拒时失败关闭，并在获得 `'allowed-once'` 后通过 `action.reinspect` 重新核对目标，若窗口、控件、内容或位置已改变则以 `ACTION_TARGET_CHANGED` 拒绝且不发送任何输入。

启用 `ctx.memoryEngine` 后，`cua_compile_skill` 和 `ctx.cuaSkillStore.compileRoutine` 将当前智能体已验证的步骤、会话引用和环境指纹保存为 `cua_procedure.v1` 候选流程。候选流程归绑定的智能体所有。未绑定时归当前会话所有。编译时不写入本地技能目录或 `persistDir`。回放前请在记忆中批准该流程。未启用记忆时，编译会注册本地技能，默认保存到 `~/.orsus/skills`。

`cua_replay_skill` 按名称或流程编号直接查找，检查当前版本是否已批准且已验证。操作系统、架构或应用身份不兼容时返回 `ENVIRONMENT_FINGERPRINT_MISMATCH`。已暂停或停用的流程无法回放。每一步输入都要经过 `enforceCuaBeforeAction`，策略拒绝或审批未通过时立即停止。回放会在流程原有作用域中为有效流程记录支持证据或反例。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>共享执行与平台职责</summary>

提供方将准备好的 helper、连接工厂和指引传给 [installCua](src/index.ts)。[NativeClient](src/native-client.ts) 负责请求关联、字节上限、取消确认和失败处理。平台连接器负责启动和连接清理。共享执行器为每个 Agent 保留一个连接，并在销毁时等待进行中的图像写入。

[操作 schema](src/protocol.ts) 定义模型参数，并单独声明 Host 专用字段。原生实现在执行时检查目标身份、窗口几何、资源上限和操作系统访问条件。本库没有独立投影的注册表或持久状态，因此不发布 invariant 模块。

`protocol.ts` 中的 `CUA_METHOD_EFFECTS` 为每个可由模型提交的方法指定一种效果：`metadata`（`getCapabilities`、`annotate`）、`observe`（`listApps`、`findApps`、`getState`、`listWindows`、`screenshot`）、`launch`（`getApp`）、`focus`（`activate`、`show`）、`pointer-move`（`hover`、`scroll`）或 `input`（`click`、`drag`、`typeText`、`pressKey`、`paste`、`setValue`、`performSecondaryAction`、`selectText`）。缺少效果的方法无法通过编译。`cuaAttestedEffect` 据此得出 `read`/`write` 效果声明（`metadata` 与 `observe` 为 read，其余方法及任何未知方法为 write），`validateCuaArguments` 按操作 schema 检查工具参数，并返回说明有效方法、可能想用的方法或该方法可接受参数的消息。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [macOS 提供方](../cua-macos/README.zh.md)
- [对象接口](src/types.ts)

-----

<a id="model-experience"></a>
## 模型体验

### 已授权的应用操作

#### 模型可见内容

平台提供方挂载共享的 `cua` 工具并提供操作指引。调用和观察使用同一套应用与窗口接口，进入正常 Session 历史。平台指引见 [macOS 提供方](../cua-macos/README.zh.md#model-experience)。

#### Token 影响

操作结果和接纳的图像增加模型输入。保留的 JavaScript 对象不会序列化进提示词。调用方重复打印会重复观察文本。

#### KV Cache 影响

结果追加到历史。保留对象不重写已有消息；更改挂载的工具或指引可能改变请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- Windows 使用 UI Automation、窗口消息和 PrintWindow。Linux 使用 AT-SPI 以及 X11 或 Wayland。X11 坐标操作可能移动系统指针。Wayland 要求目标应用窗口处于活动状态，点击时须指定无障碍元素。区域截图可能包含遮挡窗口。驱动测试使用模拟环境，原生行为需在各目标桌面上验证。
- 持久变量不会在一组连续操作期间独占应用。其他 Agent 和用户可能改变其状态。 悬停和观察不恢复先前的鼠标位置；[连续交互](../../../.agents/notes/implemented/architecture/2026-10-13-cua-continuous-hover.zh.md)不分配跨调用所有权。
- 本包保留在 `experimental`，Windows 支持和平台验证完成后可迁至 `computer-use` 组。

-----

<a id="dev-note"></a>
### 开发备注

无。
