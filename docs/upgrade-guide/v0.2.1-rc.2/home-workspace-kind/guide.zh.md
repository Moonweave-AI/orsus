---
kind: upgrade-guide
description: "home Remote 命名空间和 HomeController 被移除，首页改为工作区域的 home 实体类，budgetNearPercent 设置也已删除。"
---

# 首页迁移到 `home` 工作区实体类

[English](guide.md) | 中文

## 变更

`home` Remote 命名空间（`getToday`、`capture`、`undoCapture`、`updateTask`、`findDuplicate`、`setSections`、`markVisit`、`setChecklistDismissed`）、`HomeController` 导出、`@moonweaveai/cantilune-experimental-client-ui-home-inbox` 的首页视图和请求类型，以及 `space-peer-auth` 一元允许列表中的 `home/*` 条目均已移除。该包改为导出 `HomeDomain`、`ctx.homeDomain` 以及 `home` 实体和操作输入类型。`workspace` Remote 提供该实体类，并运行 `capture`、`trashCapture`、`remindLater`、`wakeInbox`、`setHomeLayout`、`dismissOnboarding` 和 `markAwaySeen`。此插件旁现在必须挂载 `workspace-domain` 插件。

首页有了新的分区：「等你处理」、带折叠「之后」分组的「今天」，以及「你离开期间」。「开始使用」清单从页面移到侧边栏胶囊。页面不再显示晨间简报、常驻智能体活动网格和任务行菜单，布局分区现在是 `needs`、`today` 和 `away`，`setup` 已移除。`home.budgetNearPercent` 设置已删除，请从 `cordis.yml` 中移除。已保存的成员偏好保留其 `home` 字段，指向已不存在分区的布局条目会被忽略。

## 迁移

1. 在此插件之前挂载 `@moonweaveai/cantilune-experimental-workspace-domain`。
2. 把 `remote.home.*` 调用替换为 `remote.workspace.act({ name, input })` 和 `remote.workspace.query({ kind: 'home' })`。
3. 把 `HomeController` 替换为 `HomeDomain`，并从插件配置中移除 `home.budgetNearPercent`。
4. 确认首页列出成员等待处理的请求和任务，记录会创建任务，且撤销会把它移入回收站。
