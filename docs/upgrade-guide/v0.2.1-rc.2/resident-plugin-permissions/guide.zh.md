---
kind: upgrade-guide
description: "常驻 agent 的工具调用现在由基于提供方效果租约的按插件 read、ask、write 权限管辖，该租约取代 autonomy 的只读工具注册。"
---

# 常驻 agent 插件权限开始强制执行

[English](guide.md) | 中文

## 变更

- 移除 `ctx.autonomy.registerReadTool` 和 `readToolLease`。提供方调用 `ctx.tools.attestEffect(definition, { plugin, effect })`；策略调用 `ctx.tools.effectLease(definition, args)`。`AutonomyService.evaluate` 接收 `'read'`、`'write'` 或 undefined 而不是布尔值，`AutonomyInboxPort` 要求实现 `describeApproval`。`HumanInboxService` 要求实现 `describeToolApproval`。
- 此前常驻 agent 只能执行 `resident_charter_read`。现在它们按 `capabilities.pluginPermissions` 和自治级别运行经证明的 [shell、文件、搜索、网页、记忆、技能、待办和 MCP 工具](../../../../packages/experimental/autonomy/README.zh.md#understand-the-implementation)。没有映射的章程对每个插件只读，不能写入，包括记忆写入。已保存映射中缺少的插件不可用，即使它已被选中。
- 除非 Host 生产方验证了轮次，或你启用新增的 autonomy 设置 `verifyHumanPrompts`（默认 `false`），轮次一直限制在级别 1，此时读取也只生成草稿。启用后，你作为 Host 所有者在常驻 agent 自己线程中提交的提示会解除限制，但仅当该 Session 日志[不含未验证输入](../../../../packages/experimental/autonomy/README.zh.md#input-trust)时有效。此前提示未记录 `ownerEntry` 的 Session 永远不符合条件。 `org-system-profile` 组合包开启该设置，并向其 `resident` 预设加入命令行、文件、文件搜索与网页工具。 `org-system-profile` 组合包开启该设置，并向其 `resident` 预设加入命令行、文件、文件搜索与网页工具。
- 提示来源现在可以记录 `ownerEntry`，仅限绑定常驻 agent 的 Session，由新增的 `api-session/records-owner-prompt` 事件决定。非所有者提交的排队提示编辑会移除它。`RecallSpec` 需要 `recordUse`；除非常驻 agent 对记忆插件有写权限，`memory_recall` 不再推迟被召回事实的衰减。
- `ask` 写入会发布带 `toolCall` 字段的 `approval` 收件箱事项。启动时，人类收件箱让上一个进程遗留的未决工具审批过期。审批应答者现在也服务常驻 agent 的子 Session 和分叉 Session。
- 新增 autonomy 设置 `maxApprovalArgumentChars`（默认 100000）。

## 迁移

1. 在每个提供方中把 `registerReadTool(tool)` 换成 `ctx.tools.attestEffect(tool, { plugin: '<包名>', effect: 'read' })`，并在你自己对这两个接口的实现中添加新成员。
2. 对每个必须写入的常驻 agent，经审批修改章程，加入 `pluginPermissions` 映射。列出它使用的每个插件，包括只读插件：遗漏的插件会变为不可用。记忆插件须以 `@moonweaveai/dsh-experimental-tool-memory` 同时写入 `plugins` 和映射。
3. 如果要让你自己的提示按章程级别运行常驻 agent 工具，在配置的 autonomy 行上设置以下内容，然后新建常驻 agent 线程：`config: { verifyHumanPrompts: true }`。自定义记忆提供方在 `recordUse` 为 false 时必须保持已存事实不变。
4. 确认只读常驻 agent 的写入返回 `AUTONOMY_PLUGIN_READ_ONLY`，且 `ask` 写入只在你批准其收件箱事项后运行。在收件箱页面显示调用的插件、工具和参数之前，不要向用户授予 `ask` 权限。
