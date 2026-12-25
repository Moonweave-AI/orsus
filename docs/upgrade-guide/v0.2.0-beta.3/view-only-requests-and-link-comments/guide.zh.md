---
kind: upgrade-guide
description: "查看者可以申请编辑会话或文件，公开链接可以接收没有账号的访客评论。"
---

# 会话与文件的编辑申请，以及公开链接评论

[English](guide.md) | 中文

## 变更

- 访客可以申请编辑会话或文件。所有者和管理员在收件箱或 Space 成员页决定。页面的申请现在也进入收件箱。
- 公开链接新增**允许评论**开关，现有链接和新链接都默认关闭。开启后，公开页面接受 `POST`，其内容安全策略允许向同源提交表单。
- `@moonweaveai/orsus-experimental-space-peer-auth` 新增设置 `publicComments`，用于访客评论的各项上限。
- Space 存储新增 `public_comments` 表，访问申请新增 `kind`。此前写入的数据照常读取；旧版本不读取新记录。
- 收件箱活动动词新增 `accessRequested`、`accessApproved` 和 `accessDeclined`。
- `@moonweaveai/orsus-space`：`PublicDocumentLinks.publish` 接受 `comments` 参数；`accessRequests` 记录与决定涵盖会话和文件。

## 迁移

1. 若保持链接只读，无需任何操作。
2. 若公开页面前有反向代理，开启评论前须让其转发 `POST` 和原始 `Host` 头。
