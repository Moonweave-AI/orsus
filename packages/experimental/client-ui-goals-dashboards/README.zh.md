---
description: "阅读仪表盘页面，以及随页面保存的指标、图表、编制、信号和 Agent 摘要卡片。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

[English](README.md) | 中文

## 概述

仪表盘阅读保存在普通空间内容页上的卡片。每次读取都检查调用者当前的访问权。指标、图表、任务、燃尽、负荷、编制、信号、Agent 摘要或嵌入页面卡片会略去调用者不能看的内容。页面可以创建一份空仪表盘。卡片编辑和例行重写留在 Host。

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

把 Host 插件与 Space、space-peer-auth、objectives、signals、workforce 和 residents 一起挂载。在带有 slots、locale、layout、renderer 和 sidebar 的 Web 组合中挂载它的 `/client` 入口。配置里没有空间标识：每个页面都属于调用者的空间。`maxCards` 默认为 24，`maxTitleLength` 为 80，`maxSummaryLength` 为 4000，`maxSources` 为 16，`taskSampleLimit` 为 200，`storySampleLimit` 为 20。部署需要更大的文档或样本时，在 cordis.yml 里调高对应上限。

页面列出调用者能读的仪表盘，打开第一份，并在刷新或切换选择时重新加载。创建会写入一份空卡片文档。一般的重新加载失败会保留上一份页面。认证或授权失败会撤下它。卸载或更换端口会中止上一次请求。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`dashboardPage` Remote 命名空间与 objectives、signals 和 workforce 分开。`list`、`get` 和 `create` 是浏览器方法。`save` 和 `rewriteSummary` 是留给后续编辑器和例行 duty 的 Host 方法。`rewriteSummary` 把已认证成员和当前时间写到一张 Agent 摘要卡上。不能读某个页面的调用者得到与页面不存在相同的结果。调用者不能读的任务、嵌入页和摘要来源会被略去，或标成拒绝并且不带标题。目标、信号和编制失败变成一张不可用卡片。已中止的读取仍然拒绝整次请求。

卡片放在内容页修订正文里，媒体类型是 `application/vnd.cantilune.dashboard+json`。本包不新增页面类型。已保存数据库视图类型 `dashboard` 不变，仍然不存 config。Host 解析器是 Space 解析器的副本，因此本包在运行时不依赖账本实现。契约测试比较二者。`local-user`、`account` 或 `agent` 主体可以调用。`automation` 不可以。重写摘要的例行任务必须出示已验证的成员 Peer。

侧栏条目是 `dashboards`，顺序 14。目标和信号由同包的兄弟工作放在各自文件里；本分支只注册仪表盘。原生控件保留键盘访问。卡片网格在 390px 时收成一列。macOS 内边距把窗口控件留白加到页面原有的 28px 上边距上。悬停样式只在设备支持悬停时生效。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Space](../../workspace/space/README.zh.md) 保存内容页和修订正文。
- [空间对等认证](../space-peer-auth/README.zh.md) 拥有精确一元证明允许列表。
- [目标](../objectives/README.zh.md)、[信号](../signals/README.zh.md) 和 [编制](../workforce/README.zh.md) 拥有卡片所汇总的记录。
- [实验包](../README.zh.md) 说明孵化状态。

<a id="model-experience"></a>
## 模型体验

无。这个浏览器插件不注册面向模型的输入。

#### KV Cache effect

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 浏览器页面创建空仪表盘并阅读卡片。它不编辑单张卡片。`save` 和 `rewriteSummary` 是 Host 方法。
- 燃尽和负荷使用调用者现在能读的任务。它们不是历史序列。
- 信号故事没有逐条访问检查。阅读仪表盘页面就是这次检查。嵌入向量和建议状态被略去。
- 任务样本停在 `taskSampleLimit`，信号卡停在 `storySampleLimit`。卡片会说明样本已截断。
- 编制行只统计角色页位于调用者空间内且当前可读的常驻成员。
- 卡片 id、标题、作者和来源 id 共用 `maxTitleLength`。标识更长的部署应调高这个上限。
- 目标和信号从兄弟分支并入本插件。本分支的入口只挂载仪表盘。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

Host 和浏览器入口使用分开的编译配置。控制器通过注入的注册表读取 Space，并按错误名称识别账本错误。它不导入账本实现。不要往领域模式里加 `dashboard` 页面类型；旧读者会拒绝整条记录。扁平的已保存视图类型 `dashboard` 仍然是没有 config 的视图。

</details>
