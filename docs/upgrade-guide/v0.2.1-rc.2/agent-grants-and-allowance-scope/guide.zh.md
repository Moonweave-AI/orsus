---
kind: upgrade-guide
description: 智能体创建智能体只能在自身授权与数量之内，成员会话中的 canti_team_apply create 等待负责人决定，本次会话或 1 小时的额度绑定到已批准的操作且对敏感调用被拒绝。
---

# 智能体授予的不超过自己所持有的

[English](guide.md) | 中文

## 变更

创建智能体的智能体现在授予的不超过自己所持有的。新智能体的每个自主类别以创建者的级别为上限，每日费用上限以创建者上限扣除其已创建智能体后的剩余额度为上限。一个智能体最多可创建 `agentDefaults.maxAgentsPerCreator`（默认 5）个未归档智能体；再创建会以 `resident-profile/creator-limit` 失败。人类创建者不受此限。

经 `canti_team_apply create` 到达的 `ctx.agentLifecycle.createForOwner` 现在以调用所在的会话身份行事。驻留智能体的会话以该智能体身份创建。成员自己的会话不再自行决定审批：调用会向收件箱发布草稿并以 `resident-profile/approval-required` 失败，直到负责人作出决定，之后用相同的 `requestId` 重复调用即可完成创建。没有会话的调用以 `resident-profile/forbidden` 失败。

选为“本次会话”或“1 小时”的额度现在只覆盖已批准的操作：`operation` 或 `action` 参数取值与批准时相同的调用，否则为参数相同的调用。敏感调用不再接受这种额度：`message-human`、`external-send`、`merge-deploy`、`spend` 与 `workforce` 类别、shell 工具和终端输入，这些调用逐次批准。该调用本身仍会运行，拒绝会被记录。收件箱行以 `toolCall.allowanceScopes` 列出可选时长，“允许”菜单只显示这些。`AutonomyService` 新增 `approvalScopes`，`GrantAllowanceRequest` 新增 `actionClass`。

## 迁移

1. `AutonomyService` 的提供方实现 `approvalScopes(residentId, toolName, input)`。
2. 调用 `ctx.autonomyAllowances.grant` 的代码传入已批准调用的 `matcher` 与 `actionClass`。
3. 在成员会话中调用 `canti_team_apply create` 的工具或客户端处理 `resident-profile/approval-required`：让负责人在收件箱批准该项，再用相同的 `requestId` 重复调用。
4. 需要创建更多智能体的智能体创建者，在 `cordis.yml` 中提高 `agentDefaults.maxAgentsPerCreator`。
5. 确认任务级别为 1 的智能体至多创建任务级别为 1 的智能体，且 shell 批准只提供“仅这一次”和“始终”。
