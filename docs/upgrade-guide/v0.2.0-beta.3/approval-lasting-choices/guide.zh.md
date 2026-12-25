---
kind: upgrade-guide
description: "不再提供 Host 会拒绝的持久审批选项，许可也可以不指明授予人。"
---

# 审批选项与未指明授予人的许可

[English](guide.md) | 中文

## 变更

- 由人撰写的草稿只接受 `once`；`allowRequest` 以 `inbox.scope-not-offered` 拒绝 `session`、`hour` 和 `always`。未指明 Session 的草稿拒绝 `session`。
- 无法指明任何成员时，已存许可没有 `grantedBy`，`allowance` 实体没有 `by`。界面此时显示批准人未知。
- `ctx.autonomyAllowances.grant` 接受不带 Session 的 `once`；它覆盖该智能体任一 Session 中的一次调用。

## 迁移

1. 调用 `allowRequest` 的代码读取收件箱实体上的 `onceOnly` 和 `sessionless`，只提供它们允许的选项。
2. 读取 `grantedBy` 或 `by` 的代码应处理其缺失。
3. 验证方法：打开一条由人撰写的草稿，确认卡片除允许一次外没有其他选项。
