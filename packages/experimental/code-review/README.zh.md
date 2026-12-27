---
description: "对已连接的 Forgejo、Gitea、GitLab、GitHub 服务器以及本地分支做代码评审：统一列表、差异与行评论、评审结论、需批准的智能体改动，以及合并。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-code-review

[English](README.md) | 中文

## 概述

成员可以在同一列表中评审已连接代码服务器上的拉取请求和空间内仓库的分支，阅读改动、逐行评论、给出结论并合并。智能体可以通过五个工具完成同样的工作，它做的每个改动都要等待有人批准确切内容。本地分支不需要任何代码服务器。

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

当改动在 Orsus 内由人或智能体评审时选择此包。没有 `ctx.integrations` 时只提供本地分支。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-code-review'
```

它需要 `storageDomain`、`subprocess`、`spaceRegistry`、`workspaceRegistry` 和 `tools`。`integrations` 提供代码服务器，`verifiedSpaceMember` 提供远程命名空间 `codeReview`，`sessionController` 与 `agents` 提供针对评审启动会话。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `cacheSeconds`、`pageSize`、`listLimit` | `30`、`30`、`50` | 来源列表的复用时间、每页行数、每个来源读取的行数。 |
| `maxDiffLines`、`maxFiles` | `4000`、`100` | 单个文件差异的最大行数与单个评审的最多文件数。 |
| `teamRepositories` | `10` | GitHub 和 GitLab 上为团队分组读取的仓库数。 |
| `baseBranches`、`maxBranches` | `main, master`、`50` | 基准分支候选与单个仓库最多的本地分支数。 |
| `gitCommand`、`gitTimeoutMs`、`gitOutputBytes` | `git`、`30000`、`8388608` | Git 可执行文件与单条命令的上限。 |
| `maxBodyChars`、`readChars`、`approvalChars` | `65536`、`60000`、`20000` | 评论、工具读取结果和批准文字的最大长度。 |

### 来源

GitHub 分别搜索请求你评审和你发起的合并请求。已关闭和已合并列表还会搜索你参与的请求。团队的开放列表只读访问[仓库元数据](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user)和[合并请求](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests)。限定仓库的智能体直接读取选定仓库。若 GitHub 拒绝列出某个仓库的合并请求，会用同一连接在[该仓库内搜索](https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests)可见记录。细粒度令牌无需额外搜索权限。仅当搜索明确完整、未截断且覆盖已知记录时，才清除此仓库的提示。`ReviewNotice.details` 分别说明各项查询失败的原因。部分失败的页面不会缓存，重试成功后提示消失。

“审查”会在工作会话中读取选定的合并请求。只有发起者能通过 `reviewDraft` 查看该会话的 `ReviewDraftResult`。结果包含会话标识、提交版本和状态。只有首轮成功读取该请求并正常结束，才返回最终文本。活动会话释放或主机重启后无法再提取草稿。GitHub 支持把用户确认的正文和选中行评一次提交到核对过的版本。评审需要合并请求写权限，合并需要内容写权限，仓库规则仍然适用。

| 来源 | 做不到的事 |
|---|---|
| 本地分支 | 对行范围评论、变基。合并需要 Git 2.38 或更新版本。 |
| Forgejo、Gitea | 回复或解决讨论串、对行范围评论。 |
| GitLab | 请求修改、对行范围评论。 |
| GitHub | 在 GitHub Enterprise 上解决讨论串。 |

关闭的能力会附带中英文原因。服务器账户还会按其在仓库中的权限失去部分能力。

### 工具

| 工具 | 批准 | 用途 |
|---|---|---|
| `review_list` | 无 | 按“需要你评审”“你的”“团队的”列出评审。 |
| `review_read` | 无 | 读取单个评审及行号。 |
| `review_comment` | `external-send`，展示确切文字 | 评论、行评论或回复。 |
| `review_submit` | `external-send`，展示确切结论 | 批准、请求修改或评论。 |
| `review_merge` | `publish`，展示方式、分支与提交 | 合并。 |

<a id="understand-the-implementation"></a>
## 理解实现

**提供方。** `ctx.codeReview.registerProvider` 添加提供方，其来源按每个操作者解析。某个来源失败时列表中增加一条提示，其他行保留。无法连接服务器时，提示会写出服务器、原因（DNS、超时、证书或网络错误码）和正在使用的代理；请求遵循系统代理。

搜索或仓库读取失败时，列表保留该账户的其他结果并显示提示。下次读取会重试该账户。登录失效的账户不返回任何行。

**可见范围。** 成员看到空间中已挂载、且空间允许其授权的项目的本地分支。工具调用只能访问包含当前会话目录的已挂载项目。服务器来源是该操作者可用的连接。

**本地合并。** Git 在没有工作区的情况下计算合并结果，因此冲突不会改变任何内容，并会报告冲突文件。当基准分支处于检出状态时，该检出目录必须没有未提交改动，并会被快进；否则只移动分支引用。钩子和配置的合并驱动不会运行。

**分支变动。** 评审结论和合并携带阅读者看到的头部提交，分支已变动时会被拒绝。

**批准。** `tools/pre-execute` 关卡记录所展示内容的摘要。工具主体重新构造内容，内容不同或没有批准记录时拒绝。成员对某个连接禁止的操作会被拒绝。成员通过远程命名空间的调用即是其本人的同意。

**记录。** `code_review` 存储域保存本地分支的讨论串、结论、评审人、标签和关联会话。

<a id="model-experience"></a>
## 模型体验

### 读取工具

#### 模型看到什么

`review_list` 以 JSON 返回标题、作者和分支。`review_read` 返回说明、检查、动态、讨论串以及带新旧行号的差异，超过 `readChars` 时截断。存在污点服务时结果标记为不可信。

#### Token 影响

挂载期间有五个固定的工具描述。一次读取最多增加 `readChars` 个字符，在压缩前保留在历史中。

#### KV Cache 影响

工具描述不变时请求前缀保持不变。结果追加在已有历史之后。

### 需批准的工具

#### 模型看到什么

批准后结果为一行确认。拒绝、批准后内容变化或服务器拒绝都作为工具错误返回给模型。

#### Token 影响

每次调用追加参数和一条简短的结果或错误。

#### KV Cache 影响

工具描述不变时请求前缀保持不变。结果追加在已有历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **未对真实服务器试用** — 服务器提供方针对本地 HTTP 替身测试；部分响应字段来自对产品的了解，而非经核对的参考文档。
- **列表有上限** — 单个来源最多返回 `listLimit` 行，过长的讨论会被截断。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
