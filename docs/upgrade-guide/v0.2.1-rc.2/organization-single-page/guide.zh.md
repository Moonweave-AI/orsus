---
kind: upgrade-guide
description: "一个组织页面取代组织架构、成员与智能体和编制页面，并移除它们的编制、模板、历史和能力清单 Remote。"
---

# 一个组织页面取代编制相关页面

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-experimental-client-ui-org` 现在提供一个页面：**组织与智能体**（`org-chart`）。`workforce` 和 `org-residents` 面板已移除。页面没有招聘需求、组建、试用期、离职、复聘、团队模板或团队历史控件。[Workforce](../../../../packages/experimental/workforce/README.zh.md) 服务保留其记录和准入检查；本包无法继续处理待决的招聘需求或中断的离职。

传输接口与包的变更：

- 所有 `workforcePage/*` 和 `orgTeamTemplates/*` Remote、`orgChart/circleHistory`、`orgChart/restoreCircleRevision` 和 `residentProfile/capabilityInventory` 已移除，它们的成员对等端允许列表条目一并移除。
- 在 `orgChart` 中，团队和角色使用 `responsibility` 取代 `purpose`、`domains` 和 `accountabilities`。角色承担者只含 `kind`、`id` 和 `name`；心跳、自主权和支出字段已移除。智能体状态和当日支出由 `residentProfile/listRoster` 提供。
- 包导出 `./workforce-types` 和 `./templates-types` 已移除。
- 配置键 `orgChart.*` 和 `workforce.*` 已移除。`spaceId` 保留。

组织页面挂载后，Space 成员视图移至该页面的名册和成员抽屉。Space 创建向导不再提供邀请成员或新建智能体步骤。

## 迁移

1. 在 `cordis.yml` 和补丁中，从 `@moonweaveai/cantilune-experimental-client-ui-org` 条目删除 `orgChart` 和 `workforce` 键。保留 `spaceId`。
2. 在 Remote 客户端中删除对已移除方法的调用。在 `orgChart` 团队和角色消息中发送和读取 `responsibility`。
3. 替换对 `./workforce-types` 和 `./templates-types` 的导入；编制记录类型来自 `@moonweaveai/cantilune-experimental-workforce`。
4. 通过组织页面上的**邀请成员**邀请成员。
5. 确认 Host 启动，侧边栏出现**组织与智能体**，其名册列出空间成员。参见[人员包参考](../../../../packages/experimental/client-ui-people/README.zh.md)。
