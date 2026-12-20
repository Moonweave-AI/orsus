---
description: "Web GUI 的外壳布局：三栏 AppFrame（右栏作为贴边面板的轨道）、面板几何服务与主题呈现；供窗口外壳的使用者与维护者阅读。"
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-layout

[English](README.md) | 中文

## 概述

本包提供 Web GUI 的三栏 AppFrame、左右栏宽度与 `ctx.layout` 呈现控制。右栏先让步以保护中栏空间，全屏由占用方呈现，框架保留宽屏底层轨道。主题呈现器负责配色、别名 token、字号、字体列表与 document 元数据；布局状态在刷新后重置。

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

Mod+反斜杠（Web 为 Mod+Alt+反斜杠）通过与控件共用的布局操作切换左侧栏。模态弹窗打开时此快捷键不可用；终端输入优先。右侧栏用 Mod+Shift+反斜杠拆分窗格。

根注册跟随会话控制器和 UI 作用域适配器的生命周期，在任一提供方不可用前撤销，并在替代提供方就绪后重新注册。本插件在 root slot 中组合侧边栏、以细分隔线与其分开的扁平中央面板和右栏。侧边栏宽度为 248～420px，默认为 256px。宽屏 Web 窗口收起侧栏时保留 56px 控制栏。窗口宽度低于 1024px 时，侧栏在内容面板上以抽屉打开。宽度为 760px 或更小时，底部标签栏取代顶部栏，内容面板占满可用宽度。打开右侧面板会关闭已打开的抽屉。右侧面板默认使用侧栏之外宽度的 36%，范围为 360～520px。拖动设定的像素宽度偏好在关闭面板或调整窗口尺寸后保留，实际显示宽度最多为框架的 70%。为给中栏保留 400px，框架先将右侧面板缩减至 300px，再报告空间不足，使占用方将其关闭，最后才进一步压缩中栏。拖动没有过渡延迟；右侧手柄在关闭或全屏时不显示。

全局面板占据 root 作用域的 `main` keyed slot；`conversation` 是为会话界面保留的 key。`ctx.layout.selectPanel(id)` 选中已注册面板，`null` 则选中会话界面，但不改变当前会话。Plugins 页面是默认组合中的一个全局面板。root 作用域的 `shell.notice` 列表在当前中央面板上方显示可选提示。根作用域的单例席位 `shell.topbar.root` 在面包屑路径之前显示 Space 层级。根作用域的 `shell.topbar` 列表在选中非会话的主面板时，于顶栏右端放置安静的图标按钮；没有面包屑路径的页面也会得到一个空顶栏，使按钮不会覆盖页面标题。面包屑来源会丢弃 id 为 `group` 或以 `:group` 结尾的层级，因此每条路径都从页面本身开始。

root 作用域的单一 `shell.bottom` slot 横跨三列下方的整行。占用方控制自身高度与显隐；三列按该高度缩短，空内容不预留空间。切换主面板时保留底部组件。列宽拖拽手柄止于底部内容上方，`shell.overlay` 仍覆盖整个框架。默认组合不占用此 slot。

<a id="breadcrumbs"></a>
### 层级面包屑

面板所有者通过 `ctx.breadcrumbs.register(panelId, source)` 为其主面板注册路径；`null` 指会话界面。请将该调用包在 `ctx.effect()` 中。source 是由 `{ id, label, select? }` 组成的可观察列表，由所有者依据当前选择推导，从导航分组一直到正在显示的实体。带 `select` 的项呈现为按钮；不带的项（例如分组）是纯文本，最后一项始终不可点击。`select` 被拒绝时保留当前页面，并在路径旁显示失败提示。同一面板注册第二个来源会抛错。所选面板的路径非空时，层级路径取代上下文导航路径；否则框架显示导航路径。

<a id="side-peek"></a>
### 侧边预览

`ctx.sidePeek` 在当前面板之上预览一个实体，不挂载第二个主面板。所有者通过 `register(kind, { crumbs, expand })` 声明带品牌类型的 `PeekKind`，并以相同的 key 向 `shell.peek` keyed slot 贡献内容；内容接收带品牌类型的 `id`。两者缺一时 `open({ kind, id })` 抛错；目标不在栈顶时才压入。`back()` 弹出一项，`expand()` 先执行所有者的整页命令再关闭；命令被拒绝时预览保持打开并提示失败，即使该命令已经发起过导航。页头以纯文本显示所有者的路径，栈中多于一项时提供返回。关闭按钮、Escape、遮罩、`selectPanel` 与 `beginNavigation` 会关闭整个栈。

预览内容中渲染的 `Sheet` 覆盖该内容区域，而不是再打开一个对话框，并优先接收 Escape。预览在替换或移除内容之前，会按从新到旧的顺序请求由该内容打开的各个最外层对话框关闭，每个对话框先询问嵌套在其中的对话框；只要有一个保持打开，`open`、`back` 与 `close` 就返回 false，且一切不变。连接重置保留整个栈：以同一身份重连后也会触发它，而本包收不到身份变更信号，因此各内容自行负责刷新或撤下其数据。某个类型的定义或内容被移除时，其栈内条目一并丢弃。

<a id="right-panel"></a>
### 唯一的右侧面板

`ctx.rightPanel.claim(kind, requestClose)` 最多接纳一个预览、抽屉或停靠面板。系统先请求当前持有者关闭；它拒绝或抛错时，claim 返回 undefined，新的发起方不得打开。claim 成功时返回释放函数。侧边预览与框架中渲染的每个顶层 `Sheet` 都经由该协调器申请；嵌套抽屉归属其父级。抽屉通过同步刷新 React 来关闭，因此应在事件处理器或微任务中调用 `claim` 与 `sidePeek.open`，不要在渲染或 effect 中调用。

上下文导航路径记录各面板已完成的选择。面板关闭当前目标后可以移除对应的路径。「返回」和上级路径按钮通过该目标所属的插件重新打开原位置。恢复失败时保留当前面板与路径。路径保存在当前客户端连接中，连接重置时清空。对话框与抽屉的路径显示来源页面和已打开的弹层。默认页头中的最后一级路径即当前弹层的标题。点击返回会按从上到下的顺序关闭中间的弹层，遇到拒绝关闭的弹层时停止。返回当前来源时保留该页面的选择。

面板确认两个目标代表同一次设置时，可以替换当前面包屑。替换时提供预期的当前标识，以便在期间发生其他导航时保留其面包屑。

<a id="window-chrome-seat"></a>
### 窗口 chrome 座

在 macOS 桌面（`html[data-platform='darwin']`，仅由桌面 preload 设置）下，收起的侧边栏整列隐藏而非保留控制栏，框架在左上角挂载 root 作用域的单一 `shell.leading` 座——位于 hiddenInset 红绿灯旁，覆盖所有主面板；ui-sidebar 以重新打开与 New Session 控件占据该座。座挂载期间框架发布 `--dsw-frame-leading-clearance`：窗口 chrome 占据的行内带宽，自框架左边缘起量；内容抵达左上角的主面板以它做内边距，避免落在红绿灯或控件之下。框架还始终在根元素上发布 `--dsw-frame-top-clearance`（48px）：窗口顶带之下的固定下沉量；主面板中的入口型页面（插件管理器等类似页面，非对话）以它做顶部内边距。框架自己不声明任何 darwin drag：每个 chrome 行给自身打上 `data-window-drag`，ui-web base.css 把该标记变成唯一那条 darwin drag 规则，于是行自己的盒子就是窗口的可拖几何——行的空白段可拖，控件保持可点。框架仅剩的那条 drag 规则属于 Windows 标题栏行。

Windows Electron 的 `data-windows-titlebar` 标记在所有列上方预留顶栏高度，并移除收起后的侧栏轨道。扁平的内容面板位于顶栏下方。框架发布 `--dsw-windows-content-radius` 和 `--dsw-windows-sidebar-width`，供 ui-sidebar-right 的全屏圆角及侧栏避让使用。普通 Web 文档不会获得该标记；macOS 保留其独立布局。

根元素通过 `--dsw-frame-top-clearance` 发布顶栏占用量（macOS 为 48px，Windows 为标题栏高度），通过 `--dsw-frame-overlay-top` 为弹窗和菜单再留出 20px。原生全屏时浮层起点降为 20px；弹窗仍保留自身 24px 的最小边距。`--dsw-frame-chrome-top` 让模态遮罩不绘制 Windows 顶栏区域，全屏时归零。覆盖整个视口的模态层仍阻挡背景点击。普通浏览器文档不发布这些原生变量。手机宽度下，框架通过 `--dsw-frame-navigation-inset` 给内部浮层留出底部标签栏的空间。

Host 连接断开或正在恢复时，中央面板显示连接横幅。通过横幅操作可以立即重试连接。当前面板保持挂载，连接恢复时横幅消失。

框架与右上角控件的尺寸变化通知在每个动画帧内合并测量。页面内容更新不会重新测量右上角控件；插入或移除该元素才安排新测量。卸载时取消待执行帧并断开两个观察器。

### 主题呈现

呈现器消费解析后的主题快照，并投影到 document：`html { color-scheme }` 驱动原生 UA 控件，依据当前配色方案设置 `body[data-ds-dark-theme]`，把主题的别名 token、`--dsw-content-font-size`、`--dsw-code-font-size`、`--dsw-terminal-font-size` 以及每个非空的字体列表变量（`--dsw-font-family-text`、`--dsw-font-family-code-user`、`--dsw-font-family-terminal`）设为 body 上的内联变量，并持有一个 `<meta name="theme-color">`，其内容随计算后的 body 背景色更新。对呈现器执行 dispose（资源释放）时，它会连同其他全局写入一起移除自己的元数据节点。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`selectPanel(id)` 在改变选中态前检查实时 `main` 注册表；缺失的 key 会抛错并保留当前面板。`beginNavigation()` 为异步 UI 导航返回 abort signal。后续调用、有效面板选择（包括重复选择）或布局释放会中止该 signal，但不取消底层会话创建。消费方在提交导航或搬移草稿前检查 signal。

一次注册声明框架的子 slot，并绑定 `ctx.layout` 的 `selectPanel`、`toggleSidebar`、`openRightbar(track, fullscreen)` 与 `closeRightbar`。同一个 root 存储把 `panelInfo` 选中态与 `layoutInfo` 测量、宽度偏好、呈现报告分开。`ctx.layout.panelInfo` 与标准 `usePanelInfo` hook 共用同一个选中态来源；AppFrame 订阅引用稳定的布局对象。`rightbar` owner 提供实际 `width`、`viewportWidth`，以及表示能否以普通模式呈现的 `canShow`；占用方在空间不足时执行确定性的收起，变宽不自行重新展开。全屏隐藏宽度手柄，但不自行释放占用方要求保留的轨道。AppFrame 保持各列容器挂载。右栏的 root 控制器仅在选中会话界面时，经 `SessionProvider` 渲染 `rightbar.session`；内容卸载时的报告释放轨道。独立的标题组件仅在会话界面可见时使用所选会话标题，以构建配置的产品标题或本地化 `common.brand.localBuild` 为回退值；语言变化会更新该回退值。主题呈现器是第二个 effect：从解析后的快照做纯 DOM 写入——初始状态经 getter 读取一次，此后仅事件驱动，不经过 React。它先应用调色板、字号、字体列表与 token 变量，再把渲染出的背景测量为唯一的颜色依据。全屏呈现禁用网格和手柄过渡；占用方完全覆盖框架后才报告新的列布局。退出全屏时，框架先保持无过渡并安装目标布局：关闭移除右轨道，恢复保留右轨道。后续普通几何操作恢复正常过渡。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当布局面不够用时阅读以下页面。它们从框架进入它所渲染的栏与它所呈现的主题。

- [ui-sidebar](../ui-sidebar/README.zh.md)——占据 `sidebar` 栏及其座位。
- [ui-conversation](../ui-conversation/README.zh.md)——占据 `main` 中的 `conversation` key。
- [ui-sidebar-right](../ui-sidebar-right/README.zh.md)——以每会话一个停靠面占据 `rightbar` 栏。
- [ui-theme](../ui-theme/README.zh.md)——呈现器消费其解析快照的主题 seam。
- [Web 客户端架构](../../../docs/subsystems/web-client.zh.md)——浏览器插件行如何加载并注册槽位。

-----

<a id="model-experience"></a>
## 模型体验

无。布局外壳管理浏览器查看状态；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制界定了当前布局行为。它们是当前包约束，不是通用窗口管理器对比或任务积压。

- **面板几何是瞬时状态**——重新加载会恢复侧栏默认值并隐藏右侧面板；拖动设置的宽度是整个框架共用的一份偏好，而非每个会话各自的属性。
- **极窄窗口**——右侧面板关闭后，中栏仍可能小于 400px。
- **历史导航路径仍然保留**——没有面包屑来源的面板以及所有对话框页头仍使用 `ctx.navigationTrail`。
- **轨道与面板仅在动画期间沿同一条曲线运动**——离散开合时框架设置 `data-animating`，其轨道过渡和占用方的滑入读取同一组时长与缓动变量；占用方若自用一套，挤压时面板边缘就会与会话界面的边缘脱开。拖拽和即时呈现切换不带过渡，因此该曲线不覆盖它们。
- **挤压重排期间无滚动锚定**——布局变化可能移动读者的视口。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
