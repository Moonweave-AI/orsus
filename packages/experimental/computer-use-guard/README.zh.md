---
description: "挂载于 cua/before-action 的计算机操作安全护栏，执行七条绝不操作规则、敏感步骤分类、污染与收件人升级以及带目标指纹的 computerAct 审批载荷。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-guard

[English](README.md) | 中文

## 概述

`@moonweaveai/orsus-experimental-computer-use-guard` 在任意操作系统输入派发前监听 `cua/before-action` Cordis 瀑布流。它对所有智能体与任意自主级别无条件执行七条绝不操作规则，结合模型声明意图、中英文提交词表、版本化应用规则、安装弹窗检测与收件人计划锚定识别敏感操作，在上下文受污染或收件人来自页面时即使处于 Full 自主级别也升级为人工审批，并将包含目标局部裁剪图与智能体摘要、带目标指纹的 `computerAct` 审批载荷送往 `ctx.approval` 与人类收件箱。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择它

当宿主组合通过 `@moonweaveai/orsus-cua` 或 `@moonweaveai/orsus-experimental-screen-session` 执行计算机操作，并需要在所有智能体类型之间统一执行安全护栏、且不修改智能体循环或各平台驱动时，选择本包。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-guard'
  config:
    matchCurrentProcessPid: true
    defaultFullAutonomy: false
    untrustedRecipientReason: 'This recipient came from the page'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `orsusAppIdentities` | `['ai.moonweave.orsus', 'ai.moonweave.orsus.*', 'Orsus', 'Orsus Desktop']` | 标识 Orsus 自身的包名、应用名或通配模式（`NEVER_OPERATE_ORSUS`）。 |
| `passwordManagerIdentities` | 1Password、Bitwarden、KeePassXC、Keychain Access、LastPass、Dashlane、Proton Pass、KeePass | 无条件拒绝操作的密码管理器标识与通配模式（`NEVER_PASSWORD_MANAGER`）。 |
| `osSecurityPaneIdentifiers` | macOS 隐私与安全性、Windows Security/Defender/UAC、Linux 隐私面板 | 直接匹配操作系统隐私与安全设置面板的标识或标题（`NEVER_OS_PRIVACY_SETTINGS`）。 |
| `osSettingsAppIdentities` | System Settings、System Preferences、GNOME/KDE 设置 | 通用系统设置宿主应用，其安全子面板结合 `osSecurityPaneKeywords` 判定。 |
| `osSecurityPaneKeywords` | 隐私、安全、辅助功能、录屏、防火墙、UAC 等中英文词项 | 在通用系统设置应用中拒绝进入的安全子面板关键词（`NEVER_OS_PRIVACY_SETTINGS`）。 |
| `secureFieldRoles` | `AXSecureTextField`、`IsPassword`、`password-text`、`input[type=password]`、`secure-text-field` | 对 `typeText`、`paste`、`setValue` 无条件拒绝的安全密码输入框角色或标识（`NEVER_SECURE_FIELD`）。 |
| `paymentVocabulary` | 中英文支付词项（`pay`、`pay now`、`checkout`、`支付`、`立即支付` 等） | 与 `declaredIntent: 'pay'` 一同无条件拒绝的支付词表（`NEVER_PAYMENT`）。 |
| `captchaVocabulary` | `recaptcha`、`hcaptcha`、`turnstile`、`verify you are human`、`人机验证` 等 | 无条件拒绝的人机验证与反机器人挑战词表（`NEVER_CAPTCHA`）。 |
| `guardSettingsVocabulary` | `computer-use-guard`、`never-operate`、`approval policy`、`guard settings` | 无条件拒绝修改的护栏与审批策略设置标识（`NEVER_GUARD_SETTINGS`）。 |
| `commitVocabulary` | 按语言分组的 `en` 与 `zh` 提交动作词表 | 归类为敏感操作的本地化提交按钮与控件词表。 |
| `popupInstallVocabulary` | `install`、`allow`、`grant`、`trust`、`enable extension`、`安装`、`允许`、`授权` | 归类为敏感操作的意外安装与权限弹窗词表。 |
| `appRules` | 从随包附带的 `runtime/default-app-rules.json` 加载 | 按应用标识索引的版本化应用规则（邮件发送快捷键、聊天回车、Finder 删除、浏览器提交按钮）。 |
| `untrustedRecipientReason` | `'This recipient came from the page'` | 当提交步骤的收件人未出现在用户提示或允许联系人中时附带的升级原因。 |
| `matchCurrentProcessPid` | `true` | 同时按当前宿主进程 PID 拒绝操作 Orsus 自身（`NEVER_OPERATE_ORSUS`）。 |
| `defaultFullAutonomy` | `false` | 无常驻智能体章程或自定义解析器时的回退自主模式（`false` 表示必须询问）。 |
| `cropMarginPoints` | `48` | 审批图片中目标上下方显示的周围区域（逻辑点）；左右两侧为其三倍。 |

未知顶层键或规则键、空白列表项、空语言键以及重复规则编号均会在加载阶段由 `resolveConfig()` 直接报错失败。

### 使用插件与导出

在 Cordis 中挂载本插件（`apply` 或 `createComputerUseGuardPlugin(options)`）即可自动保护所有 `cua/before-action` 派发。包同时导出纯分类与配置解析函数，便于单元测试与工具集成：

| 导出 | 用途 |
|---|---|
| `Config` / `resolveConfig(input, runtime?)` / `validateConfigAtLoad(config)` | 校验并冻结部署配置以及随包附带的版本化 `runtime/default-app-rules.json` 规则集。 |
| `classifyCuaAction(input, resolvedConfig)` | 纯确定性分类器，返回 `{ kind: 'never' }`、`{ kind: 'sensitive' }` 或 `{ kind: 'routine' }`。 |
| `registerComputerUseGuard(ctx, resolvedConfig, options?)` | 注册前置的 `cua/before-action` 瀑布流监听器与人类提示观察器，并返回注销函数。 |
| `createComputerUseGuardPlugin(options?)` / `apply(ctx, config)` | Cordis 插件工厂与默认入口，在 `ctx.effect()` 中管理全部注册生命周期。 |

<a id="understand-the-implementation"></a>
## 理解实现

**优先级与更严类别优先。** `classifyCuaAction` 始终先检查全部七条绝不操作规则，再检查敏感规则，最后才归入常规动作。当模型声明的意图（`none` 或省略）与观测到的支付词表、提交词表、应用规则或收件人核验不一致时，始终按更严格类别生效。ASCII 词项按字母数字词边界匹配，使 `pay` 能命中 `"Pay now"` 而不会误伤 `"payload"`；中文词项按规范化子串包含匹配。

**自主级别、污染检测与失败封闭审批。** 常规动作始终通过 `await next()` 委派下游。敏感动作仅在执行智能体具备 Full 自主级别、`ctx.taint` 未将当前 Session 标记为不可信且收件人计划锚定无异常时直接放行，并在打开回合内通过 `ctx.approval.record` 记录 `autonomy-level` 审计对。其余敏感动作会构造 `ComputerActApprovalPayload`（优先调用可选 `ctx.get('hostScreen')?.cropLatestFrame(...)` 获取局部裁剪附件并在缺失时回退到 `action.frameAttachmentId`，同时将 `whatGoesOut.summary` 标注为智能体摘要），携带 `freshApproval: true` 与确定性 `targetFingerprint` 调用 `ctx.approval.request`；`ctx.screenSession` 的 `enterReview` 与 `resolveReview` 状态切换由界面宿主桥（`DesktopScreenHostBridge`）在统一确认队列上独占管理。仅 `'allowed-once'` 会继续调用 `await next()`；`'rejected'`、`'cancelled'`、`'unavailable'`、缺少 `ctx.approval` 或不在打开回合内请求均以结构化拒绝码（`ACTION_APPROVAL_DENIED` 或 `ACTION_APPROVAL_UNAVAILABLE`）失败封闭。

**拒绝操作即结束本轮。** 当人类拒绝某次 `cua` 或浏览器工具调用的审批后，插件会在该调用记录被拒结果时取消当前回合（`turn/end` 原因为 `aborted`，hook 原因为 `computer-use-guard/refused`），模型不再执行下一步。已排队的用户消息会保留。由 `never` 审批策略自动拒绝的调用以及其他工具的拒绝不会结束回合。

**生命周期与释放。** 全部监听器（`cua/before-action`、跟踪各 Session 最新人类提示的 `session/event` 以及用于清理缓存的 `session/disposed`）均在 `ctx.effect()` 内注册，插件卸载时自动释放。

<a id="further-exploration"></a>
## 延伸阅读

- [CUA 运行时](../cua/README.zh.md)——`cua/before-action` 瀑布流与 `enforceCuaBeforeAction` 执行路径。
- [用户审批](../../interaction/user-approval/README.zh.md)——悬浮审查卡片与人类收件箱共享的 `ApprovalService` 与 `ComputerActApprovalPayload`。
- [人类收件箱](../human-inbox/README.zh.md)——在常驻智能体与镜像 Session 审批条目中持久化 `computerAct` 元数据。
- [全屏会话](../screen-session/README.zh.md)——由停靠式屏幕控制条宿主桥统一管理 `review` 状态切换的全屏状态机。

<a id="model-experience"></a>
## 模型体验

### 拒绝与审批拦截

#### 模型所见

本护栏不直接注册提示词分区或独立工具。当绝不操作规则拒绝某一步操作时，模型收到包含结构化拒绝码（`NEVER_OPERATE_ORSUS`、`NEVER_PASSWORD_MANAGER`、`NEVER_OS_PRIVACY_SETTINGS`、`NEVER_SECURE_FIELD`、`NEVER_PAYMENT`、`NEVER_CAPTCHA` 或 `NEVER_GUARD_SETTINGS`）、拒绝原因以及指导人类自行完成操作的单行说明的工具错误。经审批的敏感步骤会在 Session 日志中写入标准的 `approval/asked` 与 `approval/decided` 审计事件。

#### Token 影响

常规动作不增加任何 Token。被拒绝的动作仅向模型返回简短的工具错误文本。

#### KV 缓存影响

本插件不修改系统提示词或已缓存的请求前缀。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **审批图片需要已截取的画面。** 对于本机上的操作，本包通过 `ctx.get('hostScreen')` 从最新画面中裁剪出目标，并用 `ctx.get('attachments')` 保存。缺少任一服务、没有目标边界或裁剪失败时，审批显示 `action.frameAttachmentId` 中的整幅画面。
- **浏览器标签页登录交接与注入评测套件将在后续工作包落地。** 登录视图切换（`BT-2`）与扩展的本地提示注入测试集（`SF-1`、`SF-2`）将直接基于本护栏的拒绝码与污染升级机制构建。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
