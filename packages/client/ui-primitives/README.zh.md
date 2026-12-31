---
description: "orsus Web 客户端共享的 React UI 原子组件：控件、图标、Markdown 与数学公式渲染，以及终端/读取/差异/搜索/网页输出卡片（零 Cordis）。"
kind: "package-library"
---

# @moonweaveai/orsus-client-ui-primitives

[English](README.md) | 中文

## 概述

使用 `orsus-client-ui-primitives`，通过共享 React UI 构建 Web 客户端控件并渲染 agent 输出。它提供标准控件、图标、锚定浮层，以及用于带 TeX 公式的 Markdown、终端输出、文件读取、差异、搜索、网页检索和 JSON 的渲染器。这些渲染器会丢弃原始 HTML、限制链接并解析 ANSI 转义序列，以处理不受信任的模型输出。组件不 import Cordis 运行时；调用方提供本地化 label，主题相关颜色使用 `--dsw-*` 设计 token。

侧边编辑使用 `Sheet`，版本冲突使用 `ConflictNotice`，破坏性操作使用 `HoldToConfirm`。`AgentCapabilityEditor` 接收本地化标签与 Host 返回的能力目录。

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

在组件库菜单中，背景色表示键盘焦点，对勾标识当前选项。

即使目录不完整，指定会话 ID 仍会打开原记录。只有创建会话时才会绑定智能体。重新打开会话时，调用方可设置 `continueExisting` 发送新消息。

在应用框架中，采用默认页头的对话框和抽屉以标题作为导航路径的最后一级。返回上层时会调用对话框的关闭操作，保留待处理编辑或确认的保护。

`Sheet` 是贴右边缘的直角面板，遮罩较浅且不模糊。应用可以提供两个可选的 context。在 `RightPanelContext` 下，顶层抽屉占用唯一的右侧面板：位置空闲时立即渲染；否则先请求当前持有者关闭，持有者拒绝时该抽屉不渲染，并执行它自己的 `onClose`。嵌套在其他对话框中的抽屉不申请位置。在 `SidePeekContext` 内，抽屉渲染为覆盖预览内容的区域，以 `closeLabel` 命名的返回控件取代第二个对话框；它沿用共享的焦点陷阱与 Escape 顺序，并向预览登记，预览在替换内容前请求其关闭。抽屉在 `onClose` 返回后仍处于挂载状态即视为拒绝关闭。

对话框内渲染的对话框叠在其上方，两者在同一次提交中挂载时也是如此。由右侧面板、侧边预览或导航路径发起的关闭请求，会先按层级从深到浅、同层从新到旧询问嵌套对话框；任一拒绝，外层的 `onClose` 就不会被调用。所有者自行将 `open` 置为 false 时不会被询问。居中对话框内的抽屉打开在该对话框之上，而不是预览内部。抽屉覆盖预览内容期间，预览对话框带有最上层此类抽屉的 `shortcutModal`。

`Toast` 在浅色和深色模式下均使用主题的系统提示背景与文字颜色。`Menu` 数据条目与 `MenuItemButton` 组件条目接收功能 owner 提供的有效快捷键，并在末端以无背景的浅灰色文字对齐显示，子菜单也采用同一呈现。`ShortcutKeys` 默认以无方块的按键文字显示菜单和行内提示。`keyHint` 按访问设备命名以 macOS 符号书写的固定组合键，例如在 Windows 和 Linux 上把 `⌘↵` 显示为 `Ctrl+Enter`；`Button.kbd`、审批卡片、上下文菜单和提示栏均使用它。`tooltip` 变体在深色气泡上使用稍浅的键帽，以加号连接的组合则共用一个填充色块。`Tooltip.shortcutKeys` 将键帽与可选的本地化操作文本垂直居中排列，标签为空时只显示按键。可选的 `className` 供调用方设置交互状态样式。`Modal` 使用框架共享的浮层起点，视口边距至少为 24px。其遮罩不绘制 Windows 顶栏区域，覆盖整个视口的模态层仍阻挡背景点击。`Modal` 与设置外壳通过 `useModalLayer` 共用顶层 Esc 和 Tab 处理，关闭时恢复先前焦点。`closeTopModal(document)` 请求前台弹窗当前的关闭操作；上层菜单或未注册的对话框会阻止关闭其后方弹窗。组件通过 `isBehindModal` 避免将焦点移到嵌套弹窗后方。菜单先消费自己的 Esc，再由模态层处理关闭。 `observeComposition` 为局部弹层和录键处理提供相同的 composition-end 与旧版 IME 保护；调用方随交互生命周期释放其 document 监听。

弹窗自动进入及弹窗、菜单回焦，包括通过 Esc 和应用关闭快捷键触发的回焦，均使用 `focusWithoutRing(element, options?)`，在 Tab 或方向键导航恢复正常焦点样式前抑制外轮廓线。弹窗容器仍不绘制焦点外框。原有边框、阴影和错误状态保持不变。用 `data-modal-autofocus` 标记弹窗的初始控件，让模态层先保存触发控件，再移动焦点。随弹窗挂载的控件不得使用 React `autoFocus`，因为它会在保存触发控件前执行。弹窗容器获得焦点时，Tab 和 Shift+Tab 分别进入第一个和最后一个可聚焦控件。

本包是 Web 壳的构建输入。静态 ESM 为 Vite 保留第三方导入和样式；独立消费方自行提供开发依赖（[依赖规则](../AGENTS.md#dependency-declaration)）。

只要 Web 客户端需要标准控件或 agent 输出渲染器，就用这些原子组件拼装功能 UI。它们只经 React 渲染，并从主题取得 `--dsw-*` 设计 token，因此无需导入主题或 slot 系统即可适配任意插件。

<a id="component-catalog"></a>
### 组件目录

在功能包里写控件之前，先查这张表。插件无法导入另一个插件的组件，因此本包是控件唯一可以共享的地方：合适的就复用，有意的视觉差异提升成 prop，而不是另起一份拷贝。`lab` 命名空间（`import { lab } from '@moonweaveai/orsus-client-ui-primitives'`）收纳设计实验室的控件：Button、IconButton、Badge、Count、Chip、Tabs、Segmented、Field、Skeleton、EmptyState、ErrorState、PageHeader 与 Spin，另有共享套件：Avatar、Bot、Input、Select、Switch、MenuItem、Dropdown、Menu、SelectMenu、Picker、TextField、NumberField、Tree、DecisionCard、AgentApproval、ResizablePane、SplitView、PageFrame、右侧面板与行内编辑器。套件文案来自带类型的 `lab.en` 与 `lab.zh` 词典，通过 `lab.LabCopyContext` 提供当前语言，并通过 `lab.LabToastContext` 与 `lab.LabThemeContext` 提供提示与智能体主题。

对可重复或带有 `similar` 的操作，`lab.AgentApproval` 将“以后同类都允许”显示为单独的按钮，把有期限的选项保留在“仅允许本次”旁的菜单中，并在按钮下方显示 `similar`。

| 导出 | 是什么 |
|---|---|
| `Button` | 可点击的胶囊按钮；`variant` 选择 `primary`（填充，每个视图一个）、`secondary`、`ghost`、`danger`（红色文字）、`danger-solid`（破坏性操作对话框的确认按钮）、`outline` 或 `toolbar`；所有变体都不画边线；`size` 选择 `xs`、`sm`、`md` 或 `lg`。快捷键提示是其无障碍名称的一部分。ref 指向原生按钮，供焦点控制与浮层锚定使用。 |
| `Dialog`、`ConfirmDialog` | 基于 `Modal` 的唯一模态表单对话框：固定页眉、可滚动正文和固定页脚，仅在内容被遮挡时才在对应边缘显示细线。`size` 为 `sm` 440、`md` 560 或 `lg` 680（也接受 `wide` 和像素 `width`）。对话框无改动时，Escape、遮罩和关闭按钮直接关闭；设置 `dirty` 后改为打开本地化的 `discard` 提示，该提示在作答前取代原对话框。Cmd/Ctrl+Enter 调用 `onSubmit`，焦点先落在 `data-autofocus`，否则落在正文第一个输入框。`steps` 显示步骤条，`tabs` 显示下划线标签，`head` 替换标题区，`onFiles` 接收拖入的文件，`static` 将卡片内联渲染。`soft`（下方的对话框和 `RiskConfirmation` 也支持）绘制设置、自定义和组织页面的外观：更浅的遮罩、无阴影、更柔和的状态色，以及固定宽度的图标线条。`ConfirmDialog` 是实心危险按钮的唯一位置，焦点从取消开始。 |
| `CreateDialog` | Linear 风格的创建表单：上下文标签、无边框标题与描述、一行 `PropertyPill` 控件，以及带可选“连续创建”开关、取消和带 Cmd+Enter 提示的主操作的页脚。 |
| `SettingsDialog`、`SettingRow` | 设置与配置对话框：可就地编辑的名称、`SettingRow`（左侧标签与说明，右侧控件，宽度低于 520px 时上下堆叠）、可选标签页与页脚，以及最后一个无边框的 `danger` 区，其操作使用 `danger-text` 按钮。设置就地保存。 |
| `PropertyPill` | 28px 的属性控件；值为空时显示占位文字，`variant="add"` 将未设置的属性绘制为带加号的虚线胶囊，ref 可作为菜单锚点。 |
| `QuietField`、`QuietArea` | 无边框填充文本框：静止时为字段底色，聚焦时显示强调色外环。`QuietArea` 最多增长到 `maxRows` 行；`bare` 去掉填充。 |
| `Switch` | 32×18 的双态开关。滑块在两种主题下均为白色；关闭时轨道为中性色，开启时为强调色。禁用控件使用半透明样式。`label` 必填，控件不可能在没有名称的情况下发布。 |
| `ReadOnlyNotice` | 此处不能输入的会话上方的提示：已归档，或由查看者打开；操作按钮位于末尾。 |
| `ViewOnlyBar` | 只能查看的内容上方的提示栏，带一个申请编辑权限的按钮。等待中的申请显示为待定，不能重复发送。`ViewOnlyRequestButton` 只提供这个申请按钮，供外观不同的提示使用。 |
| `SegmentedControl` | 两段或更多等宽分段加一个滑动指示块的 tablist，用于在几种模式间切换一张卡片或面板；选中项由调用方持有，`label` 为列表命名。`id` 派生每个 tab 的 id（`<id>-<value>`）及其控制的面板 id（`<id>-<value>-panel`），面板由调用方渲染并用 `aria-labelledby` 指回 tab；分段可 `disabled` 并带 `title`，控件级 `disabled` 在当前面板有进行中的操作时锁住全部分段。 |
| `Checkbox` | 带标签的原生复选框，支持受控状态、键盘交互和禁用样式；调用方提供本地化的 `label` 文本。 |
| `Input` | 单行文本输入，用于搜索框与行内表单。ref 指向原生输入框，供焦点控制使用，并在卸载时清空。 占位提示使用主题的三级文字颜色。 |
| `InlineEditor` | 自动聚焦的多行行内编辑器，用于排队消息、goal 等短草稿。它随文本和宽度增高，最多六行，之后滚动；Enter 保存，Shift+Enter 换行，输入法组合中的 Enter 不生效，Escape 取消。调用方提供本地化 `label`，并在 elevated 表面上重绑滚动条。 |
| `Menu`, `MenuItemButton` | 由 `items` 数据行、分隔线与分组标题构成的下拉菜单，支持嵌套子菜单；`children` 在同一列表中加入组件行，每行一个 `MenuItemButton`（`separatorBefore` 开启新分组）。所有行共享样式、键盘走位与焦点归还；两类行的关闭都是 owner 状态的改变。打开期间 `↑`／`↓`（以及 Home、End）在列表中走位，Tab 选定聚焦行，Escape 或 Shift+Tab 关闭并把焦点还给锚点；选定一行同样把键盘还给锚点——除非拥有者自己移动了焦点。只拦截位于锚点或列表内的键盘，`autoFocus` 仅决定打开时是否聚焦首行。 |
| `MenuGroup`、`observeStickyMenuGroups` | 为自定义菜单与列表框提供本地化、可访问的分组，共用吸顶标题样式与原生交叉／尺寸观察；调用方负责观察器的生命周期。 |
| `Pill` | 可选中的胶囊按钮，用于视图切换与筛选器；接受 `active` 与 `onClick`。 |
| `PageHeader` | 页面标题（`h1`）、副标题、面包屑、右对齐操作和标签页插槽，标题基线固定。`PageFrame` 用它作页头。 |
| `Tabs` | 基于 react-aria-components 的受控标签页，页面和视图使用胶囊标签，浮层内使用 `variant="line"`：方向键、Home、End、禁用标签页、可选的前置图标与后置计数，以及提供面板的标签页对应的面板。 |
| `FilterChips` | 支持 `single` 或 `multiple` 选择的切换筛选标签，可带图标和计数；单选模式下再按已选标签会清除选择。 |
| `Select` | 基于 react-aria-components 的单选下拉，带弹出列表、键入检索和占位文案。所有文案由调用方提供。 |
| `SearchField` | 带前置图形的搜索输入，按 Enter 提交，按 Escape 清除，仅在有文字时显示清除按钮。 |
| `GlyphPicker` | 用于选择图标、表情或图片的弹出面板：下划线标签页、着色色块、搜索、支持方向键与 Home、End 的 12 列网格、常用表情与肤色。列表的滚轮与触摸滚动在主线程执行，因此快速滚过彩色表情时不会出现空行；较慢的机器只会少显示几帧。图标集、表情分组和文字由调用方提供，保存值也由调用方编码。 |
| `useRowWindow` | 超过 50 行（或指定行数）的列表只绘制窗口附近的行，仍按普通文档流排列，其余用占位高度代替；行在测量、上方新增或内容迟到撑高时阅读位置不动，带焦点、被选中和固定的行保持绘制 |
| `Figure`、`ChangeChip` | `Figure` 以三种尺寸显示一个或多个数字，单位使用弱化文字。`ChangeChip` 用箭头、数值和好坏倾向显示与之前时段相比的变化；`label` 用一句话说明变化。 |
| `Spark` | 已记录数值的小图：每天的数量用柱形，持续的水平用折线，并标出首尾日期。指针和方向键可读取准确数值。少于两个数值时不绘制。 |
| `StatCard`、`StatRow`、`TrayCard` | `StatCard` 包含一个带标签的数字、可选的变化量和一张图，并可打开页面。`StatRow` 将这些卡片并排放置。`TrayCard` 在内嵌正文上方放置标题、提示和操作。卡片宽度不足 560px 时，原本位于数字旁的图会移到数字下方。 |
| `WeekCard`、`weekFigure` | `weekFigure` 按本地日期汇总已记录的事件，并将最近七天与之前七天比较；近期没有记录时不返回任何数据。`WeekCard` 用 `StatCard` 显示该数量及其变化和 `Spark`；`countWriting` 与 `durationWriting` 负责数量的书写。 |
| `SplitBar`、`StrokeMeter`、`RankBars`、`HourGrid` | 显示整体构成的图：分段条、竖线计量、带条形的排名行，以及按小时或按天的方格。名称和数量始终以文字显示在图旁。 |
| `IconTile`、`categoryHueOf`、`hueStyle` | 类别图标背后的彩色圆角方块，取自固定的类别色相；`variant` 选择柔和底色或实色填充。 |
| `ProgressTrack` | 使用数据颜色并带无障碍数值的细进度条；可选标记显示计划预期的进度位置。 |
| `TrendChart`、`trendValueAt` | 随时间记录的进度直线图，可附带刻度、计划、之前时段、预测、事件和日期。指针和方向键可读取准确数值。`trendValueAt` 读取所绘折线在两个点之间的数值。 |
| `localDayOf` | 某一时刻对当前浏览器使用者而言的日历日，以存储日期使用的日序号表示。 |
| `Card` | 带可选标题与标题栏操作的边框容器，三档内边距，无阴影。 |
| `ListRow` | 32px 或 36px 的行，含前置、标题、说明与后置插槽；`actions` 在悬停或焦点位于行内时替换后置内容，触摸指针下常显，且位于行按钮之外。 |
| `TreeRow`、`useTreeKeys` | 32px 的树行，含深度缩进、箭头、图标、标签与说明，供所有树和文件夹列表共用。`useTreeKeys()` 返回容器的 `onKeyDown`：方向键、Home、End，左右键折叠、展开或回到父级，以及按名称前缀的输入跳转。行暴露 `data-tree-*` 属性；`onOpen` 激活行，`onToggle` 激活箭头。 |
| `TaskStatusIcon` | 任务的状态圆标，尺寸由调用方决定；项目页面和数据库行的关联任务共用。 |
| `EmptyState`、`Skeleton`、`SkeletonRows`、`Avatar` | `EmptyState` 是位于所在区域中央、左对齐的一列：线稿（`illustration`）或用于卡片的 `icon`、`title`、说明用途的 `body`、可选的 `hint`（另一种做法及其按键）、一个 `action` 和一个较轻的 `secondary`；页面形式占满页头下方的高度，`compact` 用于面板、对话框或分区；`ErrorState` 是对应的失败视图，带重试；`filtered` 增加一行，说明筛选隐藏的内容并可将其显示；`Skeleton` 保持最终尺寸，在 `SKELETON_DELAY_MS`（300ms）后才绘制，可用 `delayMs` 调整；智能体 `Avatar` 为圆角方形，带 `state` 状态环（`idle`、`thinking`、`working`、`waiting`、`blocked`、`done`）和供调用方传入 SVG 的 `artwork` 插槽。 |
| `kit.AnimeAvatar`、`kit.AgentAvatarPicker` | 选择器按 AV01 至 AV40 排列 40 张分层角色头像。只有几何头像提供主题配色。方向键按显示行移动。动态预览跟随指针，显示 12 种活动表情。静止的头像是一张图片，开始活动时才变为矢量绘制。开启减弱动态效果后保留静止表情。此前保存的原创头像按摘要匹配，重新选择后才会更换。 |
| `kit.AgentAvatar` | 经典智能体头像带底板，底板用头像颜色着色，在所有页面上一致。40 张角色头像没有底板。设置 `holdsAtRest` 后，智能体空闲或等待批准时头像保持静止，状态点仍然脉动。 |
| `SegmentedTabs` | 受控的等宽分段标签，支持滑动指示条及左／右方向键、Home、End 导航。`appearance="line"` 在无填充的标签行中显示下划线。调用方提供文案、标签与面板 id，以及面板内容。 |
| `Tag` | 只读胶囊；`outline` 与 `neutral` 使用平面控件填充，`solid` 使用选中填充，`quiet` 无填充；`success`、`info`、`warning` 在中性文字前加彩色圆点，`danger` 为胶囊着色。 |
| `PathLabel` | 单行文件路径：目录使用弱化颜色，文件名使用主色，悬停可查看完整路径。空间足够时靠左显示；溢出时保留尾部并在左侧渐隐，路径或尺寸变化时更新。 |
| `StateDot` | 10px 槽内的绿色 `done`、琥珀色 `warning`、红色 `error`、中性灰色 `idle` 圆点，以及 tertiary 灰色 14px 旋转 `ongoing` loading，其动画在挂载时以及每次动画重启（如列表重排）时固定到文档时间零点，所以所有可见 loading 同相旋转。它是 `aria-hidden` 的，名称由渲染点提供。 `appearance="step"` 以实心勾表示完成、空心圆表示等待。 |
| `ConnectionIndicator` | 行内连接恢复控件，覆盖断线、重试与已恢复三种状态。 |
| `DisclosureRow` | 24px 紧凑折叠行，标题与内容左右排列。标题行默认使用 tertiary，悬停时使用 secondary；文字与图标继承该颜色，不受能否展开及开合状态影响，调用方可提供功能专属覆盖。语义状态色保持显式指定。收起时悬停预览向下箭头，展开后持续显示向上箭头。`headerAccessory` 将独立操作放在折叠触发区域和流光之外；有此操作时，标题行收窄到内容宽度。使用浅层 prop 比较进行 memo；内容未变时，保持回调与 React 节点 prop 的引用稳定。 |
| `TextShimmer` | 同一道高光从左到右扫过一行的标题、分隔符、摘要与后缀：首次等待 300ms，扫动一秒，再静止 500ms。遮罩覆盖内容宽度，并限制在可见行宽内，相对垂直方向倾斜 15°，峰值区域平坦，两侧柔和渐隐。移动的装饰层始终裁剪在行内，不会扩大可滚动区域。底色继承调用方的颜色，包括悬停变化；主题提供半透明高光。图标和箭头放在 `TextShimmer` 外，只有文字和分隔符参与扫光。字符串子节点沿用稳定的文字接口；嵌套的 `TextShimmer` 共用外层动画。活动期间组合子节点渲染两次，因此不得带副作用或元素 id。分隔符标记 `data-shimmer-decoration`，让填色参与扫光。`DisclosureRow` 将 `contentClassName` 传给文字区域，将 `contentLayoutClassName` 传给内部布局。惰性装饰副本不参与交互、选区和无障碍访问；文字更新保留动画，减少动态效果模式保留静态底色。 |
| `Modal` | 页面遮罩之上的居中对话框。嵌套对话框可通过 `onKeyDownCapture` 在文档级 Escape 处理器之前拦截按键。 色层与弹窗淡入，并遵循减少动态效果偏好。色层不模糊页面。`container` 把色层限制在一个已定位的元素内，窗口其余部分仍可使用；在遮罩层上设置 `--dsw-modal-scrim` 可替换色层颜色。 |
| `RiskConfirmation` | 以显式复选框把关的敏感操作确认。 |
| `Tooltip` | 锚定在克隆子元素上的悬停与键盘聚焦提示；可选的 `delayMs` 控制悬停延迟，`focusDelayMs` 控制键盘聚焦延迟，均默认为 0 毫秒。可通过 `portal` 渲染到外层，避免被容器裁剪，或受祖先层叠上下文限制其 z-index。 |
| `HoverCard`、`HoverCardGroup` | 可阅读、可选带复制按钮的悬停预览；物理列表可选择让卡片共享首次显示等待，并互斥显示。 |
| `ImageLightbox` | 共享图片浮层，支持焦点恢复与 Esc 关闭。 |
| `Toast` | 通知可手动关闭，也会在停留和淡出后自动关闭。关闭不会执行通知中的操作。 |
| `SettingsForm`、`SettingsValueField`、`SettingsSecretField` | 插件设置页的框架与控件：框架以 `labels` 接收文案，只在按钮点击时保存，卸载即丢弃，其命名空间未提供时显示空状态视图；值字段显示暂存文本以及已覆盖标签和重置；密文字段每次为空，请求浏览器不要自动填入已保存的密码，只报告是否已配置。 |
| `SettingsFormModel`、`settingsNumberField`、`settingsTextField` | 这类页面背后基于设置 scope 的暂存编辑模型：草稿先暂存、保存时写入，字段是否被覆盖看用户层是否含有它，未落地的保存保留草稿。 |
| `JsonTree`、`JsonBlock` | 只读 JSON 查看。 |
| `MarkdownText`、`MarkdownDelegateProvider`、`CodeBlock` | 不可信 GFM 与 TeX 数学、owner 委托的 HTTP(S) 导航，以及高亮代码。`CodeBlock` 可通过 `lineNumbers` 开启行号；复制的源码不含行号栏，`contentRef` 则向需要把稳定源码包装节点用作滚动区的 owner 提供该节点。调用方提供自己的语言与复制工具栏时，设置 `showHeader={false}`。 |
| `renderTexToReact` | 为可编辑的行内或独立公式直接渲染 TeX；复用 Markdown 的 KaTeX 解析、错误展示与主题样式。 |
| `relativeTimeFormat` | 按语言和单位长度创建“2 天前”这类说法的格式化函数；中文说法在数字和后面的词之间留一个空格。 |
| `formatReadTime`, `folderNameOfTrimmed` | 显示文件夹列表的读取时间（当天只显示时间，否则显示日期和时间），以及 POSIX 或 Windows 文件夹路径的末段名称。 |
| `UserTextRun`、`ReferenceChip` | 不做解析的行内文本，以及业务已解析的引用标签或激活按钮。 |
| `CommandText` | 可选中的命令或参数文本；仅横向溢出时添加具名的键盘聚焦目标。 |
| `TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock`、`WebBlock` | 与各类工具结果意图对应的 agent 输出卡片。 |
| `FileDiff`、`DiffUnifiedLine`、`DiffSplitLine`、`useDiffHighlights` | 带行号的文件对比（单栏或左右对照），以及只绘制可见部分时使用的单行组件。 |
| `icons/*`、`FishLogo`、`BrandWordmark`、`ProviderMark`、`CliMark`、`ReferenceIconRegular`/`ReferenceIconMedium`、`LinkIconRegular`/`LinkIconMedium` | 字形与品牌标识。思考图标的轨道在 16px 视口内保留内边距。`LinkIconMedium` 用于 14px 的可点击链接分类及已知站点标记；`brandColors` 可启用已安装站点图标的品牌色，中性标记仍使用主题文字色。`ProviderMark` 是账号登录按钮上的 Google、GitHub 或 Apple 标记。`CliMark` 是 Claude Code、Codex 等命令行智能体的标志；用户自行添加的命令显示终端图标。 |
| `CharacterScene` | 问候与引导用的装饰画面：按编号选择头像名册中的角色，可加图标或标志方块与对话气泡，颜色跟随当前主题。`hands` 让角色把手搭在下方边缘，`eyes` 让角色闭上或半睁眼睛，例如在输入密码时。 |
| `CharacterStage` | 带天空的整页画面，中间一张卡片，角色从卡片上沿探出头。步骤切换时卡片高度平滑变化。 |
| `PictureChoice`、`PicturePreview`、`drawPicture` | 选择头像：登录账号的头像、角色、字母，或可移动和缩放的自选图片。`drawPicture` 以小尺寸内嵌图片返回所选头像，选择账号头像时返回 null。 |
| `PermissionIconReadOnlyRegular`/`Medium`、`PermissionIconWorkspaceWriteRegular`/`Medium`、`PermissionIconFullAccessRegular`/`Medium`、`PermissionIconAutoReviewRegular`/`Medium` | 只读、工作区写入、完全访问与自动审查选项使用的权限模式图形。 |
| `PluginArtworkTerminal`/`Loop`/`Subagent`/`Search`/`Default` | 固定配色的 36×36 插件插画；`Terminal` 为插件卡片和侧边栏开始页入口提供浅蓝色提示符。`Default` 用于没有自有插画的插件。def id 按实例生成，同一插画可在一页中安全重复。 |
| `GuideArtworkBrowser`/`Files` | 固定配色的 36×36 浏览器与文件夹插画，用于侧栏引导入口。 |
| `FileTypeIcon`、`classifyFileType`、`fileExtension` | 按类别着色的 28px 文件或文件夹图形，以及它背后共享的不区分大小写文件名映射。代码与配置文件使用细分的全彩技术图形；链接前置图形使用 `LinkIconMedium`，图片内容使用图片预览。 |
| `languageForPath`、`CODE_HIGHLIGHT_EXTENSIONS`、`useCodeHighlighter` | 代码预览与 diff review 共用的惰性逐行 token 高亮。文件名 grammar 选择再导出自 `@moonweaveai/orsus-util-code-language`，即 read 卡片持久化短 id `lang` 提示背后的同一张扩展名表。 |

有四组容易混淆：

- **`Tag` 与 `Pill`。** 11px 胶囊尺寸的只读徽章用 `Tag`；胶囊可选中（`active` 与 `onClick`，视图切换与筛选器就是这样用的），或者必须落在 24px 文本行上时用 `Pill`——`TerminalBlock` 把退出状态渲染成静态 `Pill` 正是后一种情况。这里尺寸和是否可交互同样是判据，两者不可互换。
- **`Pill` 与 `SegmentedControl`。** 一排 `Pill` 是一组彼此独立的 chip——每个各自开关，可以同时激活多个。`SegmentedControl` 是在几种互斥模式中选一，画成带一个指示块的 tablist，并自带 tab 键盘模式（方向键在分段间移动，只有选中项在 Tab 序列里）；模型设置页的新增卡片就用它切换两张表单。
- **`DisclosureRow` 与卡片。** 该行以固定 24px 把标题与内容左右排列。把名称叠在描述之上的卡片是另一种布局，属于功能包——`ui-settings-plugins` 的 `PluginCard` 是先例，并记录了原因。
- **`FoldToggle` 与对外导出面。** 它是包内组件，未导出；输出卡片用它做头尾折叠。

需求确实特殊时，在自己的包里写自己的组件没有问题。不可以的是复制这里已有的控件——而当第二个包需要同一个控件时，它就该住进本包。

### 控件与图标

应用列表、详情和连接对话框通过 `AppMark` 显示同一枚本地图标。它按应用或目录中的 `mark` 选择随包提供的 Simple Icons 标志。没有对应标志时，使用已配置的通用图标或名称首字母。

向 `BrandWordmark` 传入已本地化的 `label`。字标用于装饰；当独立的 slot 提供图标时，设置 `includeMark={false}` 只显示名称。

上面的目录说明每个导出的用途；本节讲 props 本身看不出来的行为。产品图标名称不含画板尺寸，以 `Regular` 表示 1.5px 描边，以 `Medium` 表示 2px 描边；`size` prop 控制渲染尺寸。具名组件让所选线重在导入处可见；描边几何由组件库拥有，而不是由消费方 CSS 覆盖。每个产品、引用、链接与权限图形都会有意保留两种线重导出，即使当前产品只使用其中一种，也让调用方无需再次扩展 API 就能选择强调程度；仅填充的成对图形外观相同。`IconWarningOutlineRegular`/`Medium` 使用圆形；`IconWarningTriangleOutlineRegular`/`Medium` 使用圆角三角形。`FishLogo` 与 `BrandWordmark` 填充品牌 slot。`FileTypeIcon` 渲染传统的 28px spreadsheet、folder、HTML、image、Markdown、generic、PDF、PPT、video 与 Word 图形，并为现有 48 个代码和配置类别使用导入的方形技术图形。该导入只替换图形：资源包中额外的类别不会扩展 `CodeFileType`。`classifyFileType` 按完整文件名、前缀、后缀、可选项目上下文、扩展名的顺序匹配；React 文件名优先于 TypeScript/JavaScript，Angular 后缀优先于基础扩展名，只有传入的项目文件包含带 `flutter:` 的 `pubspec.yaml` 时 Dart 文件才使用 Flutter。Markdown 与 SVG 仍分别使用传统 Markdown 与图片图形。表格映射包括 CSV、TSV、Excel 工作簿与模板、OpenDocument 表格和 Numbers；KEY 映射为幻灯片，RTF/ODT/Pages 映射为文档。`fileExtension` 为相邻元数据 label 暴露同一套 basename 与最终点号解析。传统图形使用实色分类底板、白色标记和半透明白色折角；通用代码图形使用尖括号与斜线，保留原图 1.35px 描边；通用文件使用灰色底板与较深灰色折角。调用方可通过 `--dsw-file-type-icon-color` 覆盖底板颜色。全彩技术图形是明确例外，会保留其内嵌调色板。所有图形都是装饰性的，不自带 label。`LinkIconMedium` 是可点击产物链接的前置图形——地球、文件夹、代码、图片、文档或纸张，`url` 链接的 `href` 指向已知站点时则改用该站点自己的标记——转写内容常引用的开发者站点（GitHub、GitLab、npm、PyPI、Stack Overflow、MDN、Wikipedia、Hacker News、YouTube、X、Bilibili、知乎、掘金、CSDN），以及主流搜索、视频、社交、购物与参考资料站点（Google、百度、DuckDuckGo、TikTok、Netflix、Spotify、Facebook、Instagram、Reddit、Telegram、WhatsApp、微信、QQ、微博、淘宝、速卖通、eBay、Quora、V2EX、Apple）——`classifyLinkPath` 把共享文件类型折叠进原有六类词汇。`ConnectionIndicator` 可渲染警告色的断联操作（常驻重试图形指明重试动作，断联文案由持有方提供）、与文案使用相同警告色的共享 ongoing loading 加一至三个点以独立于 retry 时序的 500ms 节奏推进的连接中状态，或成功色的恢复状态。点击任一警告状态都会请求立即重连；没有任何悬停交互会改变文案。药丸出现时淡入、卸载前淡出 150ms，宽度随当前 label 自适应。它的持有方提供可见性、恢复驻留时间、本地化 label 与立即重连回调；该原语不使用原生 title tooltip。`useAnchoredPosition` 与 `useAnchoredMaxHeight` 让浮动面板与底部锚定浮层始终钳制在视口内并跟随锚点；锚定浮层与 portal 模式的 `Menu` 在框架发布的顶部占用量上增加 20px，原生全屏时保留 20px，普通浏览器中沿用自身的最小边距。`HoverCard` 通过指针离开宽限期让采用 portal 的预览在跨过锚点间隙时仍可触及，并可通过 `copyText` prop 提供复制按钮。其 `preview` 变体使用 anchor 或 `widthAnchorRef` 元素的宽度减去 48px，左右各内缩 24px，并在视口内放置于行的上方或下方。浮层避开框架顶部保留区，高度最多 420px，会跟随内容及 anchor 尺寸变化；Escape 或通过鼠标和键盘激活锚点可将其关闭。整个浮层的淡入和淡出各持续 100ms；关闭中的浮层停止接收指针输入，淡出后卸载。在淡出期间移回锚点可恢复显示。减少动态效果偏好会禁用过渡动画。只有启用复制时才必须提供复制标签。`HoverCard` 与嵌套的操作提示独立显示；使用 `Tooltip.portal` 将小气泡置于卡片上层。可见的嵌套 `Tooltip` 只隐藏外层 tooltip，不隐藏悬停卡片。`Toast` 使用调用方的 `holdMs` 同时控制淡出延迟与停留加淡出的总时长。`holdMs` 未变时，父组件重渲染不会重启该生命周期；完成时调用最新回调，完全淡出的操作不能接收输入。新的组件 key 会重新开始横幅周期。`rankByName` 是 `/` 菜单命令源与 skill（技能）源共享的候选排序器：查询必须是名字的不区分大小写的有序子序列；前缀命中排最前，其次按对齐分数，再按来源顺序。 portal 模式的 `Menu` 列表会在拖动和 CSS 变换期间跟随锚点，并在关闭时停止跟踪。`Menu.autoFocus` 聚焦首个启用项，支持上下方向键与 Home/End 导航，并在 Escape 时聚焦 anchor 内的第一个按钮；操作菜单可显式启用。

`Tooltip` 在悬停或键盘聚焦时读取锚点位置，再根据 `ResizeObserver` 提供的边框盒尺寸调整气泡。首次定位前气泡保持隐藏；横向移入视口留白，仅在另一侧容得下时上下翻转。标签尺寸与视口变化复用锚点坐标；定位不会同步测量气泡，也不会触发 React 渲染。 信息按钮可显式启用 `openOnClick`，点击后保持同一个气泡供阅读，并将内容关联为锚点的无障碍描述；再次点击、Escape、Tab 或外部 pointerdown 会关闭。普通操作按钮的 tooltip 仍在点击时关闭。

<a id="rendering-agent-output"></a>

`HoverCardGroup` 为一个已挂载的物理列表持有私有状态。设置 `grouped` 的 `HoverCard` 共享首张实际显示卡片的等待：在同一次指针交互中，后续卡片立即替换当前卡片。列表与其当前活动的 portal 卡片构成一次指针交互：指针可进入卡片阅读或复制，再返回其他列表项并立即替换卡片。指针离开两者后，共享等待在活动卡片通过原有指针宽限及关闭生命周期关闭时重置；分组不另设计时器。列表没有活动卡片时，指针离开便立即重置等待。指针位于列表外时，通过键盘聚焦打开行内卡片不会让下一次指针进入跳过等待。互斥显示也包括正在淡出的预览：普通预览关闭保留淡出，但分组内替换会立即移除前一张卡片。未设置 `grouped` 的卡片保持独立。

产品图标在稳定的 `Icon<Glyph>Regular` 与 `Icon<Glyph>Medium` 名称之后渲染 Lucide 图形。同一套描边随图形缩放：在 24 单位网格上 `Regular` 宽 1.5 单位，`Medium` 宽 2 单位，因此 16px 的 `Regular` 图标线宽为 1px；控件内用 `size={16}`，工具栏用 `size={20}`。每个图形的默认尺寸沿用替换前的值，现有调用点位置不变。导入为具名导入，打包结果只包含用到的图形。实心状态图形（`Pin`、`Like`、`Dislike`、`Stop`、`TriangleRight`）用 `currentColor` 填充；`CloseCircleFill` 与 `CheckCircleFill` 映射为轮廓圆形图形，因为实心圆盘会遮住其中的符号。`IconTreeCorner` 保留手绘折角，因为 Lucide 没有不带箭头的折角连接线；权限、引用、链接和文件类型图标保留各自的图形以及 1px 与 1.3px 描边。映射如下：

| 图标 | Lucide 图形 | 默认尺寸（px） |
|---|---|---|
| `IconNewChatOutline` | `SquarePen` | 16 |
| `IconSearchOutline` | `Search` | 16 |
| `IconGlobeOutline` | `Globe` | 14 |
| `IconMonitorOutline` | `Monitor` | 16 |
| `IconLaptopOutline` | `Laptop` | 16 |
| `IconCloudOutline` | `Cloud` | 16 |
| `IconSettingsOutline` | `Settings` | 16 |
| `IconPanelLeftOutline` | `PanelLeft` | 16 |
| `IconPanelRightOpenOutline` | `PanelRightOpen` | 16 |
| `IconEllipsisOutline` | `Ellipsis` | 16 |
| `IconPlusOutline` | `Plus` | 16 |
| `IconCheckOutline` | `Check` | 16 |
| `IconBranchOutline` | `GitBranch` | 16 |
| `IconChevronDownOutline` | `ChevronDown` | 14 |
| `IconChevronLeftOutline` | `ChevronLeft` | 14 |
| `IconChevronRightOutline` | `ChevronRight` | 14 |
| `IconTriangleRightFill` | `Play` (filled) | 14 |
| `IconChevronUpOutline` | `ChevronUp` | 14 |
| `IconCloseOutline` | `X` | 16 |
| `IconCloseFill` | `X` | 14 |
| `IconCloseCircleFill` | `CircleX` | 16 |
| `IconCopyOutline` | `Copy` | 16 |
| `IconRefreshOutline` | `RefreshCw` | 16 |
| `IconLikeOutline` | `ThumbsUp` | 16 |
| `IconLikeFill` | `ThumbsUp` (filled) | 16 |
| `IconDislikeOutline` | `ThumbsDown` | 16 |
| `IconDislikeFill` | `ThumbsDown` (filled) | 16 |
| `IconShareOutline` | `Share2` | 16 |
| `IconDeliverDoc` | `FileOutput` | 16 |
| `IconEditOutline` | `Pencil` | 16 |
| `IconThinkOutline` | `Atom` | 16 |
| `IconAgentPresetOutline` | `Bot` | 16 |
| `IconBrowseOutline` | `AppWindow` | 16 |
| `IconContextInjectionOutline` | `FileInput` | 16 |
| `IconLinkOutline` | `Link` | 16 |
| `IconRightOutline` | `ArrowRight` | 16 |
| `IconRightUpOutline` | `ArrowUpRight` | 16 |
| `IconEnhanceOutline` | `WandSparkles` | 16 |
| `IconTrashOutline` | `Trash2` | 16 |
| `IconWarningOutline` | `CircleAlert` | 16 |
| `IconCheckCircleFill` | `CircleCheck` | 16 |
| `IconWarningTriangleOutline` | `TriangleAlert` | 16 |
| `IconUserOutline` | `User` | 16 |
| `IconUsersOutline` | `Users` | 16 |
| `IconPaperPlaneOutline` | `Send` | 14 |
| `IconStopFill` | `Square` (filled) | 16 |
| `IconPaperclipOutline` | `Paperclip` | 16 |
| `IconLoadingOutline` | `LoaderCircle` | 16 |
| `IconDownloadOutline` | `Download` | 16 |
| `IconPlayOutline` | `Play` | 16 |
| `IconWifiOffOutline` | `WifiOff` | 16 |
| `IconFileSearchOutline` | `FileSearch` | 14 |
| `IconTerminalOutline` | `SquareTerminal` | 14 |
| `IconPauseOutline` | `Pause` | 16 |
| `IconFullscreenOutline` | `Maximize` | 16 |
| `IconCodeOutline` | `Code` | 16 |
| `IconCordisPluginOutline` | `Puzzle` | 14 |
| `IconApiOutline` | `Webhook` | 14 |
| `IconPersonalizationOutline` | `SlidersHorizontal` | 16 |
| `IconMentionOutline` | `AtSign` | 14 |
| `IconDocumentOutline` | `FileText` | 14 |
| `IconPullRequestOutline` | `GitPullRequest` | 14 |
| `IconAgentQuestionOutline` | `MessageCircleQuestion` | 14 |
| `IconDecisionOutline` | `Scale` | 14 |
| `IconBanOutline` | `Ban` | 14 |
| `IconProjectAddOutline` | `FolderPlus` | 16 |
| `IconFolderOpenOutline` | `FolderOpen` | 16 |
| `IconFolderOpen` | `FolderOpen` | 16 |
| `IconFolderClose` | `Folder` | 16 |
| `IconLightOutline` | `Sun` | 16 |
| `IconDarkOutline` | `Moon` | 16 |
| `IconFollowsystemOutline` | `Monitor` | 16 |
| `IconDataOutline` | `ChartColumn` | 16 |
| `IconDatabaseOutline` | `Database` | 16 |
| `IconClockOutline` | `Clock` | 16 |
| `IconHistoryOutline` | `History` | 16 |
| `IconGaugeOutline` | `Gauge` | 16 |
| `IconSendOutline` | `SendHorizontal` | 14 |
| `IconQueueOutline` | `ListOrdered` | 14 |
| `IconChecklistOutline` | `ListChecks` | 14 |
| `IconHomeOutline` | `House` | 16 |
| `IconInboxOutline` | `Inbox` | 16 |
| `IconMessagesOutline` | `MessagesSquare` | 16 |
| `IconFolderKanbanOutline` | `FolderKanban` | 16 |
| `IconCalendarOutline` | `CalendarDays` | 16 |
| `IconNetworkOutline` | `Network` | 16 |
| `IconListFilterOutline` | `ListFilter` | 16 |
| `IconBookOpenOutline` | `BookOpen` | 16 |
| `IconArrowLeftOutline` | `ArrowLeft` | 16 |
| `IconListPenOutline` | `NotebookPen` | 16 |
| `IconGoalOutline` | `Target` | 16 |
| `IconMemoryOutline` | `Brain` | 16 |
| `IconModelOutline` | `Cpu` | 16 |
| `IconClusterOutline` | `Waypoints` | 16 |
| `IconAutomationOutline` | `Zap` | 16 |
| `IconMinusOutline` | `Minus` | 16 |
| `IconArrowUpOutline` | `ArrowUp` | 16 |
| `IconWrenchOutline` | `Wrench` | 16 |
| `IconBugOutline` | `Bug` | 16 |
| `IconTestTubeOutline` | `TestTube` | 16 |
| `IconEyeOutline` | `Eye` | 16 |
| `IconEyeOffOutline` | `EyeOff` | 16 |
| `IconCrossCircleOutline` | `CircleX` | 16 |
| `IconShieldCrossOutline` | `ShieldX` | 16 |
| `IconAppearanceOutline` | `Palette` | 16 |
| `IconLanguageOutline` | `Languages` | 16 |
| `IconNotificationOutline` | `Bell` | 16 |
| `IconKeyboardOutline` | `Keyboard` | 16 |
| `IconSparkle` | `Sparkles` | 16 |
| `IconInspectOutline` | `ScanSearch` | 12 |
| `IconSkillOutline` | `BookOpenText` | 16 |
| `IconQuestionOutline` | `CircleHelp` | 14 |
| `IconInfoOutline` | `Info` | 14 |
| `IconPluginPinwheelOutline` | `Fan` | 16 |
| `IconAlarmClockOutline` | `AlarmClock` | 16 |
| `IconArchiveOutline` | `Archive` | 20 |
| `IconWrapLinesOutline` | `WrapText` | 16 |
| `IconNowrapFill` | `AlignLeft` | 16 |
| `IconWrapFill` | `WrapText` | 16 |
| `IconCompareSplitOutline` | `Columns2` | 16 |
| `IconPlanOutline` | `ClipboardList` | 14 |
| `IconCompactOutline` | `FoldVertical` | 16 |
| `IconShieldOutline` | `Shield` | 16 |
| `IconLockOutline` | `Lock` | 16 |
| `IconFolderGitOutline` | `FolderGit2` | 16 |
| `IconGitCompareOutline` | `GitCompare` | 16 |
| `IconCheckCircleOutline` | `CircleCheck` | 16 |
| `IconUnarchiveOutline` | `ArchiveRestore` | 20 |
| `IconPinOutline` | `Pin` | 16 |
| `IconPinFill` | `Pin` (filled) | 16 |
| `IconFlatListOutline` | `List` | 16 |
| `IconWorkspaceTreeOutline` | `ListTree` | 16 |
| `IconChevronsUpDownOutline` | `ChevronsUpDown` | 16 |
| `IconArchiveOffOutline` | `ArchiveX` | 16 |
| `IconArchiveCheckOutline` | `PackageCheck` | 16 |
| `IconSlidersTwoOutline` | `Settings2` | 16 |
| `IconMicrophoneOutline` | `Mic` | 16 |
| `IconTreeCorner` | 手绘折角（无 Lucide 对应图形） | 10 |

`isComposingKey` 让按键处理器识别属于输入法的 Enter 或 Escape。`useUnmountSave` 保存那些未触发失焦就关闭的失焦保存输入框。`toSpreadsheetText` 与 `fromSpreadsheetText` 防止 CSV 文本单元格被当作公式执行，并可还原原文。Lab 编辑器的块菜单第一项是“在下方插入”。

### 渲染 agent 输出

仅含片段的 Markdown 链接交给可选的 `openInternalLink` 委托。返回 true 表示接管跳转；否则浏览器保留普通片段行为。委托负责目标校验与授权。

最近的 `MarkdownDelegateProvider` 提供可选的 `openExternalLink` 和 `openFile` 导航回调。嵌套 Provider 替换外层能力，回调变化无需重新构建 Markdown 即可到达已渲染链接。其 `openFile` 使本地 Markdown 链接在落定后可点击。绝对路径和工作区相对路径支持百分号转义以及 `#L24` / `#L24-L30` 片段；范围定位到起始行。文件名中的字面 `?` 和 `#` 必须百分号编码。悬停提示使用解码后的路径，并在标签为空时提供可访问名称。回调接收解码后的路径和可选行号，渲染器保留标签并显示文件图标。不传回调时，本地链接仍为文本。URL 协议、查询串、不支持的片段及格式错误的目标不会传给文件打开器。

`MarkdownText` 渲染不可信的 GFM 与 TeX 公式、阻止不安全的链接与图片，并可把已解析的文件提及转换为显式控件。外层 `MarkdownDelegateProvider` 会接收普通点击产生的已净化 HTTP(S) URL；带修饰键的点击和 Provider 外的链接保留原生外部 anchor 行为。当 owner 传入 `pathImages` 词表时，本地媒体路径的图片目标只在落定渲染阶段重写为可展示 URL（与 file mentions 相同的流式门）；不传词表时本地目标保持惰性 alt 文本。重写后的图片支持 HTTP(S)、data、blob 及桌面端 `orsus-app://app/api/file` 路由；正文直接书写的桌面端 URL 仍保持惰性。加载或解码失败后，图片替换为作者的 alt 文本；alt 为空时显示原始目标路径；`fileImages` 还提供本地化的失败提示前缀。图片源变化后可重新加载。回复流式输出时，它冻结已完成的块、按已完成行推进顶层未闭合 fence，并从保存的 Shiki grammar state 为该 fence 增量高亮。已完成的 token 行进入固定大小的 React 分组，后续分片只 reconcile 正在增长的分组；最终全量解析解决跨文档语法时，未变化的 fence 会保留该 DOM。`TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock` 与 `WebBlock` 把对应的工具结果意图渲染为带复制控件、溢出处理及适用时 ANSI 处理的卡片。`JsonTree` 与 `JsonBlock` 以只读方式检查 JSON 值；`UserTextRun` 渲染不做解析的文本，`ReferenceChip` 渲染业务已解析的标签。显式传入 `onActivate` 后，胶囊成为可由键盘操作的按钮；重复指针点击和已有文本选区不触发激活，键盘激活仍然可用。标签继承所属容器的换行规则。识别和 JSON 变换由 [ui-conversation](../ui-conversation/README.zh.md#sent-user-text) 负责。

`MarkdownText` 默认为 `variant="body"`。次级内容使用 `variant="compact"`：其 13px 字号与 20px 行高跟随内容字号设置，各级标题保持同一字号并使用 600 字重，段落与列表采用更紧凑的间距。正文、链接和代码均保持 tertiary 颜色，以点状下划线区分链接。代码标题栏随代码块滚动。表格和公式仍然启用，使用周围文字的字号，并在可用宽度内横向滚动。两个变体共享解析器与流式缓存。

`CodeBlock.toolbarLabels` 启用共享代码卡片的标题栏和间距。`ReadBlock` 与 `DiffBlock` 使用相同的标题栏：tertiary 色的语言名称与文件名、secondary 色的复制与换行图标，以及悬停或键盘聚焦时的提示。语言缺失或不受支持时显示调用方提供的本地化代码块标题；混合语言的 Diff 也使用该标题。代码卡片共用字体和内容内边距；在两种主题下，标题栏和正文都使用相同背景。读取卡片的行号栏容纳返回窗口中的最大行号，Diff 底色覆盖完整可滚动行。换行按钮保留固定的无障碍名称，以 `aria-pressed` 表达状态；提示文本说明下一步操作。换行设置仅属于当前挂载的卡片，不改变复制的文本；代码围栏默认换行，读取和差异卡片则在启用换行前保留源码列位置。紧凑 Markdown 共用此工具栏、间距和代码字体排版，同时保留单色文本。源码预览传入 `toolbarLabels` 后，可用 `wrap` 跟随所属视图的换行设置，仅显示语言和复制图标；所属视图的 CSS 保留源码布局。

`DiffBlock` 按行比较新旧内容。它显示实际增删行及两侧最多三行中性上下文，用 `⋯` 分隔远距离改动，工具摘要的统计不计入共享上下文。卡片在差异正文后结束。若一个片段需要超过 256 次行新增或删除，则停止精确比较；该片段按完整新旧内容显示和统计为粗粒度替换，包含共享行。复制包含完整显示 diff 及其前缀。末尾换行视为行终止符；仅末尾换行不同不会显示为改动。

`JsonTree` 把折叠字符串限制为 `collapsedStringLines` 行（默认三行）。展开后显示原始文本、保留同级逗号，并限制在窗口与外层滚动容器内；尺寸变化和祖先滚动事件会更新此限制。行复制反馈独立于 JSON 值渲染更新；尚未完成的剪贴板写入不会更新另一行或已卸载的树。

`ImageLightbox` 是共享原图浮层，支持焦点恢复与 Esc 关闭。与 `Modal` 相同，其遮罩不覆盖 Windows 顶栏，关闭按钮位于顶栏下方 20px。包内缩略图渲染器由调用方提供加载及失败文案。`HoverCard.inline` 使文件链接保持在文本流内，并使用共享菜单材质、键盘可见焦点，并在锚点上方或下方定位而不遮挡锚点。即使焦点位于其他位置，Esc 也会关闭已打开的缩略图；后续 Esc 按键继续传给 owner。`MarkdownDelegateProvider.fileImages` 提供已解码路径解析器与完整图片文案：消息落定后的图片链接支持悬停预览，独立图片支持点击放大。仅包含图片的链接保留单一导航目标。解析器仅恢复完整、未转义、独立成段且带明确图片扩展名的含裸空格本地图片引用；代码与有歧义的目标保持原文。

### 本地化文案

这些原子组件无法读取应用 locale，因此每段面向用户的文案都必须通过 label prop 提供。`HoverCard`、`TerminalBlock`、`JsonTree`、`CodeBlock`、`MarkdownText`、`JsonBlock`、`ConnectionIndicator`、`Modal`、`DiffBlock`、`ReadBlock`、`SearchBlock` 与 `WebBlock` 接收完整的本地化 label。本包不拥有语言回退；遗漏会导致类型检查失败，各功能会把带类型的 `t` 席位映射到 primitive 的 label 接口。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`PageFrame` 是页面布局的唯一规范：所有页面左对齐于同一 x，水平内边距相同（`--dsx-page-pad`），由 `PageHeader` 标题行提供唯一的顶部偏移，因此各页标题处于同一基线。`content` 与 `wide` 预设只限制右边缘；阅读型页面起点仍然相同，不居中。页面应采用它，而不是自行设置内边距、外边距或居中。`PageFrame` 在响应式内容列上方显示本地化标题、操作和页签；行宽不足时操作换到标题下方。内容与宽版预设的正文宽度上限分别为 720 和 1120 px。默认密度下，`Button` 的小、中、大三档高度分别为 28、32 和 40 px。强调按钮跟随个人强调色。菜单与卡片遵循[共享圆角规则](../../../docs/web-styling.zh.md#corner-radii-and-settings-cards)；功能样式保留控件几何。

`Menu.listClassName` 独立控制菜单卡片样式，不影响入口容器，也适用于 portal 模式。前置图标使用 `--dsw-alias-menu-icon` 文本色；破坏性操作图标保留错误色。

`Menu` 将卡片材质交给 `MenuSurface`，自定义菜单也使用该组件。`MenuSurface` 转发 div 属性和 ref，采用透明填充及模糊，`compact` 使用较小圆角。默认相对定位使材质层限制在容器内；调用方的类可以设置 fixed 或 absolute 定位。macOS 上，不接收交互的底层通过 CSS 锚点跟随卡片，并随卡片卸载；该底层要求 Web 外壳隔离 body 的层叠上下文。功能类控制布局和层级，组件负责材质和外圆角（[菜单规则](../../../docs/web-styling.zh.md#component-rules)）。 模态遮罩保留黑色半透明填充，不模糊背景。

`MenuGroup` 渲染以本地化标题命名的 `role="group"` 区段，标题 id 由各实例独立持有。自定义菜单与列表框共用其标题字体、间距和吸顶定位。标题原位透明；只有 `data-stuck` 才启用主题在浅／深色模式下的 94% 不透明分组标题填充。`data-platform="darwin"` 以外的标题使用 `--dsw-radius-md` 圆角；外围菜单保留半透明材质。

将 `MenuGroup` 区段渲染为无内边距、无边框的滚动容器的直接子节点后，在普通 effect 中调用 `observeStickyMenuGroups(viewport)`。原生交叉观察与滚动区尺寸观察异步更新背景，不同步读取布局，也不注册滚动监听器。标题保持透明，直到观察结果确认分组跨过滚动区顶部；吸顶定位由 CSS 负责。

分组成员在初始化时确定。分组变化后（包括筛选）重新观察前必须清理，卸载时也必须清理。清理会断开观察器、忽略排队回调并清除受管理标题的 `data-stuck` 属性。没有直接分组的滚动区不会创建观察器。缺少 `IntersectionObserver` 或 `ResizeObserver` 时，标题仍通过 CSS 吸顶，但保持透明。

<details>
<summary>实现细节——点击展开</summary>

本包只做一件事：提供零 cordis、零 slot 知识、仅经 `--dsw-*` token 设置样式的纯 React 原子组件，而所有功能专属的关注点（locale、会话数据、组合）都留在拼装它们的插件中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 原子组件公开导出 |
| [`src/markdown/`](src/markdown/) | Markdown 与数学公式流水线：micromark 解析、KaTeX 排版、增量流式渲染器、`CodeBlock`/`JsonBlock` |
| [`src/TerminalBlock.tsx`](src/TerminalBlock.tsx) | ANSI 转义解析（`anser`）与终端卡片渲染 |
| [`src/ReadBlock.tsx`](src/ReadBlock.tsx) / [`src/DiffBlock.tsx`](src/DiffBlock.tsx) | 读取与差异卡片 |
| [`src/SearchBlock.tsx`](src/SearchBlock.tsx) / [`src/WebBlock.tsx`](src/WebBlock.tsx) | 搜索与网页检索卡片 |
| [`src/icons/`](src/icons/) | 与尺寸无关的 `Regular` 和 `Medium` 产品图标组件 |
| [`src/code-highlighting.ts`](src/code-highlighting.ts) | 共享的文件名 grammar 选择与惰性逐行高亮 |
| [`src/input-modality.ts`](src/input-modality.ts) | 全文档输入模态，发布到 `<html>` |
| [`src/plugin-artwork.tsx`](src/plugin-artwork.tsx) | 固定配色插件插画，SVG def id 按实例生成 |
| [`src/useAnchoredPosition.ts`](src/useAnchoredPosition.ts) / [`src/useAnchoredMaxHeight.ts`](src/useAnchoredMaxHeight.ts) | 浮动面板与浮层几何钩子 |
| [`src/row-window.ts`](src/row-window.ts) | 按普通文档流对长列表做窗口化 |
| [`src/settings-form/`](src/settings-form/) | 设置页套件：基于设置 scope 的暂存表单模型、值字段与密文字段、表单框架 |

<a id="input-modality"></a>
### 输入模态

[`input-modality.ts`](src/input-modality.ts) 为 tooltip 跟踪输入，并在 `<html>` 上发布 `data-input-modality`，供[主题焦点样式](../ui-theme/README.zh.md#understand-the-implementation)使用。`pointerModality()` 在指针输入后为 true，在任意按键后为 false，包括 IME（输入法）组合输入按键；`Tooltip` 据此决定聚焦时是否可以显示气泡。首次输入之前没有该属性。按下指针发布 `pointer`；非组合输入的导航键（Tab、方向键、Home/End、PageUp/PageDown）发布 `keyboard`。打字、快捷键，以及由弹窗、菜单或按键处理移动的焦点都不改变该值，因此以这些方式获得焦点的控件不显示焦点环。监听器与文档同寿命；从 Node 导入时不安装监听器。

### 流式 Markdown

回复流式输出期间，`MarkdownText` 增量解析：除末尾两个块外全部冻结为缓存的 React 元素，每个分片只重新解析其后的源文本尾部，因此每分片的工作量跟随尾部而非整个回复。末尾的顶层未闭合 fence 会保留已解析的 code node，只把最后一个已完成行与当前未完成行交给同一套 GFM grammar；闭合 fence 或有歧义的解析会回到普通尾部路径。高亮同样从保存的 Shiki grammar state 续接，并只发布新完成行与可变尾部。`CodeBlock` 把已完成行封入固定大小的 React 分组、复用更早的分组，并在代码与语言未变化时跨定稿保留整棵高亮树。定稿时的全量解析仍会解析跨过冻结边界的引用。

### 几何与溢出

输出卡片共享同一套几何模型：`white-space: pre` 并横向滚动，让按列对齐的内容保持对齐；超过 `maxLines`（默认 16）时折叠为头部切片加尾部切片，由展开按钮控制，长正文不会撑高卡片。`TerminalBlock` 通过 `CommandText` 让每条原始命令行可选中并横向滚动；提示符和状态保持固定。状态点始终对齐命令的第一个视觉行，包括命令自动折行时。只有横向溢出的文本以具名 group 进入 Tab 顺序，名称使用 owner 的本地化 `commandLine(line)` 标签。能完整显示的文本（包括 Jobs 中已换行的命令）不会添加 Tab 停靠点。尺寸、文本与字体变化会更新可聚焦状态，不改变滚动位置。`TerminalBlock` 把 ANSI 解析为 React span，并带逐行列缓冲处理光标移动，遵循行内擦除、制表位与字符宽度。宿主可按表层选择退出共享几何：把 `--dsl-terminal-command-whitespace` / `--dsl-terminal-line-whitespace` 重绑为 `pre-wrap` 让命令与输出完整换行且不横向滚动；`maxLines: Infinity` 为改用 `--dsl-terminal-output-max-height` 限高滚动的宿主禁用折叠；`copyText` 覆盖复制载荷（并让控件在任何输出出现之前就保持渲染）；`runStateDot: false` 在外围行已携带同一状态时省去状态点，并经 `--dsl-terminal-gutter` 收回其落区。`background` 默认为 false，透传调用的后台标志。后台调用的 `running` 表示启动调用进度：Start 显示该指示，回执使 `running` 变为 false，命令保持静态且不显示状态点或辅助标签。后台调用不显示输出、空输出提示、退出状态 pill 或默认输出 Copy 控件，显式 `copyText` 覆盖仍可使用。横幅分割线跟随渲染出的正文：正在流式输出的 running 卡片像已结束卡片一样把命令与文本分隔开。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面说明这些原子组件在客户端技术栈与设计系统中的位置。

- [ui-renderer](../ui-renderer/README.zh.md)——挂载组装后应用并绑定 slot 数据的 React 渲染器。
- [ui-tool](../ui-tool/README.zh.md)——拼装这些输出卡片的工具调用展示层。
- [ui-conversation](../ui-conversation/README.zh.md)——渲染 Markdown 回复与工具卡片的聊天界面。
- [ui-theme](../ui-theme/README.zh.md)——这些原子组件样式所依赖的 `--dsw-*` token 体系。
- [Web 样式](../../../docs/web-styling.zh.md)——Web 客户端组件的权威样式规则。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明原子组件在边缘情况下的行为；它们是当前包约束，不是组件路线图。

- **Diff 搜索有上限，输入处理仍为线性**：编辑距离上限使大量改动的片段采用粗粒度替换，不再精确对齐。规范化、回退行及复制内容仍随输入大小增长；高度限制只约束可见行数，不限制这些分配。
- **已知站点标记是固定列表**：只有列名的主机解析为自己的标记，其余外部主机仍使用地球；要识别任意站点需要通过网络抓取它的图标。
- **流式期间跨边界引用解析被推迟**：定义落在增量冻结边界另一侧的引用式链接或脚注，在回复流式输出期间渲染为字面文本；定稿时的全量解析会将其解析。
- **长高亮 fence 会保留完整 token DOM**：流式路径避免重新解析、重新 tokenize 和 reconcile 已完成前缀，但不会丢弃旧颜色或虚拟化 token span。因此最终 DOM 数量仍随 fence 的 token 数增长；嵌套／容器内 fence 与病态的单个超长行仍走通用尾部路径。
- **超长行不着色**：所有高亮界面中，长度达到 1,000 个 UTF-16 单元的源码行渲染为一段纯文本，因为 TextMate 扫描成本随行长超线性增长，单个生成行否则会阻塞页面数秒。语法状态会跳过该行，因此在该行开始或结束的注释、模板字符串会使后续行着色错误。高亮仍在渲染期间同步执行，因此数千个普通行的文件仍按比例增加开销。
- **鱼形标志是重新绘制的近似版本**：它来自字体字形，而本地设计数据无法导出其矢量几何；在获得精确导出路径前，使用手工重建版本代替。
- **`Pill` 与 `Input` 没有设计来源**：两个原子组件均自行定义；与其相似的侧边栏搜索字段和视图标签条由消费方组合，不是这些原子组件。
- **`StateDot` 没有 `Active` 变体**：支持的状态为 done、warning、ongoing、error 和 idle。
- **面向用户的文案必须由渲染点提供**：这些原子组件是 zero-Cordis 的，拿不到 `ctx.locale`；各功能必须通过原子组件的带类型 prop 提供完整本地化 label（见[决策](../../../.agents/notes/implemented/architecture/2026-08-23-locale-owned-client-ui-copy.zh.md)）。
- **`TerminalBlock` 不是终端模拟器**：它渲染已结束或仍在运行的命令输出，而不是交互式会话：SGR 颜色、回车、退格、行内擦除、制表位与字符宽度会被遵循；绝对光标定位、清屏与备用屏幕序列会被剥离。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
