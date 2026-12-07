---
description: "打开全局命令面板，在页面间跳转、新建会话、运行命令并搜索会话；其他插件可添加条目、搜索来源与前缀模式。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-command-palette

[English](README.md) | 中文

## 概述

从侧边栏、键盘快捷键或输入框打开命令面板。可以跳转页面、新建会话、运行当前会话可用的操作，或搜索获授权页面、会话标题和消息。安装空间任务服务后，还可为当前空间创建任务草稿。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`sidebar.command` 中的扁平**搜索或跳转…**入口显示**搜索会话**的当前快捷键。导航收起后保留图标和提示。**跳转**前往会话或侧边栏页面。**新建**打开已安装功能的任务、项目、自动化、会话和智能体招聘表单或草稿，也可切换侧边栏与浅色或深色外观。首页快速记录可用时，输入标题即可将它记录到收集箱项目。**命令**运行当前会话的操作。**搜索**查找获授权的空间页面、会话标题和消息。

将本包作为 Web 客户端插件启用。包没有配置字段。使用现有的「搜索会话」快捷键打开或关闭面板。桌面端默认使用 Mod+K，macOS 和 Windows 的 Web 端默认使用 Mod+Alt+K。Linux Web 需要手动配置绑定。可在快捷键参考中修改按键，也可在输入框中键入 `/palette`。工作区的搜索按钮仍打开侧边栏搜索。

打开时焦点进入搜索框，关闭时焦点回到之前的控件。上下方向键移动高亮，Enter 运行高亮条目，Tab 与 Shift+Tab 切换分区标签，Cmd 或 Ctrl 加 1 至 5 选择全部、跳转、新建、命令或搜索，Esc 关闭面板。查询为空且未筛选时，最近运行的五个条目排在“最近”下最前，记录保存在此浏览器中。在「提问」中，Esc 先清空问题。输入法组合期间按 Enter 不执行任何操作。以 `#`、`+`、`>` 或 `?` 开头会把查询限定在跳转、新建、命令或搜索。输入文字时按标题、说明与关键词排序。条目显示其快捷键命令的当前按键，因此重新绑定或移除后显示正确。对话框宽 600px，条目高 36px；窄屏布局隐藏按键提示。

如果条目运行失败且面板尚未再次打开，面板会恢复原查询并显示“该项未能执行，请重试。”提示。部分搜索来源失败时，面板显示已有结果以及结果可能不完整的提示。新搜索进行时，仍可选择当前查询命中的标题。

### 添加条目、搜索来源与前缀模式

```ts ignore-check
ctx.inject(['commandPalette'], scope => {
  scope.effect(() => scope.commandPalette.registerItem({
    id: 'my.item', title: t('title'), section: 'create', onSelect: () => open(),
  }), 'my-plugin: palette item')
  scope.effect(() => scope.commandPalette.registerSearchSource({
    search: (query, signal) => find(query, signal),
  }), 'my-plugin: palette search')
})
```

`registerItem` 添加条目，`registerProvider` 提供每次更新时读取的条目，`registerSearchSource` 添加异步来源。`registerMode` 添加一个字符的前缀，不能是 `#`、`+`、`>` 或 `?`。该前缀生效时，面板在搜索框下方渲染该模式，并且不执行搜索或条目按键。相同 id 会替换原注册；不同 id 不能占用已使用的前缀。每次调用都返回释放函数。与内置条目同 id 的条目会替换它。标题与说明由注册方本地化；`shortcutId` 指明条目显示按键的快捷键命令。来源会收到 `AbortSignal`，查询变化或面板关闭时触发。其结果显示在搜索分区。结果可提供 `available` 检查，在访问权限变化时撤回。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

内置条目来自 `PaletteHost`，由 `apply` 用实时服务构建：导航与侧边栏切换使用 `sidebar.panellist` 条目和 `ctx.layout`，新建与打开会话使用 `ctx.uiWorkspace`，会话搜索使用 `ctx.sessions`，按键来自 `ctx.shortcuts` 目录。只有对应的宿主操作存在时条目才存在。标题匹配来自当前会话列表。正文匹配使用 Host 会话搜索，并显示匹配片段。两者均排除空白与子智能体会话，并遵循工作区层级的授权视图。空间插件提供已授权导航视图中的标题，并通过已绑定的成员连接匹配正文。面板显示页面标题，并在访问权限变化时撤回结果。已注册的前缀模式会替换该列表，直到查询不再以其前缀开头。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 词典、宿主接线、快捷键、`shell.overlay` 占用者、`/palette` 动作 |
| [`src/client/service.ts`](src/client/service.ts) | 状态、条目与模式注册表、搜索时序、执行与失败处理 |
| [`src/client/builtins.ts`](src/client/builtins.ts) | 内置条目与本地会话搜索 |
| [`src/client/filter.ts`](src/client/filter.ts) | 前缀解析、排序与分区分组 |
| [`src/client/CommandPalette.tsx`](src/client/CommandPalette.tsx) | 组合框对话框 |
| [`src/client/types.ts`](src/client/types.ts) | 条目、来源、模式、状态与宿主类型 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |

查询变化会撤回旧结果并取消其请求。关闭面板或重新连接会取消当前搜索。快捷键命令只允许 `command-palette` 模态，因此不会在设置之上打开。其他插件拥有的快捷键 id 以常量复制，因为客户端包不导入其他插件的运行时值。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-shortcuts](../../client/ui-shortcuts/README.zh.md) — 列出并重新绑定面板快捷键的参考。
- [ui-commands](../../client/ui-commands/README.zh.md) — 输入框 `/` 命令，包括 `/palette`。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **空间搜索** — 没有绑定空间成员身份时，搜索仅匹配当前已授权空间的页面标题。
- **无障碍** — 面板让焦点留在搜索框，筛选标签仅供鼠标点击，Tab 用于循环切换。结果行是同一列表框中的选项，没有独立的焦点停靠点。屏幕阅读器对结果数量和搜索进度的播报仅限于面板已有的状态文字。
- **命令** — 面板列出可用的客户端命令。Host 命令及其参数输入由输入框处理。
- **前缀模式** — 模式占用搜索框下方的区域。插件注册 `@` 模式后，面板显示「提问」标签。该模式处理 Enter 和方向键，Tab 可切换分区。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
