---
description: "查看共享目标，阅读仪表盘页面，并查看本周信号故事的相关度、路由到的常驻智能体和提案状态。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

[English](README.md) | 中文

## 概述

这个插件包含四个 Web 主面板。目标页展示北极星、可展开的目标树，以及带进度条和历史迷你图的关键结果，读取时不刷新绑定，也不修改记录。仪表盘阅读保存在普通空间内容页上的卡片。信号雷达以表格列出故事、相关度、被路由到的常驻智能体和发给查看者的提案状态。自动化编辑器编写触发、扁平条件和动作，对一条示例记录做干运行，并阅读运行记录。每次读取都重新检查调用者当前的空间访问权，Host 分别在 `goalsPage`、`dashboardPage`、`signalsPage` 和 `automationsPage` 下提供这些页面。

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

把 Host 插件与 Space、space-peer-auth、objectives、signals、human-inbox、workforce、residents 和 automations 一起挂载；缺少任一服务会在加载时失败。在带有 slots、locale、layout、renderer 和 sidebar 的 Web 组合中挂载它的 `/client` 入口，即可加入目标、仪表盘、信号雷达和自动化编辑器四个侧边栏入口。每个浏览器页面等待自己的 Remote 命名空间（`goalsPage`、`dashboardPage`、`signalsPage` 或 `automationsPage`），在 Host 控制器挂载之前保持空闲。

### 仪表盘

仪表盘页面不需要空间标识：每个页面都属于调用者的空间。`maxCards` 默认为 24，`maxTitleLength` 为 80，`maxSummaryLength` 为 4000，`maxSources` 为 16，`taskSampleLimit` 为 200，`storySampleLimit` 为 20。部署需要更大的文档或样本时，在 cordis.yml 里调高对应上限。

页面列出调用者能读的仪表盘，打开第一份，并在刷新或切换选择时重新加载。创建会写入一份空卡片文档。一般的重新加载失败会保留上一份页面。认证或授权失败会撤下它。卸载或更换端口会中止上一次请求。

### 信号雷达

雷达需要 Host 上已加载 [`signals`](../signals/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、[`resident`](../resident/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md)。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    spaceId: space-1
    signals:
      spaceId: space-1
      windowDays: 7
      storyLimit: 100
```

每次调用都需要通过 `space-peer-auth` 登录、且在配置空间内处于活跃状态的人类成员。`space-peer-auth` 在其精确一元允许列表中列出 `signalsPage/listStories`。其他调用者会看到请其登录，或此空间无法查看信号的提示。

#### 配置

插件要求顶层目标 `spaceId` 与 `signals.spaceId`，雷达的其余可调项位于 `signals` 之下。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `spaceId` | 必填 | 其活跃人类成员可读取此 Host 故事的空间。信号存储没有逐记录的空间标识，因此部署将整个存储绑定到一个空间。 |
| `windowDays` | 7 | 按故事最近活动时间从当前向前计算的天数。 |
| `storyLimit` | 100 | 一次调用最多返回的故事数。 |
| `signalPreviewLimit` | 3 | 每个故事下最多列出的信号数。 |
| `inboxScanLimit` | 500 | 为查找引用故事的提案而扫描的收件箱事项上限。 |

#### 页面内容

| 列 | 内容 |
|---|---|
| 故事 | 标题、信号数量、最近活动；`untrusted` 故事显示未验证来源提示；展开后可见三项相关度构成、匹配的目标标识、来源和最近的信号。 |
| 相关度 | 上次评分时存储的 `cosine * credibility * novelty` 的进度条和百分比。 |
| 路由到 | 其监视职责收到该故事的常驻智能体。查看者无权读取的常驻智能体不显示。 |
| 提案 | 待决定、已采纳、已拒绝、已过期或无：取发给查看者、依据触发器为 `signal:<storyId>` 的最新提案收件箱事项。 |

最低相关度筛选会把下限发送给 Host。由消息派生的故事，或其信号已无法读取的故事不显示；页面会说明被隐藏的数量。

### 自动化编辑器

请先登录 Space 再打开编辑器。成员身份或权限变化会清除已加载的规则、草稿和运行记录。

编辑器需要 Host 上已加载的 [`automations`](../automations/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md)。把它的设置放在 `automations` 之下。`automations.spaceId` 为 null 时使用目标页的 `spaceId`，因此只配置了 `spaceId` 和 `signals.spaceId` 的部署仍能加载。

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

每次调用都需要通过 `space-peer-auth` 登录、且在该空间内处于活跃状态的人类成员，主体种类为 `local-user` 或 `account`。智能体被拒绝。允许列表上的路由是 `automationsPage/list`、`automationsPage/save`、`automationsPage/deleteRule`、`automationsPage/test` 和 `automationsPage/history`。创建把授权人设为调用者。更新、删除和干运行要求同一调用者仍是该规则的授权人，并且仍能写作用页面。不是授权人的读者可以列出规则并阅读运行记录。运行记录会略去调用者当前不能读取的记录上的运行。授权人不能再写作用页面时，`authorizerActive` 为 false。缺失的页面、另一个空间的页面、未激活的页面，以及调用者不能读的页面，都是同一种未找到结果，因此探测不能确认规则存在。

页面编辑一份扁平草稿。嵌套条件树保持锁定，并按已存储的树保存，直到授权人解锁；解锁会清空这些行。更新忽略提交的作用页面。`test` 对一条示例记录调用 `ctx.automations.test`，从不调用 `ingest`。落在规则范围之外的示例是一次不匹配的干运行。尚未保存的规则不能试运行。空间里的旧触发器只读。刷新会保留已编辑的草稿及其起始修订号，因此保存会报告冲突，而不会覆盖较新的修订。“放弃更改并重新加载”会丢弃草稿及其修订号。已存储的数值型 `eq` 或 `neq` 值（包括指数形式）在保存时仍是数值，除非用户把它改写成非数值文本。新建规则在没有结论就失败后，页面会要求用户先刷新再重试。

侧边栏入口是 `automations`，顺序为 16。

### 目标

在 `objectives` 和 `space-peer-auth` 旁挂载 Host 插件，并在具有槽位、语言、布局、渲染器和侧边栏的 Web 组合中挂载其 `/client` 入口。Host 配置必须提供 `spaceId`：不含空白字符的非空空间标识。该字段没有默认值，因为目标服务没有逐记录的空间标识；部署必须将此 Host 的共享目标集合显式分配给一个空间。

页面在打开和点击刷新时读取数据。数值和金额目标显示当前值与目标值，布尔目标显示完成状态，任务比率显示百分比。目标进度采用 Host 对其自身关键结果的加权平均值；子目标不参与父目标进度。数据源缺失时保留上次值并显示警告；无数据的结果显示明确提示。展开历史可阅读每个保留样本，包括本地日期、数值和测量状态。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`dashboardPage` Remote 命名空间与 objectives、signals 和 workforce 分开。`list`、`get` 和 `create` 是浏览器方法。`save` 和 `rewriteSummary` 是留给后续编辑器和例行 duty 的 Host 方法。`rewriteSummary` 把已认证成员和当前时间写到一张 Agent 摘要卡上。不能读某个页面的调用者得到与页面不存在相同的结果。调用者不能读的任务、嵌入页和摘要来源会被略去，或标成拒绝并且不带标题。目标卡片只为目标 `spaceId` 的成员读取共享目标，其他查看者看到不可用卡片。目标、信号和编制失败变成一张不可用卡片。已中止的读取仍然拒绝整次请求。

卡片放在内容页修订正文里，媒体类型是 `application/vnd.cantilune.dashboard+json`。本包不新增页面类型。已保存数据库视图类型 `dashboard` 不变，仍然不存 config。Host 解析器是 Space 解析器的副本，因此本包在运行时不依赖账本实现。契约测试比较二者。`local-user`、`account` 或 `agent` 主体可以调用。`automation` 不可以。重写摘要的例行任务必须出示已验证的成员 Peer。

侧栏条目是 `dashboards`，顺序 14；雷达的条目是 `signals`，顺序 12；编辑器的条目是 `automations`，顺序 16。原生控件保留键盘访问。卡片网格在 390px 时收成一列。编辑器把字段纵向排列，并让运行记录在阅读栏内换行。macOS 内边距把窗口控件留白加到页面原有的 28px 上边距上。悬停样式只在设备支持悬停时生效。

Host 入口 `apply` 将 `SignalsController` 挂载到 `signalsPage` 命名空间。`listStories` 先核验成员，再读取 `ctx.signals.stories()`，解析每个故事的信号，并从 `ctx.humanInbox` 读取查看者的提案事项。它不改变任何状态，也不新增存储。故事和信号标题来自订阅源、Webhook 和外部智能体；页面只把它们当作文本渲染，从不渲染为链接或标记。

由消息派生的故事被隐藏，因为故事标题复制自其第一条信号，而消息信号只有章程授予其账号或会话权限的常驻智能体才可读取。人设页权限决定查看者能看到哪些被路由到的常驻智能体，因此雷达不会泄露有哪些常驻智能体存在。

提案关联是一项约定：提案事项在 `basis.trigger` 中以 `signal:<storyId>` 指明所属故事。发布此类事项的重新规划提案服务属于另一个工作包。

`goalsPage` Remote 命名空间与 `ctx.objectives` 分离。每次读取都会先核对已核验成员资格和配置的空间，再访问北极星或目标树。响应省略绑定定义、历史记录操作者和北极星作者。这些共享目标对配置空间的所有已核验成员可见；服务没有记录级访问策略。查询失败时显示本地化重试提示，普通重新加载失败时保留先前的树。身份验证或空间访问被拒绝时撤下先前的树。卸载或替换端口会中止先前请求，并忽略其延迟结果。

迷你图按样本时间绘制持久化值，在数据源缺失或无数据样本处断开，并将单个样本显示为点。历史是每个关键结果的数值历史，不是重建的历史目标进度。原生展开控件保留键盘访问，窄布局允许身份和标题文本换行。macOS 顶部内边距在页面的 28px 基础上叠加窗口框架安全间距。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：合并后的配置与四个控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口先挂载生成的 Host Remote，再注册各页面 |
| [`src/goals/controller.ts`](src/goals/controller.ts) | 目标控制器及其空间绑定 |
| [`src/signals/controller.ts`](src/signals/controller.ts) | 信号雷达控制器及其配置 |
| [`src/automations/controller.ts`](src/automations/controller.ts) | 自动化编辑器控制器及其配置 |
| [`src/automations/mount.ts`](src/automations/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/automations/Automations.tsx`](src/automations/Automations.tsx) | 编辑器页面 |
| [`src/signals/types.ts`](src/signals/types.ts) | 传输类型和 `signalsPage` 错误码 |
| [`src/signals/mount.ts`](src/signals/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/signals/port.ts`](src/signals/port.ts) | `signalsPage` Remote 命名空间的类型视图 |
| [`src/signals/Signals.tsx`](src/signals/Signals.tsx) | 页面组件 |
| [`src/signals/model.ts`](src/signals/model.ts) | 失败键、筛选项和数字格式化 |
| [`src/signals/locales.ts`](src/signals/locales.ts) | 中英文文案 |

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Space](../../workspace/space/README.zh.md) 保存内容页和修订正文。
- [空间对等认证](../space-peer-auth/README.zh.md) 拥有精确一元证明允许列表和已核验的成员身份。
- [目标](../objectives/README.zh.md)、[信号](../signals/README.zh.md) 和 [编制](../workforce/README.zh.md) 拥有卡片所汇总的记录；信号还拥有故事、评分与路由。
- [自动化](../automations/README.zh.md) 拥有已存储的规则、干运行和分派。此页面不替换 `ctx.automations`。
- [人类收件箱](../human-inbox/README.zh.md) 保存提案事项。
- [实验包](../README.zh.md) 说明孵化状态。

<a id="model-experience"></a>
## 模型体验

无。这个插件不注册面向模型的输入。

#### KV Cache effect

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 浏览器页面创建空仪表盘并阅读卡片。它不编辑单张卡片。`save` 和 `rewriteSummary` 是 Host 方法。
- 燃尽和负荷使用调用者现在能读的任务。它们不是历史序列。
- 信号卡片复用雷达对配置空间和活跃人类成员的检查，隐藏由消息派生或信号缺失的故事，并略去查看者无权读取人设页的常驻智能体。嵌入向量和建议状态被略去。
- 任务样本停在 `taskSampleLimit`，信号卡停在 `storySampleLimit`。卡片会说明样本已截断。
- 编制行只统计角色页位于调用者空间内且当前可读的常驻成员。
- 卡片 id、标题、作者和来源 id 共用 `maxTitleLength`。标识更长的部署应调高这个上限。

信号雷达：

- **只读**——页面在打开、点击刷新和更改筛选时加载，不会跟随新故事更新。
- **单一空间**——存储没有记录级空间，因此由一个空间拥有此 Host 的所有故事。
- **不含消息故事**——含消息派生信号的故事只计数，从不显示。
- **提案关联**——仅当收件箱事项带有 `signal:<storyId>` 触发器时才显示提案状态。
- **Host 窗口**——窗口按 Host 时钟计算。

目标页：

- 目标没有空间字段或记录级权限。为 Host 的整个共享集合配置一个空间，不要将私密目标混入其中。
- 目标 API 提供负责人身份标识，但没有负责人姓名或头像图像。页面使用身份首字母和标签，不读取无关的常驻成员或圈子记录。
- 页面只读，仅在打开或显式重新加载时刷新。目标服务不持久化解析器失败，因此这里只能展示已记录的测量状态。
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

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

Host 和浏览器入口使用分开的编译配置。控制器通过注入的注册表读取 Space，并按错误名称识别账本错误。它不导入账本实现。不要往领域模式里加 `dashboard` 页面类型；旧读者会拒绝整条记录。扁平的已保存视图类型 `dashboard` 仍然是没有 config 的视图。本包与同一能力的其他页面共享目录，各自位于独立的 `src/<页面>` 文件夹。目标控制器适配现有目标数据，不持有持久化状态或刷新定时器。`editorSpaceId` 在设置了 `automations.spaceId` 时使用它，否则使用目标页的 `spaceId`。共享的注册文件保持可加，以便本包里的另一个页面能与编辑器合并。

</details>
