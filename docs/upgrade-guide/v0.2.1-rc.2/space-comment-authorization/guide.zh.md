---
kind: upgrade-guide
description: "工作空间评论修改要求实际操作人员，编辑还要求预期正文。"
---

# 工作空间评论授权

[English](guide.md) | 中文

## 变更

工作空间 Remote 调用方必须向 `editComment` 和 `markNotices` 传入 `actorId`。编辑还必须传入 `expectedBody`；并发编辑现在会失败，而不会覆盖其他人员的正文。创建评论要求作者具有当前评论权限和固定源修订读取权限。新评论仅在包含已授权附件时允许空正文；历史空记录仍可读取。

## 迁移

1. 评论编辑、线程解决、删除和通知更新必须传入实际人员身份。将开始编辑时捕获的正文作为 `expectedBody`；冲突后保留草稿并重新读取。
2. 使用 `uploadCommentAttachment` 上传讨论文件，再向 `addComment.attachments` 仅传入 `{ pageId, revisionId }` 引用。显示附件时向 `readCommentAttachment` 传入当前查看者和固定修订。
3. 传入从目录明确选择的 `mentionedPrincipalIds`。空列表关闭旧正文提及匹配；编辑文本不会启动 AI 回复。文本选区使用 `selection: { quote, ranges }`，每个范围包含块标识及固定修订中的半开字符偏移。
4. 验证只有评论权限的成员可以附加文件但不能创建任意子页面，未授权附件读取会失败，过期编辑保留当前正文，已解决线程在重新打开前拒绝回复。参见[控制器参考](../../../../packages/api/space-controller/README.zh.md)。
