---
kind: upgrade-guide
description: "工作空间快照不包含未引用的历史文档正文；调用方按需读取修订元数据与详情。"
---

# 按需读取工作空间修订历史

[English](guide.md) | 中文

## 变更

`space.snapshot().revisions` 包含可读页面当前修订，以及可见评论、附件、运行、授权、引用和会话引用所需的固定修订。固定比较还保留可读的直接前序版本。其他历史正文仍保存在存储中，但不进入工作空间刷新。调用方不能将该数组视为页面完整修订历史。

## 迁移

1. 通过 `space.pageRevisions({ pageId, actorId, beforeSequence })` 加载历史。省略游标读取最新元数据页，使用 `nextBeforeSequence` 继续。元数据不含 `text` 和 `blocks`，并发新编辑不会改变序列游标的含义。
2. 展开历史版本时调用 `space.pageRevision({ pageId, revisionId, actorId })`。请求保留操作人员和精确修订身份。元数据与正文访问均受当前授权约束，包括固定版本授权。
3. 使用分页修订元数据构建固定版本选择器。比较引用版本时读取其 `predecessorId`，不能从稀疏快照数组的位置推断相邻版本。验证普通编辑只刷新可读当前修订与必需固定版本，历史面板仍能加载和恢复旧版本。参见[空间账本参考](../../../../packages/workspace/space/README.zh.md)。
