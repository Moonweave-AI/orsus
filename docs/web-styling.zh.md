# Web UI 样式参考

[English](web-styling.md) | 中文

本文规定浏览器客户端包的样式职责归属与组件规则。当前 token 值位于 [`packages/client/ui-theme/src/styles/`](../packages/client/ui-theme/src/styles/)；本文不重复这份由源码生成的清单。

## 职责归属

[`ui-theme`](../packages/client/ui-theme/README.zh.md) 负责 `--dsw-*` 静态色阶、语义别名、排版、动效、渐变、阴影、滚动条样式以及明暗主题偏好。[`ui-layout`](../packages/client/ui-layout/README.zh.md) 将解析后的主题快照应用到文档。功能包使用语义别名，不得另行定义全局主题。

全局样式表归 `ui-theme/src/styles/` 所有。组件样式以 CSS Modules 形式放在组件旁。当某个值属于该组件的布局或呈现约定时，组件可以定义局部自定义属性；共享颜色、排版、层级和动效属于主题包。

<a id="component-rules"></a>
## 组件规则

- 重新设计控件样式之前先复用控件：[ui-primitives 组件目录](../packages/client/ui-primitives/README.zh.md#component-catalog)是唯一跨功能包的通道，有意的视觉差异应作为那里的一个 prop，而不是另起一份拷贝（[参考](../packages/client/ui-primitives/README.zh.md)）。
- 使用 CSS Modules 和 `clsx`；不得添加组件库或 Tailwind。
- 功能组件使用[颜色角色](#color-roles)中的角色。已有角色时，不得复制静态色板值、写入颜色字面量或用 `color-mix()` 自行调制底色。ui-theme 的 style-scale spec 拒绝颜色字面量、尺度外字号、其他字重和全大写；其[例外记录](../packages/client/ui-theme/tests/expected/style-scale.expected.json)逐项固定保留自有数值的绘制细节。
- 每个视图只用一个填充按钮。状态以彩色圆点加中性文字表示；带底色表示需要处理。
- 功能组件 CSS 不得包含主题选择器。明暗主题覆盖属于主题所有方。
- 文字通过 `--dsw-type-*` 角色设置，或使用 `--dsw-font-size-*` 及其对应的 `--dsw-leading-*`。字重为 400、500 和 600。标签使用句首大写。
- 当组件约定要求保留列结构时，源码文本、终端输出和 diff 行不得换行；使用共享滚动条样式，不得定义组件专用滚动条选择器。
- 呈现规则写在 CSS 中。React 内联样式可以传递组件局部自定义属性值，但不得编码主题分支。
- 按钮、标签页、筛选块和标签画成没有边线的平面填充：安静的控件使用 `--dsw-control-fill` 及其 `-hover`、`-pressed` 两级。只有未设置的属性和拖放区域带虚线。
- 行内文字与悬停或选中填充的边缘至少相距 8px，两个按钮之间至少相距 8px。要让行内文字与标题对齐，用同样大小的负外边距把整行外移。
- 添加过渡动画或仅悬停可见的控件时，保留清晰可见的键盘焦点和减少动态效果行为。
- 圆角一律使用圆弧；不要设置 `corner-shape`。
- 声明的 `width` 或 `height` 包含内边距和边框：Web 外壳为所有元素设置 `box-sizing: border-box`。需要内容尺寸的组件（例如终端屏幕）自行设置 `content-box`。
- 高层级表面（菜单、浮层、对话框、面板、悬浮按钮、输入框）设 `border: 0` 并使用 `box-shadow: var(--dsw-elevation-panel)`、`var(--dsw-elevation-prominent)` 或输入框专用的 `var(--dsw-elevation-soft)`（更大模糊、更低透明度）：1px 描边是第一层投影，`--dsw-elevation-stroke-color` 可按表面或状态重绑或抑制描边。不得将 `--dsw-alias-border-*` border 与 lv/elevation 投影配对——ui-theme 的 elevation spec 会拒绝；状态色 border（warn 面板）保持真 border。
- 存量和新增的下拉菜单、上下文菜单、子菜单及选择菜单使用 `Menu`，自定义内容用 `MenuSurface` 包裹。材质由主题的 `--dsw-menu-surface-fill` 和 `--dsw-menu-backdrop-filter` 组成；功能及平台 CSS 不得覆盖两者。ui-theme 菜单检查拒绝未使用共享容器的 menu/listbox 渲染、材质覆盖和 token 重定义。计划任务自有的 `TaskMenu` 与 `ClockPicker` 是明确例外，保留现有容器和材质（[所属包](../packages/client/ui-schedule/README.zh.md)）。
- 设置、确认框等模态弹窗通过 `--dsw-alias-bg-mask-1` 只绘制一层主题遮罩 `--dsw-scrim`，不模糊背景。主题将 `--dsw-mask-blur` 设为 `none`；Desktop 自有模态浮层也不对父页面施加模糊。
- 菜单背景模糊绘制在独立图层上，保证嵌套菜单和 fixed 浮层的定位及背景采样。macOS 上，`MenuSurface` 仅在各菜单范围内、页面内容后方添加实色底层，使 Chromium 能在原生透明材质上模糊页面内容；CSS 锚点跟随位置及尺寸，卸载时移除底层。没有该底层的浮层使用 `--dsw-specific-menu`，主题在 macOS 上将其设为 94% 不透明度，防止下方文字透出。其他使用该填充的浮起表面也须配套同一模糊；包含 fixed 浮层时，将两者绘制在独立背景层上。
- 边框与分割线为 1px（`--dsw-border-width`）：条目之间用 `--dsw-border-subtle`，控件用 `-default`，悬停用 `-strong`。虚线边框表示未设置的属性或拖放区域。最多使用一层卡片；列表行之间用线或间距分隔。
- 可点击产物链接（Markdown 锚点、正文文件引用、网页来源与抓取链接、产物 chips、workflow 成员链接）经 `--dsw-alias-link` 着色、`font-weight: 500`，默认无下划线，hover/focus 时为 3px offset 的点状下划线。紧凑 Thinking Markdown 保持 tertiary 文字色和默认点状下划线（[紧凑展示](../packages/client/ui-primitives/README.zh.md#rendering-agent-output)）。带文字的锚点另以 ui-primitives 的 `LinkIconMedium` 分类图形（随 `currentColor`）作前置；目的地是已知外部站点时改用该站点自己的标记而非地球；workflow 成员链接与只包图片的锚点不带图形，工具行文件链接保持其灰色点线示能。

<a id="color-roles"></a>
## 颜色角色

颜色是少数几个色相的不同色阶。每个底色都有一个专用文字色，两者始终成对使用；[`theme-spec.ts`](../packages/client/ui-theme/src/theme-spec.ts) 中的 `generateTheme` 为每个主题计算二者，`tokens.css` 保存其在默认明暗主题下的输出。

| 底色 | 文字与图标 | 用途 |
|---|---|---|
| `--dsw-accent` | `--dsw-accent-fg` | 唯一的填充按钮、已开启的开关或复选框、进度 |
| `--dsw-accent-soft` | `--dsw-accent-text` | 必须突出的已选项 |
| `--dsw-state-hover`、`-pressed`、`-selected` | `--dsw-text-1` | 任意表面上的行、标签页和导航状态 |
| `--dsw-danger-bg`、`-warn-bg`、`-success-bg`、`-info-bg` | 对应的 `-fg` | 需要处理的通知与状态 |
| `--dsw-danger-solid` | `--dsw-danger-solid-fg` | 破坏性操作对话框的确认按钮 |
| `--dsw-cat-<hue>-tint` | `--dsw-cat-<hue>-text` | 十种色相的标签与选项值 |
| `--dsw-agent-bg` | `--dsw-agent-fg` | 智能体身份 |

各级表面是同一中性色的不同色阶：`--dsw-bg-chrome` 用于窗口框架和侧栏，`--dsw-bg-canvas` 用于页面，`--dsw-bg-raised` 用于卡片，`--dsw-bg-sunken` 与 `--dsw-bg-inset` 用于凹槽和代码，`--dsw-bg-elevated` 用于菜单和对话框。文字使用 `--dsw-text-1`（标题）、`-2`（正文与控件）、`-3`（标签）和 `--dsw-text-disabled`。圆点和小标记使用 `--dsw-<status>-dot` 与 `--dsw-cat-<hue>`。

<a id="corner-radii-and-settings-cards"></a>
## 圆角与设置卡片

圆角尺度、组件尺寸映射、正圆与胶囊例外、嵌套 hover，以及设置卡片的底色与描边统一由 [Orsus 统一圆角规范](ui-radius.zh.md)定义。

## 变更系统

在所属 `ui-theme` 样式表中添加或修改共享 token，然后在功能包中使用其语义别名。公共样式约定发生变化时，更新所属包的参考文档。视觉行为遵循[测试策略](testing.zh.md)；[已归档的样式系统 Agent Note](../.agents/notes/archived/process/2026-07-19-web-styling-system.md) 记录框架依据。
