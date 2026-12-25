---
kind: upgrade-guide
description: "高风险命令只能批准一次；已保存的长期批准不再覆盖它们。"
---

# 高风险命令只能批准一次

[English](guide.md) | 中文

## 变更

- 高风险命令（例如 `git push`）不再提供“本次 Session”或“始终”，Host 也拒绝此类答复。
- 已保存的 `session`、`hour` 和 `always` 许可仍然保留，但不再覆盖高风险调用。

## 迁移

1. 回答审批的代码应对高风险请求发送 `once`，否则 `resolvePending` 返回 false。
2. 验证方法：运行同一高风险命令两次，确认两次都会询问。
