---
kind: upgrade-guide
description: "窄窗口不再显示平板顶部栏和手机底部标签栏，`SidebarOwnerProps.responsiveNavigation` 改为 `drawer`。"
---

# 窄窗口从框架前导座打开侧边栏抽屉

[English](guide.md) | 中文

## 变更

窄窗口以前显示带抽屉按钮的平板顶部栏，宽度为 760px 或更小时还显示手机底部标签栏，其中的「更多」打开抽屉。这两条栏都已移除。侧边栏仍在 Web 宽度小于 860px、桌面宽度小于 1024px 时变为抽屉；抽屉关闭时，框架挂载 root 作用域的 `shell.leading` 座，侧边栏的重新打开按钮位于页面标题栏的前导位置。主面板在所有宽度下都保留 8px 内边距和圆角边缘，助手按钮也不再浮在手机标签栏上方。

`sidebar` 槽位的所有者 props（[ui-layout](../../../../packages/client/ui-layout/README.zh.md)）以 `drawer?: boolean`（侧边栏显示为抽屉时为 true）取代 `responsiveNavigation?: HTMLElement | null`（平板栏和手机栏的 portal 目标）。框架不再设置 `data-mobile`。

这会影响注册 `sidebar` 所有者的插件、点击手机标签或平板抽屉按钮的脚本和测试，以及针对 `[data-mobile]` 或已移除栏的 CSS。

## 迁移

1. 在 `sidebar` 所有者中，把对 `props.responsiveNavigation` 的读取改为 `props.drawer`，不要自行渲染导航栏；改为通过 `shell.leading` 提供抽屉的打开控件。
2. 在脚本和测试中，用 `[data-shell-leading] button` 控件打开窄窗口抽屉，或调用框架的 `toggleSidebar` 操作。
3. 删除针对 `[data-mobile]`、平板栏或手机标签栏的 CSS。
4. 验证方法：把 Web 窗口缩窄到 860px 以下，页面标题栏左侧显示侧边栏按钮，不出现底部标签栏，按钮可打开抽屉，按 Esc 可关闭。
