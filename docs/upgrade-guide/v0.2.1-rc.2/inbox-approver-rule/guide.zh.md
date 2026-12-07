---
kind: upgrade-guide
description: "收件箱中的工具审批只能由组织所有者与管理员、空间所有者、章程中的人类以及备用审批人决定。"
---

# 只有审批人能决定收件箱审批

[English](guide.md) | 中文

## 变更

- `ctx.humanInbox.decide` 以前接受 `approval` 条目的任何人类收件人。挂载空间注册表后，它现在只接受审批人：组织空间（`organizationPagesSpace`）的活跃所有者或管理员、持有作者人设页的空间的所有者、作者章程升级中点名的人类，或 `fallbackApprovers` 中的主体。其他人收到 `InboxDecisionForbidden`。
- 组织所有者和管理员现在会收到每个 `approval` 条目。
- 已决定的审批不能撤销。`decide` 接受可选的 `scope`（`once`、`session`、`hour`、`always`），并记录在条目上。
- 普通会话在自己界面中应答的审批，现在也会作为带 `mirrored: true` 的 `approval` 条目出现。`decide` 拒绝它们，由会话的卡片决定。

## 迁移

1. 列出现在决定审批的人类。让每个人成为组织所有者或管理员，或把该主体加入 `cordis.yml` 中 `@moonweaveai/cantilune-experimental-human-inbox` 的 `fallbackApprovers`。
2. 把决定镜像条目的调用改为使用会话审批卡片或 `approval.request` 应答者。
3. 以普通成员身份决定一个审批来确认：调用必须以 `InboxDecisionForbidden` 失败，以管理员身份则必须成功。
