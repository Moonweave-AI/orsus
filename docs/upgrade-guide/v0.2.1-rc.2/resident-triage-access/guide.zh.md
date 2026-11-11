---
kind: upgrade-guide
description: "常驻 Agent 的分流 Session 只能由 Duty 打开运行，并且无法分叉。"
---

# 访问常驻 Agent 的分流 Session

[English](guide.md) | 中文

## 变更

每日分流线程此前通过常驻 Agent 的普通预设打开。现在 Duty 使用受限 Agent 打开原有 Session。普通 Agent 的创建、恢复、提示和分叉请求会拒绝已有及新增的分流 Session。未加载 Resident 所有权服务的配置也会拒绝修改受管 Session，包括主线程和工作线程。仍可只读查看历史。

## 迁移

1. 要运行每日分流，请在组织配置中通过 `ctx.duties.deliver` 提交事件，以替换对 `triage:YYYY-MM-DD` 主题调用 `ctx.residents.openThread` 的代码。
2. 在加载对应 Resident 服务的配置中打开主线程或工作线程。将原本发送给分流线程的人类提示移至其中一个线程。
3. 通过只读 Session 查询查看每日分流历史。确认 Session ID 与原来一致，并确认普通分叉或恢复请求会被拒绝。
