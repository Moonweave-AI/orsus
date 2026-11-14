# 编写角色模板

[English](writing-a-role-template.md) | 中文

角色模板告诉 `RoleAssembler` 如何为某个角色创建常驻成员：预设、人设文本、技能、默认职责、自主度、预算和评测集。`packages/experimental/workforce/src/assembly-templates.ts` 中的种子模板是参考实现。

## 选择放置位置

| 需求 | 接入点 | 示例 |
|---|---|---|
| 包已提供的角色 | 启动时注册的种子模板 | `SEED_ROLE_TEMPLATES` |
| 新角色或修订 | 在插件中调用 `ctx.roleTemplates.register` | `RoleTemplateRegistry.register` |

## 编写模板

1. 给出稳定的 `id`、不被其他 id 使用的 `name`（名称经 `normalizeRoleName` 后比较）和 `version`。修订保持 id 不变并提高 `version`；注册相同或更低的版本会抛出 `TemplateConflict`。
2. 设置 `presetId`、`persona`（用于人设页面的非空白文本）和 `skills`。
3. 按常驻成员章程的要求编写 `defaultDuties`、`defaultAutonomy` 和 `defaultBudget`，因为它们由常驻成员章程 schema 校验。`defaultBudget.dailyCostLimitUsd` 必须为正；组装器据此推导月度上限（`assembly.monthlyDays`）和熔断阈值（`assembly.breakerDailyFraction`）。
4. 从 `analyst`、`pm`、`engineer`、`reviewer` 和 `librarian` 中选择 `evaluationSet.roleClass`，并列出评测 `taskIds`。
5. 插件启动时，在注入 `roleTemplates` 之后 await `ctx.roleTemplates.register(template)`。无效模板会以 `TemplateInvalid` 拒绝，版本或名称冲突会以 `TemplateConflict` 拒绝。

## 批准

不要让模板拥有自行批准的权限。开通始终需要真人批准：所有者在收件箱中的决定，或代理协调者批准临时需求单后，所有者对组装所投递条目的决定。拒绝会使需求单以 `rejected` 结束。

## 测试

使用 `packages/experimental/workforce/tests/assembly-harness.ts` 中的 `assemblySetup` 构建测试环境，注册模板，为其角色起草并批准需求单，再调用 `assemble`。断言已开通的章程、角色席位、预算账户和人设页面请求。用 `failOnce` 让每一步各失败一次，并断言 `assemble` 继续执行且不产生重复。

## 验证

1. 运行 `pnpm exec vitest run packages/experimental/workforce`，确认模板测试通过。
2. 对 workforce 包运行 `pnpm run test:coverage`，确认每个文件覆盖率为 100%。
3. 修改任一语言后运行 `pnpm run verify-translation-pairing --write docs/cookbook/writing-a-role-template.md`。
