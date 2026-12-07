---
description: "文档、文件、编辑器标签页、提示和文档评论，作为工作区领域的实体类型，由空间账本和空间挂载的目录支撑。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workspace-knowledge

[English](README.md) | 中文

## 概述

本包在工作区领域注册知识类实体 `doc`、`file`、`tab`、`notice` 和 `comment`，并提供设计实验室的文档、文件、标签页、提示和评论动作。成员和智能体通过 `workspace.act` 执行相同的动作，每个动作都会写入带撤销信息的活动行。文档和评论是空间账本中页面和评论的视图。文件是空间挂载目录中的条目，其 id 在重命名和移动后保持不变，并带有可恢复的回收站。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在 `workspace-domain` 之后挂载本包，需要 `ctx.storageDomain` 和 `ctx.spaceRegistry`。组织 profile 会挂载它。文件需要 `ctx.workspaceRegistry`，以及在本 Host 上挂载了目录的空间。

```yaml
- name: '@moonweaveai/cantilune-experimental-workspace-knowledge'
  config:
    maxInlineBytes: 1500000
    fileScanLimit: 5000
    trashDirectory: .dsh-trash
```

`maxInlineBytes` 是 `get` 提供、`writeFile` 和 `createFile` 接受的最大文本文件。`fileScanLimit` 是一次 `syncFiles` 最多纳入的条目数。`trashDirectory` 是挂载目录内存放已删除文件的隐藏目录；它必须是以点开头的单个名称。

### 类型

| 类型 | 实体字段 | 来源 |
|---|---|---|
| `doc` | `title`、`kind`（`page`、`db`、`folder`）、`parent`、`order`、`fav`、`icon`、`agent`、`mentions`、`shares`、`trashed*`、`updated`、`by`；`get` 中含 `body` | 属于正文、文件夹或数据库的空间页面 |
| `file` | `name`、`kind`、`parent`、`size`、`mod`、`by`、`trashed*`；`get` 中含文本文件的 `body` | `file` 表和挂载目录 |
| `tab` | `fileId`、`owner`、`title`（文件的当前名称） | `tab` 表；每个成员只列出自己的 |
| `notice` | `kind`、`text`、`target`、`at` | `notice` 表；每个成员只列出自己的 |
| `comment` | `on`（`doc`、`task` 或 `goal`）、`by`、`text`、`at`、`edited`、`resolved`、`anchor`、`detached`、`parent` | 可读页面上的空间评论；目标评论存于 `goal_comment` 表 |
| `attachment` | `on`（`doc`、`task` 或 `goal`）、`name`、`size`、`by`、`at` | `attachment` 表 |

`list` 不含 `body`；`get` 和变更流的补丁含 `body`。标题是普通字符串。

### 动作

| 动作 | 权限 | 说明 |
|---|---|---|
| `createDoc`、`renameDoc`、`moveDoc`、`setDocIcon`、`writeDoc`、`unshareDoc` | routine | `writeDoc` 带上它读到的头部修订，并拒绝过期的修订 |
| `deleteDoc`、`restoreDoc` | routine | 子树一起进入回收站，也一起恢复 |
| `shareDoc`、`purgeDoc` | sensitive | 不是 Full 的智能体需要询问空间所有者和管理员 |
| `createFile`、`renameFile`、`moveFile`、`writeFile`、`restoreFile`、`uncreateFile` | routine | `uncreateFile` 是 `createFile` 的撤销 |
| `deleteFile` | routine | 打开的标签页是绑定；`force` 会关闭它们并通知其所有者 |
| `purgeFile` | sensitive | 永久删除回收站中子树的字节；没有撤销 |
| `syncFiles`、`openTab`、`closeTab`、`dismissNotice` | routine，静默 | 不写活动行，没有撤销；只读成员也可以执行 |
| `createComment`、`editComment`、`resolveComment`、`deleteComment`、`addAttachment`、`deleteAttachment` | routine | 删除的评论无法恢复，因此 `deleteComment` 没有撤销 |
| `reanchorComments` | routine，silent | 把文档评论的锚点移到引文现在所在的位置，或标记为 `detached`；没有变化时以 `comment.no-change` 失败 |

<a id="understand-the-implementation"></a>
## 理解实现

文档和评论的数据归账本所有，因此动作调用 `createPage`、`updatePage`、`movePage`、`trashPage`、`untrashPage`、`share`、`revoke`、`appendRevision` 和评论相关调用。文档的修订号是页面 `updatedAt` 的毫秒值，所以账本的每次变更（包括本包之外的变更）都会推动它。`deleteDoc` 把页面及其下所有活动文档放入回收站，并在 `doc_trash` 表中记录子树根和删除者；`restoreDoc` 恢复名指该根的页面。在别处进入回收站的页面单独恢复。

文件保存在 `workspace_knowledge` 存储域（版本 1）中。`file` 行含稳定 id、父 id 和名称；路径由父链推导，因此重命名文件夹只改一行。`syncFiles` 遍历挂载目录，为新条目分配新 id，更新大小和修改时间，并删除条目已消失的行及其标签页。它跳过 `.git`、`node_modules`、回收站目录、符号链接，以及含实验室拒绝字符的名称。文件动作在每个 Host 上逐个执行。重命名或移动会拒绝磁盘上已存在但未被跟踪的目标，每次写入都会拒绝已变成符号链接的路径。

`deleteFile` 把子树移入 `<trashDirectory>/<slot>/<name>` 并标记其行。更早进入回收站的后代保留自己的 slot。`restoreFile` 把根移回原处，并在父级已进入回收站、名称被占用或字节已丢失时拒绝。标签页和提示是删除的副作用，所以动作把它们作为 `effects` 返回：它们会被发布，但撤销不检查它们，之后关闭提示也不会让撤销过期。

撤销使用工作区领域的逆动作。`createDoc` 的逆动作是 `deleteDoc`，`createFile` 的是 `uncreateFile`，扩大了授权的共享的逆动作是先前的共享。涉及的实体已变化时，撤销以 `undo.changed-since` 拒绝。

<a id="further-exploration"></a>
## 进一步探索

- [工作区领域](../workspace-domain/README.zh.md) — 这些类型注册所用的动作、权限、活动、撤销和变更流。
- [Space](../../workspace/space/README.zh.md) — 拥有页面、修订、授权和评论的账本。
- [工作区](../../workspace/workspace/README.zh.md) — 解析空间挂载目录的注册表。

<a id="model-experience"></a>
## 模型体验

间接通过空间账本和挂载目录，它们记录自己对模型可见的变更；本包不增加任何模型输入。

#### KV 缓存影响

独立；本包不向模型请求贡献内容，因此不会改变前缀复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **目标。** 目标评论和附件按 id 指向目标；本包不检查目标是否存在。
- **文档对文件的引用。** 文档以文本 `dsh-file:<文件 id>` 引用文件；编辑器必须写入该文本，文件提及才会生效。
- **共享权限。** `shareDoc` 对所有智能体都是 sensitive，包括不扩大访问范围的智能体。
- **清除动作名称。** 文档和文件通过 `purgeDoc` 和 `purgeFile` 清除；其他领域注册各自的清除动作。
- **磁盘变更。** Host 之外所做的变更在下一次 `syncFiles` 后出现；没有监视器。
- **每个空间一个目录。** 文件使用空间原有的挂载目录，而不是每个链接的挂载。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
