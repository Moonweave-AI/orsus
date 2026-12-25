---
kind: upgrade-guide
description: "右侧面板是会话卡片内 408px 的一列，展开时会话仍然可见，每个标签都可以关闭，三个客户端插件接口随之变化。"
---

# 右侧面板是会话旁边的一列，不再覆盖窗口

[English](guide.md) | 中文

## 变更

以下变更影响所有使用右侧面板的人、打开或填充该面板的客户端插件，以及查找其控件的自动化脚本。

- 面板以 408px 打开，可在 320px 到 720px 之间调整。此前其宽度随窗口变化，最多可达窗口的 70%。
- 展开面板时，旁边保留 368px 的会话，而不是覆盖窗口。按 Escape 先还原面板，再按一次才收起。
- 每个标签都有关闭控件。关闭最后一个标签会收起面板。
- 双击标签会展开或还原面板；面板已分栏时则最大化该分栏。
- 在组织配置下，会话顶部没有后台任务按钮。面板的“摘要”列出任务及其输出和停止命令。
- 收件箱、项目、目标、记忆和组织的详情面板停靠在列表旁边；页面窄于 820px 时停靠在列表下方。“浮在页面上”或“固定到侧边”的选择按页面记住。
- `ctx.layout.openRightbar(track, fullscreen)` 改为 `openRightbar(wide)`。`rightbar` slot 只接收 `width` 和 `below`。
- `useTabInfo().sidebar` 没有 `fullscreen` 字段。
- 框架不再设置 `data-rightbar-fullscreen`、`data-rightbar-instant`、`--dsw-windows-content-radius` 和 `--dsw-windows-sidebar-width`。

## 迁移

1. 在填充 `rightbar` slot 的客户端插件中，普通宽度调用 `ctx.layout.openRightbar(false)`，展开宽度调用 `openRightbar(true)`，并按 slot 提供的 `width` 绘制。`below` 表明面板是否占据会话下方的一行。
2. 在标签正文中，移除对 `sidebar.fullscreen` 的读取。布局取决于宽度时，测量正文自身的元素。
3. 在自动化脚本中，用 `[data-sidebar-right-panel]` 查找面板，其值为 `push` 或 `bottom`；用 `[data-sidebar-right-toggle]` 查找切换按钮，其 `aria-expanded` 表明面板是否显示。
4. 确认方法：打开面板并展开，按两次 Escape，检查插件的标签在面板收起前保持其内容。
