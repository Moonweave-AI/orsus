---
kind: upgrade-guide
description: "常驻 agent 存储升到第 4 版，新建与恢复的常驻 agent 为 active，章程角色变为可选，Duty 暂停会拒绝打开线程。"
---

# 常驻 agent 取消试用起始状态并新增插件权限

[English](guide.md) | 中文

## 变更

- `resident` 存储领域从第 3 版升到第 4 版。首次加载会原子地升级 JSON 与 SQLite 存储；更早的版本无法打开升级结果。`probation` 与 `dormant` 常驻 agent 变为 `active`，有准入冻结或离职冻结的除外。冻结表以及第 2、3 版的章程修订保持不变。
- `ctx.residents.provision` 不再接受 `state`，只创建 `active` 常驻 agent。`reactivate` 经过相同的审批检查后返回 `active`。Workforce 试用仍记录在 Workforce 记录上。
- `Charter.role` 与 `ResidentIdentityFields.roleTitle` 变为可选，身份字段可携带 `roleTitles`。没有角色的常驻 agent 渲染 `Roles: []`。
- 新增 `AgentCapabilityConfig.pluginPermissions`。没有它的已存选择表示每个插件都是 `read`；有它时，映射中缺少的插件不可用。键必须是已选模块名或 `mcp:<server>`。Autonomy [执行这些级别](../resident-plugin-permissions/guide.zh.md)。
- 空的 `skills` 列表仍不放行任何技能，除非 `pluginPermissions` 列出 `@moonweaveai/dsh-tool-skill`；此时放行全部可见技能。
- 通过 Duty 暂停某个常驻 agent 或整个部署，现在也会让 `openThread` 与每日分流以 `ResidentAdmissionDenied` 失败，已有线程同样如此。这包括直接消息与 agent 间投递。已打开线程上的轮次和记忆提取继续运行。向已暂停 agent 的总线投递抛出 `delivery-failed`，A2A `SendMessage` 失败。离职流程仍把工作交给已暂停的接任者，并改为提醒负责人而非投递通知。Duty 加载期间拒绝打开任何线程；Duty 开始加载之前不检查暂停。
- 挂载 Workforce 时，A2A 与离职接任者会拒绝处于招募中、试用中、离职中或已归档的常驻 agent，即使其常驻记录为 `active`。其中包括试用失败或被终止的已迁移常驻 agent；它们的常驻记录不会归档。A2A 配置若列出这类常驻 agent 将无法加载。组织系统 profile 在 Workforce 之后启动 A2A；自定义 profile 应为 A2A 条目添加 `inject: [workforceAdmission]`。
- 常驻 agent 被冻结时，通过的 `completeProbation` 会失败。
- `ResidentService` 新增 `rename`、`registerThreadAdmissionPrecondition`、`registerRoleTitles` 和 `roleTitles`；`WorkforceService` 新增 `assembling`。

## 迁移

1. 如果之后可能需要再次运行旧版本，请先备份保存 `resident` 领域的存储后端。
2. 从 `provision` 请求中删除 `state`。把 `charter.role` 与 `roleTitle` 视为可选。
3. 如果你实现了 `ResidentService`，请添加这四个新方法。
4. 要让 `skills` 为空的章程加载技能，请经审批修改章程，为 `@moonweaveai/dsh-tool-skill` 添加 `pluginPermissions` 条目，并让该模块保留在 `plugins` 中。
5. 打开已暂停常驻 agent 的线程前先恢复它。
6. 启动新版本，确认 `ctx.residents.list()` 返回你的常驻 agent，且只有存在待处理冻结的常驻 agent 仍报告 `probation` 或 `dormant`。解除最后一项冻结后它们变为 `active`。
7. 删除 Workforce 不允许的 A2A `residents` 条目。
