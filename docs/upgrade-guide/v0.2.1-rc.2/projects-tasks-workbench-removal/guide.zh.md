---
kind: upgrade-guide
description: "移除 `@moonweaveai/cantilune-client-ui-space` 的项目与任务面板 `teams`、其侧边栏入口和 `uiPlannerCalendar` 钩子；项目与任务、日历改由 `@moonweaveai/cantilune-experimental-client-ui-work` 提供。"
---

# 项目与任务、日历迁移到工作包

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-client-ui-space` 的空间工作面板（主面板 id `teams`，侧边栏面板列表条目 `teams`）已移除，其列表、看板、仪表盘、项目表单、项目启动、项目链接和任务回收站视图一并移除。`@moonweaveai/cantilune-experimental-client-ui-work` 提供项目与任务（面板 id `work-projects`：列表、看板、时间线、侧边预览、标签、CSV 导入导出、活动）和日历（面板 id `work-calendar`：月、周、日、时间块、ICS 导入）。

客户端动作 `uiSpaceNewTask(title?)` 和 `uiSpaceNewProject()` 现在选中 `work-projects` 面板，不再是 `teams`，也不再在其中打开创建表单。`SpaceInjected` 的 `plannerCalendar` 钩子和 `PlannerCalendarView` 类型已移除，因此提供 `uiPlannerCalendar` 的插件不再被空间读取。

在已移除面板中创建的任务、项目、里程碑、标签和时间块是空间页面和 Host 记录，不会被删除，并显示在新页面中。

## 迁移

1. 把 `ctx.layout.selectPanel('teams')` 替换为 `@moonweaveai/cantilune-experimental-client-ui-work/client` 导出的 `PROJECTS_PANEL`（`work-projects`）。
2. 删除对 `plannerCalendar` 的读取和 `PlannerCalendarView` 的导入；改为嵌入工作包的日历面板。
3. 在显示项目与任务的 profile 中加载 `@moonweaveai/cantilune-experimental-client-ui-work`。
4. 确认：侧边栏显示项目与任务和日历，打开后能看到已有任务。
