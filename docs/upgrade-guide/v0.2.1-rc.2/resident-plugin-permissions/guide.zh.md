---
kind: upgrade-guide
description: "常驻 agent 的工具调用现在由基于提供方效果租约的按插件 read、ask、write 权限管辖，该租约取代 autonomy 的只读工具注册。"
---

# 常驻 agent 插件权限开始强制执行

[English](guide.md) | 中文

## 变更

- 移除 `ctx.autonomy.registerReadTool` 和 `readToolLease`。提供方调用 `ctx.tools.attestEffect(definition, { plugin, effect })`；策略调用 `ctx.tools.effectLease(definition, args)`。`AutonomyService.evaluate` 接收 `'read'`、`'write'` 或 undefined 而不是布尔值，`AutonomyInboxPort` 要求实现 `describeApproval`。`HumanInboxService` 要求实现 `describeToolApproval`。
- 此前常驻 agent 只能执行 `resident_charter_read`。现在它们按 `capabilities.pluginPermissions` 和自治级别运行经证明的 [shell、文件、搜索、网页、记忆、技能、待办和 MCP 工具](../../../../packages/experimental/autonomy/README.zh.md#understand-the-implementation)。没有映射的章程对每个插件只读，不能写入，包括记忆写入。已保存映射中缺少的插件不可用，即使它已被选中。
- 常驻 agent 自己线程中只含经认证的人类提示和 Host 上下文的轮次不再限制在级别 1。新增的 autonomy 设置 `verifyHumanPrompts`（默认 `true`）控制此行为。
- `ask` 写入会发布带 `toolCall` 字段的 `approval` 收件箱事项。启动时，人类收件箱让上一个进程遗留的未决工具审批过期。审批应答者现在也服务常驻 agent 的子 Session 和分叉 Session。
- 新增 autonomy 设置 `maxApprovalArgumentChars`（默认 100000）。

## 迁移

1. 在每个提供方中把 `registerReadTool(tool)` 换成 `ctx.tools.attestEffect(tool, { plugin: '<包名>', effect: 'read' })`，并在你自己对这两个接口的实现中添加新成员。
2. 对每个必须写入的常驻 agent，经审批修改章程，加入 `pluginPermissions` 映射。列出它使用的每个插件，包括只读插件：遗漏的插件会变为不可用。记忆插件须以 `@moonweaveai/dsh-experimental-tool-memory` 同时写入 `plugins` 和映射。
3. 如果要让每个常驻 agent 轮次在 Host 生产方验证前一直限制在级别 1，在 autonomy 行上设置 `verifyHumanPrompts: false`。
4. 确认只读常驻 agent 的写入返回 `AUTONOMY_PLUGIN_READ_ONLY`，且 `ask` 写入只在你批准其收件箱事项后运行。
