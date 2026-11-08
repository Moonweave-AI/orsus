---
kind: upgrade-guide
description: "AI 成员对话默认使用当前已授权空间，并在原生权限策略下保留已配置工具。"
---

# AI 成员范围与团队派发

[English](guide.md) | 中文

## 变更

新 AI 成员对话默认可读写当前空间内授权人员实时页面权限允许的内容。已配置工具继续遵守原生权限预设、沙箱和审批策略。输入框中明确提及成员并提交发送后，会创建持久任务；AI 分配启动原生执行，人类分配则由其已有人员身份持有待开始任务。输入文字和选择候选成员不会派发。原生 `canti_agent_dispatch` 工具现在仅展示 `limits.maxTokens`；此前展示但不支持的 `limits.maxTurns` 与 `limits.timeoutMs` 仍会被拒绝。

## 迁移

1. AI 成员必须使用明确选择的页面时，通过 `space.upsertAgent` 将 `readableScope` 和 `writableScope` 设为 `selected`。保留所需工作集和已配置的 `toolPreset`；页面范围不替代沙箱或审批设置。
2. 使用 `teams.sendMessage` 提交成员派发，响应丢失后重用相同 `requestId` 和消息内容。开始其他尝试前，先检查 `failed` 或 `interrupted` 回执及其关联任务或运行。`sent` 表示接纳，不表示完成或人员验收。
3. 明确选择协作者。通信与委派继续检查当前操作人员、页面、会话和空间策略。验证 `space_read` 不能读取撤销授权的页面、其他空间会被拒绝，以及重复发送返回原任务与运行。参见[控制器参考](../../../../packages/api/space-controller/README.zh.md)。

4. 每次调用 `space.upsertAgent` 都传入当前人员的 `actorId`。Host 要求有效编辑成员身份及已有 AI 成员页面的写权限；访客和已撤销权限的操作人会被拒绝。`owner` 保留本地所有者权限。非本地对端不能任意选择操作人。

从 `canti_agent_dispatch` 调用和自定义 `CantiluneArguments<'agentDispatch'>` 值中移除 `limits.maxTurns` 与 `limits.timeoutMs`。需要 token 预算时保留 `limits.maxTokens`；确认发布的工具 Schema 不再列出不支持的限制字段。

`space.sendAgentMessage` 现在要求明确选定的协作者和发送方当前已授权的原生会话；它会拒绝不再活动的任务范围，并记录实际会话投递，而不写入替代评论。
