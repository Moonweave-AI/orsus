---
description: "查看带关联项目的共享目标，读取同一组工作统计数，并编辑仅所有者可用的 MCP 与字段所属策略。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

[English](README.md) | 中文

## 概述

这个插件提供 Web 目标面板、Host 工作统计服务、一个供“自动化”页面使用的规则提供方，以及一张仅所有者可用的设置卡。目标页读取目标树和关键结果，并为每个目标显示负责人、贡献者、关联项目、起止日期和剩余天数。`ctx.workMetrics` 是待决事项、到期任务、运行中智能体和目标进度这些统计数的唯一 Host 来源。自动化编辑器编写触发、扁平条件和动作，对一条示例记录做干运行，并阅读运行记录。应用中心记录 MCP 动作类别、允许的常驻智能体，以及每个外部字段的所属方。页面读取会重新检查空间访问权。应用中心重新检查本机 Host 所有者。Host 分别提供 `goalsPage`、`automationsPage` 和 `appCenterPage`，并提供 `ctx.workMetrics`。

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

把 Host 插件与 Space、space-peer-auth、objectives、residents、human-inbox、agent 服务和 automations 一起挂载；缺少任一服务会在加载时失败。设置、自主权、组织和空间聊天服务在已挂载时读取，不是必需项。在带有 slots、locale、layout、renderer、sidebar 和插件页的 Web 组合中挂载它的 `/client` 入口，即可加入目标侧边栏入口、自动化编辑器和应用中心卡片。每个浏览器页面等待自己的 Remote 命名空间，在 Host 控制器挂载之前保持空闲。

### 工作统计

`ctx.workMetrics` 为一位已验证的 Space 成员统计工作量。首页、收件箱和目标页都从它取数，因此数字一致。每项统计只覆盖该成员有权读取的内容。

| 成员 | 结果 |
|---|---|
| `read(member, { now?, signal? })` | `WorkMetrics`：`generatedAt`、`pendingDecisions`、`due`（`overdue`、`upcoming`）、`runningAgents`，以及 `goals`（`active`、`achieved`、`atRisk`、`unmeasured`、`progress`）。 |
| `dueTasks(member, { now?, signal?, horizonHours? })` | 到期统计背后的未完成带日期任务，每项含 `id`、`title`、`due` 和 `mine`，不截断。 |

`pendingDecisions` 统计未进入该成员“稍后”队列的待处理审批、草稿、申请和提案收件箱项。任务未被取消、不是核验任务、且未处于已完成并通过验收的状态时才算未完成。截止时间已过的任务计为逾期；只有日期的截止时间（UTC 午夜）在该 UTC 日结束时才算过期。在 `workMetrics.dueWindowHours`（默认 24，范围 1 到 720）内到期的任务计为即将到期。`runningAgents` 统计该成员可读、且有运行中线程的本空间常驻智能体。成员所在空间不是目标所绑定的空间时，`goals` 为 `null`；`progress` 是进行中和已达成目标进度的平均值，没有目标时为 `null`。目标树响应中的 `summary` 携带同一组 `goals` 统计。该服务没有 Remote 命名空间；Host 控制器传入它已验证的成员。

仅监听本机回环地址的配置可将 `spaceId` 设为 `$local`。`automations.spaceId` 可省略或同设为 `$local`。组织页面会等待本机所有者获得唯一活跃空间的访问权，然后将该空间标识保存到 StorageDomain。之后即使再创建空间，页面也只服务已保存的空间。若该空间归档或本机所有者失去访问权，页面将拒绝访问。受管或共享部署使用显式标识。

### 自动化编辑器

请先登录 Space 再打开编辑器。成员身份或权限变化会清除已加载的规则、草稿和运行记录。

编辑器需要 Host 上已加载的 [`automations`](../automations/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md)。把它的设置放在 `automations` 之下。`automations.spaceId` 为 null 时使用目标页的 `spaceId`，因此只配置了 `spaceId` 的部署仍能加载。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    spaceId: space-1
    automations:
      spaceId: null
      maxListedRules: 100
      maxRuns: 50
      maxFieldChars: 500
      samplePageLimit: 50
      maxActions: 10
      maxConditions: 20
```

每次调用都需要通过 `space-peer-auth` 登录、且在该空间内处于活跃状态的人类成员，主体种类为 `local-user` 或 `account`。智能体被拒绝。允许列表上的路由是 `automationsPage/list`、`automationsPage/save`、`automationsPage/deleteRule`、`automationsPage/disable`、`automationsPage/test` 和 `automationsPage/history`。创建把授权人设为调用者。更新、删除和干运行要求同一调用者仍是该规则的授权人，并且仍能写作用页面。不是授权人的读者可以列出规则并阅读运行记录。运行记录会略去调用者当前不能读取的记录上的运行。授权人不能再写作用页面时，`authorizerActive` 为 false。缺失的页面、另一个空间的页面、未激活的页面，以及调用者不能读的页面，都是同一种未找到结果，因此探测不能确认规则存在。

页面编辑一份扁平草稿。嵌套条件树保持锁定，并按已存储的树保存，直到授权人解锁；解锁会清空这些行。规则的作用页面在创建时确定：提交其他页面的更新会被拒绝，编辑器以只读方式显示它。规则可以绑定到成员可见的组织团队或聊天频道；绑定只是目录元数据，不改变匹配和派发。组合了常驻智能体注册表时，ask-resident 动作的智能体从可读的常驻智能体中选择。仍处于启用状态且使用已停用 `signal` 触发器的规则标为不受支持；`disable` 不改写规则即可停用它。编辑器有未保存的输入时，自动化页面拒绝关闭侧边详情。`test` 对一条示例记录调用 `ctx.automations.test`，从不调用 `ingest`。落在规则范围之外的示例是一次不匹配的干运行。尚未保存的规则不能试运行。空间里的旧触发器只读。触发器为 `signal` 的已存储规则仍会列出，状态为未运行：编辑器以只读方式显示其字段，不向其他规则提供 `signal` 选项，并在改选其他触发器之前拒绝保存该规则。刷新会保留已编辑的草稿及其起始修订号，因此保存会报告冲突，而不会覆盖较新的修订。“放弃更改并重新加载”会丢弃草稿及其修订号。已存储的数值型 `eq` 或 `neq` 值（包括指数形式）在保存时仍是数值，除非用户把它改写成非数值文本。新建规则在没有结论就失败后，页面会要求用户先刷新再重试。

“规则”创建入口使用原生 `automation-rule` 会话。经验证的本地成员可以在对话中审阅已记录的提案，选择可编辑的页面，再启用或放弃规则。Host 通过 Session Query 读取指定的已完成回复。批准将创建已启用的规则，外部动作仍需单独授权。首次决定在重载后保留。本地产品会话之外的空间账户可在具备写权限时使用手动规则构建器。

本插件不再为编辑器注册侧栏入口或主面板，而是把规则注册到 [`client-ui-schedule`](../../client/ui-schedule/README.zh.md) 的 `scheduleAutomationRules` 注册表；该包的“自动化”页面在“规则”类型下把它们与定时任务并列显示，并在详情区打开编辑器。侧边详情显示规则名称、随编辑更新的触发条件和动作摘要，以及编辑控件；权限检查、只读规则、授权人提示和干运行均不变。规则已停用、来自旧触发器、使用 `signal` 触发器或授权人已失效时，规则行显示“未运行”。没有 `client-ui-schedule` 时规则提供方不会挂载，其他页面照常挂载。

“运行记录”页签显示执行历史。“修订历史”读取引擎持久化的快照，可在当前版本仍匹配时将旧版本恢复为新版本。删除需要按住确认。

### 目标

在 `objectives` 和 `space-peer-auth` 旁挂载 Host 插件，并在具有槽位、语言、布局、渲染器和侧边栏的 Web 组合中挂载其 `/client` 入口。Host 配置必须提供 `spaceId`：不含空白字符的非空空间标识。目标服务没有逐记录的空间标识。请配置显式空间标识，或使用上文仅限本机的 `$local` 绑定。

页面在打开和点击刷新时读取数据。摘要行显示工作统计中的目标统计：总体进度、进行中、有风险和待核对的目标。每个目标是一张卡片，含负责人、贡献者、关联项目、起止日期、进度条和关键结果；筛选标签缩小列表范围，空状态只提供一个操作。数值和金额目标显示当前值与目标值，布尔目标显示完成状态，任务比率显示百分比。目标进度采用 Host 对其自身关键结果的加权平均值；子目标不参与父目标进度。数据源缺失时保留上次值并显示警告；无数据的结果显示明确提示。展开历史可阅读每个保留样本，包括本地日期、数值和测量状态。

具有编辑权限的活跃成员创建目标时可选择预设时长或自定义日期，从空间内的活跃成员和未归档常驻智能体中选择贡献者，并关联自己有权读取的 Space 项目。负责人不在贡献者选项中。关联项目只对能读取该项目的成员显示；保存替换列表时，会保留编辑者无权读取的项目关联。已离开的贡献者会标为前成员并保留在列表中，直到被移除，且不能再次添加。负责人可修改自己的草稿和进行中目标的标题、状态和时间区间，在目标编辑器中添加关键结果，记录进展，移除自己设定的关键结果，或删除目标。来源标签标识手动测量或已绑定解析器的结果。

自动关键结果统计活跃且未取消任务的完成率。计入的任务继承 Space 阅读权限，且所有活跃人类成员都能读取其当前修订。首次测量在创建时执行，之后按目标服务的刷新计划执行。

目标负责人可以设置信心并在记录进展时写备注。空间所有者或管理员可把自己的目标分配给其他活跃人类成员。删除会从目标树隐藏叶子目标。撤销会恢复其状态和测量记录。

### 应用中心

卡片在插件页上的 id 是 `app-center`，顺序 48。它不是空间成员路由，也不在 space-peer-auth 的一元调用允许列表上。只有当对等方的主体种类是 `owner`、连接仍然有效、space-peer-auth 已挂载，且这次查找没有把对等方绑定为空间成员时，调用才会被接受。空间成员的对等方同样以主体种类 `owner` 创建，因此拒绝他们的是成员绑定。缺少校验器时调用被拒绝。

卡片在本插件上保存两份易变列表。一行 MCP 策略写明服务器、动作类别，以及允许使用它的常驻智能体。它不保存命令、环境变量、请求头、URL 或令牌。这些留在 MCP 客户端上。自主权服务已挂载时，由 MCP 客户端为所列服务器注册的工具使用所列类别，未列出的服务器保持 `external-send`。服务器取自 MCP 客户端写在工具定义上的 `mcpServer` 字段，从不取自工具名称。非空的常驻智能体列表只放行所列常驻智能体：自主权关卡在任何级别都会拒绝其他常驻智能体的调用，空列表放行所有常驻智能体。该列表作用于常驻智能体；其他智能体不经过自主权关卡。保存结果以提示条显示，离开插件页后仍然可见。一行同步声明写明外部工具、字段和所属方，`space` 或 `external`。两边的值不会被复制。

Webhook 规则、A2A 暴露、信息源和消息连接器在这里没有不含密钥的列表或编辑接口。卡片为每一项显示只读说明，并且不读取它们的配置。连接密钥不会到达浏览器。

`maxServers` 默认为 32（1–200），`maxResidents` 为 24（1–64），`maxSyncFields` 为 64（1–200）。设置了 `settingsNamespace` 时，它就是设置写入使用的加载器条目 id；否则卡片使用挂载本插件的条目。一次写入先检查所有者、修订栅栏和策略，再调用设置服务。未知字段、重复行和超出上限的列表会被拒绝，并且什么都不写。插件配置里的无效文档会阻止启动。启动之后发现的无效文档会被隐藏，直到所有者替换它。本插件关闭通用设置表单，因此这张卡片是编辑器。


### 无障碍与响应式行为

目标和自动化使用原生选择框、输入框、折叠区和带名称的列表，所有控件都可按 DOM 顺序用键盘操作。目标树是带名称的列表。编辑器中的每个条件和动作行都是带名称的分组（`条件 1`、`动作 1`）。焦点环使用 `:focus-visible`，布局随阅读栏宽度调整。目标和自动化接受正整数属性 `longListThreshold`（默认 100，无效值抛出 `GoalsDashboardsConfigError`）；超过时根目标或运行历史使用 `content-visibility: auto`，跳过屏幕外布局，条目仍在无障碍树中。未做真实浏览器验证；jsdom 测试覆盖角色、标签和 CSS 规则。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

Client 先挂载本包生成的 Remote 方法，再注册各页面。

Host 入口 `apply` 将 `AppCenterController` 挂载到 `appCenterPage`。应用中心命名空间与 `ctx.settings` 和自主权服务分开。`read` 和 `replace` 是浏览器方法。`replace` 在调用 `settings.mutate` 之前重新检查本机所有者。冲突或策略拒绝都不会写入。浏览器在保存失败时保留草稿。

`goalsPage` Remote 命名空间与 `ctx.objectives` 分离。每次读取都会先核对已核验成员资格和配置的空间，再访问目标树。响应省略绑定定义和历史记录操作者。这些共享目标对配置空间的所有已核验成员可见；服务没有记录级访问策略。查询失败时显示本地化重试提示，普通重新加载失败时保留先前的树。身份验证或空间访问被拒绝时撤下先前的树。卸载或替换端口会中止先前请求，并忽略其延迟结果。 活跃且具备写权限的人类成员可以创建由本人负责的目标，为本人进行中或草稿状态的目标添加手工数值关键结果，并记录手工结果的进展。每个测量样本记录已验证的成员身份。

历史是每个关键结果的数值历史，以样本列表呈现，不是重建的历史目标进度。原生展开控件保留键盘访问，窄布局允许身份和标题文本换行。macOS 顶部内边距在页面的 28px 基础上叠加窗口框架安全间距。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：合并后的配置与各控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：生成的 Host Remote 挂载后注册各页面和应用中心卡片 |
| [`src/app-center/controller.ts`](src/app-center/controller.ts) | 仅所有者可用的应用中心控制器及其设置写入 |
| [`src/app-center/policy.ts`](src/app-center/policy.ts) | MCP 与字段所属检查，不含密钥字段 |
| [`src/app-center/mount.ts`](src/app-center/mount.ts) | 插件页注册 |
| [`src/goals/controller.ts`](src/goals/controller.ts) | 目标控制器及其空间绑定 |
| [`src/goals/metrics.ts`](src/goals/metrics.ts) | `ctx.workMetrics` 服务与目标统计 |
| [`src/automations/controller.ts`](src/automations/controller.ts) | 自动化编辑器控制器及其配置 |
| [`src/automations/mount.ts`](src/automations/mount.ts) | 词典和规则提供方注册 |
| [`src/automations/Automations.tsx`](src/automations/Automations.tsx) | 编辑器页面 |

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Space](../../workspace/space/README.zh.md) 拥有目标所关联的页面和项目。
- [空间对等认证](../space-peer-auth/README.zh.md) 拥有精确一元证明允许列表和已核验的成员身份。
- [目标](../objectives/README.zh.md) 拥有目标卡片所汇总的记录。
- [自动化](../automations/README.zh.md) 拥有已存储的规则、干运行和分派。此页面不替换 `ctx.automations`。
- [实验包](../README.zh.md) 说明孵化状态。

<a id="model-experience"></a>
## 模型体验

无。这个插件不注册面向模型的输入。

#### KV Cache effect

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

工作统计：

- 统计使用该成员当前能读的记录，不是历史序列。
- 早期版本保存的仪表盘仍作为带仪表盘媒体类型的内容页留在 Space 中；不再有页面把它渲染成仪表盘。

目标页：

- 目标没有空间字段或记录级权限。为 Host 的整个共享集合配置一个空间，不要将私密目标混入其中。
- 人类负责人的姓名来自空间注册表。智能体和圈子负责人使用已存储的身份标识。
- 页面在打开、写入后和显式重新加载时刷新。测量提示反映最后一次存储的状态。
- 历史目标进度不可用；每个关键结果展示其保留的数值历史。

自动化编辑器：

- 页面上的条件是一份扁平的全部或任一列表。嵌套树保持锁定，直到授权人解锁；解锁会清空这些行。创建忽略锁定，因为还没有已存储的树。
- 成员、标签和星期列表用逗号分隔。名称里含有逗号时不能原样往返。
- 单一空间。`automations.spaceId` 为 null 时使用目标页的 `spaceId`。
- 干运行从不执行动作。创建之后不能改变作用范围。空间里的旧触发器不能在这里修改。
- 列表、页面、动作和条件的数量停在配置的上限。
- 控制器比较它刚刚读到的修订。引擎的更新不接收期望修订；写入期间发生变化会报告为无效，本包不解析引擎消息。
- 已取消的保存或删除可能已经写入。下一次列表会显示它。
- 只有人类成员（`local-user` 和 `account`）可以调用。智能体被拒绝。

应用中心：

- **仅所有者**——空间成员会被拒绝，即使其对等方主体种类是 `owner`。卡片不在一元调用允许列表上。
- **不含连接密钥**——命令、请求头、令牌和私钥留在所属插件上，不是本文档的字段。
- **允许列表依赖自主权**——常驻智能体标识仅在自主权插件已挂载时生效，且仅作用于常驻智能体。
- **只读集成**——Webhook、A2A 暴露、信息源和消息连接器在这个分支上没有不含密钥的列表接口。
- **只声明**——同步行写明所属方，不执行同步。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

Host 和浏览器入口使用分开的编译配置。控制器通过注入的注册表读取 Space，并按错误名称识别账本错误。它不导入账本实现。本包与同一能力的其他页面共享目录，各自位于独立的 `src/<页面>` 文件夹。目标控制器适配现有目标数据，不持有持久化状态或刷新定时器。应用中心的列表是本插件的易变字段，因为 MCP 客户端不保存动作类别或常驻智能体允许列表。`appCenterPage` 留在空间成员一元调用允许列表之外。通用设置表单已关闭，因此这张卡片是唯一的编辑器。`editorSpaceId` 在设置了 `automations.spaceId` 时使用它，否则使用目标页的 `spaceId`。共享的注册文件保持可加，以便本包里的另一个页面能与编辑器合并。

</details>
