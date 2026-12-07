---
kind: upgrade-guide
description: 自定义原生工具嵌入需要人员、评审、项目执行回调及系统提示服务。
---

# 原生对话工具

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-cantilune-tools` 提供二十二项操作。其 `CantiluneExecution` 接口现在要求 `teamQuery`、`teamApply`、`reviewRequest` 和 `projectRun`；注册服务除 `tools` 外还要求 `systemPrompt`。

后台审核与核验要求保留的授权及独立验收决定。

## 迁移

1. 为自定义 `CantiluneExecution` 实现添加经过授权的 `teamQuery`、`teamApply`、`reviewRequest` 和 `projectRun` 回调。人员操作使用 `createNativeTeamExecution` 并检查当前范围及权限。评审及项目执行要求具备持久授权的可信运行时；应明确拒绝不支持的操作，不得向普通对话授予验收权限。
2. 安装原生注册服务前提供 `systemPrompt` 服务。工具和工作流指引始终限定于所属 Agent。
3. 验证普通已授权对话获得 `canti_team_query`、`canti_team_apply` 和原生工作流指引，且委派对话保留较窄的访问范围。参见[原生工具包](../../../../packages/workspace/workspace-tools/README.zh.md)。
4. 自定义项目调度器实现 `ProjectRunHost.nextMilestone`、`createMilestone`、`acceptMilestone` 和 `repair`，并保留 `ProjectRunRecord.milestoneTasks` 及 `sourceRepairReceipts`（旧记录默认 `[]`）。处理待定 `repair` 时，不重放结果不明的写入。处理显式获授权 GUI 执行的空 `initiatorSessionId`。`projectMaxTasks` 计入原任务、已映射里程碑的检查任务及最终交付。
5. 在 `@moonweaveai/cantilune-api-space-controller` 上设置 `autoReview: false`，可保留仅显式发起审核的方式。否则配置 `autoReviewMaxParallel`（默认 `2`），并在任务视图检查实际独立审核 Session 及结果。
6. 设置 `autoVerifyCompletedProjects: false` 可要求显式接纳项目；否则检查 `nativeProjectState.automatic` 及实际核验报告。未映射里程碑使用全部已验收业务产物，不改变计划映射。既有项目执行默认值为 `verificationOnly:false`、`verificationSourceDigest:null` 和 `verificationSources:{}`；缺少自动准入表时从空表开始。新的显式启动使用 `taskAttemptBaselines`（旧记录默认 `{}`）排除已结束的历史尝试；接管的活动尝试占一次，请求重放保留已有预算。

7. 检查 `maxReviewDecisionContinuations`（默认 `1`，`0` 禁止继续）。正常结束却未作决定或工具 JSON 非法的评审者，可以在同一持久 Session 继续一次；验收仍须有效的持久决定。检查结构化的 `failureCode` 和继续进度。没有恢复预留的历史失败评审仍为失败。新评审同时保留原执行输入及准入时的 `currentInputPins`，可核对评审前的变化；评审期间变化仍须新建评审。旧回执将该字段默认读为 `null` 并保留原检查。`maxReviewsPerTask` 现在按源尝试计算，修正后的新尝试具有自己的准入额度。

8. 配置 `maxProducerContinuations`（默认 `1`，`0` 禁止继续）。项目产出者以 `max-tokens` 结束时，可依据保留的授权及有界持久预留在原 Session、原尝试内继续。交付结果不明或额度耗尽会停止执行；仍须原生提交及独立审核。

9. 不带修订的整页 `outputRefs` 声明可写目标并解析为 `outputPageId`；多个目标须明确主目标。候选产物必须覆盖每个目标页面。只读输出证据需指定修订或块；既有固定引用仍为证据。

`canti_task_query.reviewId` 标识独立审核回执；生产者尝试使用 `submittedAttemptId`。`independentReview` 提供状态和失败详情。Session 日志无需迁移。
