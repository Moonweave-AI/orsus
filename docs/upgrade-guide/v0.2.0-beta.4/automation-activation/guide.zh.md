---
kind: upgrade-guide
description: "代理创建的规则现在需要成员批准或开启。"
---

# 批准代理创建的自动化

[English](guide.md) | 中文

## 变更

过去，`automation_create` 保存的规则如果只在 Orsus 内部操作，会立即开始运行。现在 `automation_create` 向成员显示一张批准卡片，只有成员允许后这样的规则才开启。无法询问任何人（批准策略为 `never`），或规则要操作已连接的应用或其他外部服务时，规则以关闭状态保存。代理通过工作区动作创建的规则和定时任务默认关闭。代理不能开启或关闭规则，只能编辑或删除已关闭的规则。现有规则保持原状态。

## 迁移

1. 调用 `automation_create` 的集成应将 `running: false` 视为等待成员处理的已保存规则。删除对 `automation_update` 的 `enable` 和 `disable` 调用。代表代理操作的宿主传入 `byAgent: true`，不再传入 `enabled: true` 和 `approveExternal`。
2. 在“自动化”中检查触发条件、判断条件和动作，然后开启规则。要让代理修改已开启的规则时，先将其关闭。
3. 用一条只通知自己且带外部动作的测试规则验证：开启前保持关闭，开启后下一次触发产生运行记录。
