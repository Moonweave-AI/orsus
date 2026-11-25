---
kind: upgrade-guide
description: "在同一侧栏内滚动浏览分组导航，并在“组织”下管理成员与智能体。"
---

# 组织导航取代团队人员管理

[English](guide.md) | 中文

## 变更

“个人”包含首页、收件箱、规划和聊天。“组织”包含组织架构、成员与智能体及编制。“工作”打开项目与任务。“自动化”包含目标和自动化规则，“洞察”包含信号和仪表盘。Space、文件和会话依次显示在同一侧栏中，可一起滚动。在底部账户菜单打开设置。在窄窗口中可通过抽屉打开导航。

团队面板保留面板 id `teams` 以及其中的项目和任务，标题改为“项目与任务”。原先用于编辑人员职责、创建、编辑和归档 AI 成员的“人员”页面已移除，Space 面板注入的 `saveHumanResponsibility` 命令一并移除。组织数据来自实验性的 `org`、`resident` 和 `workforce` 服务。仅当挂载了 Space 插件时才会出现“工作”分组，因为“项目与任务”由 Space 注册。已有的 Space 团队记录没有被修改或删除；客户端不再显示或编辑它们。Host 的 `teams.*` Remote 方法保持不变；`teams.saveHuman` 仅供 API 使用，客户端没有对应界面。

## 迁移

1. 启用 `@moonweaveai/dsh-experimental-org-system-profile` 以获得“组织”分组；未启用时侧栏显示自动化和插件，挂载 Space 时另有“工作”。
2. 通过编制需求单招聘常驻成员，不再从“人员”页面创建 AI 成员。在“组织”提供替代之前，调用仅供 API 使用的 `teams.saveHuman` Remote 方法设置人员职责；客户端没有对应界面。
3. 自定义代码如果以 `org-chart`、`org-residents`、`workforce`、`teams` 为 id 注册 `sidebar.panellist` 并期望独立行，现在它们渲染在所属分组内。`schedules` 显示在“自动化”分组中。`packages/client/ui-sidebar/src/client/navigation.ts` 布局之外的 id 仍作为独立行显示在分组条目之后。
4. 确认迁移成功：打开 Web 配置，打开“项目与任务”，切换两个页签，从详情页返回来源页。
