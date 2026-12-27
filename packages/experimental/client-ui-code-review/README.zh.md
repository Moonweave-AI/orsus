---
description: "Web 代码评审页面：已连接代码服务器的拉取请求与本地分支，含概要、行评论、评审结论与合并。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-code-review

[English](README.md) | 中文

## 概述

成员在一个页面上阅读、评论、批准并合并已连接代码服务器的拉取请求和已挂载工作区的分支，也可以把评审或修复交给智能体。页面只显示各来源能做的操作，并说明某个操作为何不可用。

来源筛选器区分同一服务器上的不同账户。粘贴的链接使用选中的账户。即使已有服务器连接，也能通过连接按钮打开“插件”中的应用页。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 何时选择

在 Web 配置中与 `@moonweaveai/orsus-experimental-code-review` 一起使用。此包没有设置项。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-code-review'
```

### 页面

`#/review` 按三组列出开放中的评审：等你评审、你发起的、你的团队。`#/review/<provider>/<repository>/<number>` 打开其中一个。把评审的地址粘贴到搜索框即可打开。侧边栏“更多”中的条目显示有多少评审等你处理。

“来源异常”按钮的名称包含受影响的来源数量。展开后，可以单独重试某个来源、重试全部异常来源或管理连接。关闭提示后，仍可通过工具栏按钮重新打开，直到异常来源恢复或移除。

摘要按时间列出提交和评审。选择评论可展开对应文件和差异行。“审查”会生成私有草稿。可编辑正文并预览发布身份、目标和提交版本。需要 GitHub 行评时，在预览中勾选匹配的新增行。修改正文后须重新勾选。确认发布以已连接账号发送评论。“批准”和“合并”分别确认。发布结果不明时，请先到原拉取请求核对记录，再解锁草稿。Orsus 不会自动重发。

在“改动”视图中，`J` 和 `K` 切换文件，`N` 和 `P` 切换改动处，`C` 评论下一处改动。按住 Shift 点击可把评论扩展到多行。宽度小于 1024 px 时，列表与打开的评审分为两步；小于 1100 px 时改动会占用列表的空间，有按钮可把列表调回。

<a id="understand-the-implementation"></a>
## 理解实现

**状态。** `CodeReviewController` 保存页面状态并调用 `codeReview` Remote。新的读取会取消被它取代的读取；成员变化会取消所有调用并丢弃已读内容。重新读取期间保留屏幕上的内容，直到新结果到达。

**头提交。** 评审结论、行评论和合并都会发送屏幕上改动对应的头提交。分支已移动时 Host 会拒绝，页面提供重新读取。

**大型改动。** 每个文件是一组带估计或实测高度的行，文档中只有可见部分附近的行。行由 `@moonweaveai/orsus-client-ui-primitives` 的对比行绘制。生成的文件、改动超过 500 行的文件和已标记查看的文件默认收起。

**外部内容。** 说明和评论支持 Markdown 及常见的 GitHub HTML 格式。按 Tab 选中 Release notes 等分节，再按回车或空格展开。页面在隔离环境中解析标记，重新生成标题、列表、引用、代码和 HTTP(S) 链接，丢弃 HTML 图片与脚本。Markdown 图片仅在读者点击后加载。“已查看”标记保存在浏览器存储中，文件改动变化后失效。

<a id="model-experience"></a>
## 模型体验

无，因为此浏览器页面不注册任何面向模型的输入。“交给智能体”通过 Host 包启动会话，模型看到的内容由该包决定。

#### KV Cache 影响

无关；此包不向模型请求添加任何内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **无法置顶** — 列表不能把某个评审固定在顶部。
- **无提及功能** — 评论框发送纯 Markdown；请从“审查”菜单启动智能体。
- **时间** — 相对时间按最近一次读取计算，不随当前时刻变化。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
