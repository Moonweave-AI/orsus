---
kind: upgrade-guide
description: "`sidebar.left.toggle` 由 Mod+B 改为 Mod+反斜杠，`pane.split` 由 Mod+反斜杠改为 Mod+Shift+反斜杠，侧栏不再有仪表盘、规划与自动化入口。"
---

# 侧栏快捷键与扁平导航取代 Mod+B 与分组入口

[English](guide.md) | 中文

## 变更

左侧栏开关的默认快捷键改为 Mod+反斜杠（Web 为 Mod+Alt+反斜杠），取代 Mod+B（Web 为 Mod+Alt+B）。右侧栏窗格拆分由 Mod+反斜杠改为 Mod+Shift+反斜杠，以腾出该键。已保存的自定义绑定不受影响，只有默认值变化。

侧栏用一个扁平列表依次显示首页、收件箱、消息、项目与任务、日历、目标和组织与智能体。自定义不再有入口：从账户菜单或 `g l` 打开。`planner` 面板不再有入口，`g p`、`g d` 与 `g a` 序列已删除。消息由 `g c` 改为 `g m`，`g c` 打开日历。“最近”分区由 `sidebar.navigation` 移到新的 `sidebar.recent` 槽位，`sidebar.onboarding` 容纳“开始使用”胶囊，`shell.topbar.root` 容纳空间面包屑根。Mod+J（Web 为 Mod+Alt+J）打开助手。`group.personal` 与 `group.work` 词条以及保存的 `dsh.sidebar.folded-groups` 值不再存在。助手的悬浮启动按钮已移除：助手现在从顶栏右端的图标按钮打开（除会话外的每个页面都有顶栏），也可从命令面板打开。面包屑路径不再以导航分组开头：布局会丢弃 id 为 `group` 或以 `:group` 结尾的层级，路径从页面本身开始。

受影响者：使用默认快捷键的用户、按这些键或以被移除入口为目标的脚本、读取 `SidebarRootInjected.setGroupFolded` 或把“最近”注册到 `sidebar.navigation` 的插件。

## 迁移

1. 用 Mod+反斜杠开关侧栏、Mod+Shift+反斜杠拆分窗格，或在快捷键参考中重新绑定。
2. 把 `g p`、`g d`、`g c` 换成命令面板、无、`g m`。
3. 删除对 `setGroupFolded` 与 `foldedGroups` 的使用。
4. 在快捷键参考中确认两个命令显示新按键。
