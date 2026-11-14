---
description: "查看本周信号故事、相关度构成、故事路由到的常驻智能体，以及引用它们的提案状态。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

[English](README.md) | 中文

## 概述

本包新增信号雷达页：一个带侧边栏入口的 Web 主面板，以及 `signalsPage` 下的 Host 控制器。页面以表格列出当前窗口内的信号故事：故事、相关度及其构成、每个故事被路由到的常驻智能体，以及发给查看者的提案状态。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已加载 [`signals`](../signals/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、[`resident`](../resident/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 部分；缺少任一服务会在加载时失败。将本包作为 Web Client 插件启用，即可在侧边栏加入信号雷达入口。浏览器部分等待 `remote.signalsPage`，因此控制器挂载之前页面保持空闲。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    signals:
      spaceId: space-1
      windowDays: 7
      storyLimit: 100
```

每次调用都需要通过 `space-peer-auth` 登录、且在配置空间内处于活跃状态的人类成员。`space-peer-auth` 在其精确一元允许列表中列出 `signalsPage/listStories`。其他调用者会看到请其登录，或此空间无法查看信号的提示。

### 配置

仅 `spaceId` 必填，位于 `signals` 之下。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `spaceId` | 必填 | 其活跃人类成员可读取此 Host 故事的空间。信号存储没有逐记录的空间标识，因此部署将整个存储绑定到一个空间。 |
| `windowDays` | 7 | 按故事最近活动时间从当前向前计算的天数。 |
| `storyLimit` | 100 | 一次调用最多返回的故事数。 |
| `signalPreviewLimit` | 3 | 每个故事下最多列出的信号数。 |
| `inboxScanLimit` | 500 | 为查找引用故事的提案而扫描的收件箱事项上限。 |

### 页面内容

| 列 | 内容 |
|---|---|
| 故事 | 标题、信号数量、最近活动；`untrusted` 故事显示未验证来源提示；展开后可见三项相关度构成、匹配的目标标识、来源和最近的信号。 |
| 相关度 | 上次评分时存储的 `cosine * credibility * novelty` 的进度条和百分比。 |
| 路由到 | 其监视职责收到该故事的常驻智能体。查看者无权读取的常驻智能体不显示。 |
| 提案 | 待决定、已采纳、已拒绝、已过期或无：取发给查看者、依据触发器为 `signal:<storyId>` 的最新提案收件箱事项。 |

最低相关度筛选会把下限发送给 Host。由消息派生的故事，或其信号已无法读取的故事不显示；页面会说明被隐藏的数量。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部结构——点击展开</summary>

Host 入口 `apply` 将 `SignalsController` 挂载到 `signalsPage` 命名空间。`listStories` 先核验成员，再读取 `ctx.signals.stories()`，解析每个故事的信号，并从 `ctx.humanInbox` 读取查看者的提案事项。它不改变任何状态，也不新增存储。故事和信号标题来自订阅源、Webhook 和外部智能体；页面只把它们当作文本渲染，从不渲染为链接或标记。

由消息派生的故事被隐藏，因为故事标题复制自其第一条信号，而消息信号只有章程授予其账号或会话权限的常驻智能体才可读取。人设页权限决定查看者能看到哪些被路由到的常驻智能体，因此雷达不会泄露有哪些常驻智能体存在。

提案关联是一项约定：提案事项在 `basis.trigger` 中以 `signal:<storyId>` 指明所属故事。发布此类事项的重新规划提案服务属于另一个工作包。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：配置与控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：页面注册 |
| [`src/signals/controller.ts`](src/signals/controller.ts) | 信号雷达控制器及其配置 |
| [`src/signals/types.ts`](src/signals/types.ts) | 传输类型和 `signalsPage` 错误码 |
| [`src/signals/mount.ts`](src/signals/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/signals/port.ts`](src/signals/port.ts) | `signalsPage` Remote 命名空间的类型视图 |
| [`src/signals/Signals.tsx`](src/signals/Signals.tsx) | 页面组件 |
| [`src/signals/model.ts`](src/signals/model.ts) | 失败键、筛选项和数字格式化 |
| [`src/signals/locales.ts`](src/signals/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [信号](../signals/README.zh.md)——故事、评分与路由。
- [人类收件箱](../human-inbox/README.zh.md)——提案事项。
- [空间 Peer 认证](../space-peer-auth/README.zh.md)——已核验成员身份与一元允许列表。
- [实验包](../README.zh.md)——孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读**——页面在打开、点击刷新和更改筛选时加载，不会跟随新故事更新。
- **单一空间**——存储没有记录级空间，因此由一个空间拥有此 Host 的所有故事。
- **不含消息故事**——含消息派生信号的故事只计数，从不显示。
- **提案关联**——仅当收件箱事项带有 `signal:<storyId>` 触发器时才显示提案状态。
- **Host 窗口**——窗口按 Host 时钟计算。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

Host 和浏览器面使用独立的编译配置。本包与同一能力的其他页面共享目录，各自位于独立的 `src/<页面>` 文件夹。

</details>
