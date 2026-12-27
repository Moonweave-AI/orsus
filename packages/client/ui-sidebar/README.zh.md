---
description: "orsus Web 客户端的侧边栏外壳插件：品牌行、New Session 操作、折叠控件、可感知滚动的区域席位与底部固定的 Settings 席位。"
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-sidebar

[English](README.md) | 中文

桌面端产品事件使用可选的[产品埋点服务](../product-analytics/README.zh.md)，不包含普通 Web 交互。

## 概述

在侧边栏切换 Space、搜索或新建会话，并浏览页面、文件和会话。可单独折叠导航组，也可收起整个侧栏以腾出空间。从侧边栏底部的账号菜单打开设置。桌面端账号行右侧的图标可打开全屏控制。圆点表示控制会话正在进行。智能体操作电脑期间，展开的侧边栏底部会显示当前阶段、最新操作（区分截图与查看屏幕）与最新思考；点击即可调回全屏控制栏，也可在此停止会话。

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

可选的 `sidebar.space.switcher` 席位显示当前 Space 和切换菜单。命令面板在 `sidebar.command` 放置**搜索或跳转**入口。旁边的加号新建会话。`sidebar.actions` 在导航之后放置全局操作。侧边栏隐藏时，开关旁的搜索按钮打开与 `Cmd/Ctrl+K` 相同的搜索，名称与快捷键提示一致，二者由 `uiWorkspace.searchEntry` 提供。在侧边栏显示页面或文件时请求搜索，会切回会话列表并由该列表打开搜索（`uiWorkspace.searchRequested`）。

面板导航之后依次显示 Space、文件和会话。Space 和文件区域填入 `sidebar.navigation`，会话浏览器填入 `sidebar.workspaces`，账号菜单填入 `sidebar.settings`。 最近填入会话浏览器之后的单例席位 `sidebar.recent`，“开始使用”胶囊填入账号页脚上方的单例席位 `sidebar.onboarding`。收藏同样填充 `sidebar.navigation`：收藏会固定当前面板并列出已固定的面板，最近列出最近打开的面板并提供清除操作。两个列表属于成员本人，作为成员偏好保存，所有设备显示同一份；浏览器存储只保留一份副本用于首屏和没有成员偏好的 Host，首次加载时会把仅存在于浏览器的列表发送给尚无列表的 Host。面板导航固定在顶部，这些分区在其下方滚动，收件箱是唯一的通知入口。收起为窄栏时，分区切换器变为每个分区一个按钮，点击后展开侧栏并显示该分区。

### Space 标识与新建会话

未安装 Space 切换器时，展开的侧栏显示品牌标记与名称。在 Web 和 Windows 桌面端，也可点击备用品牌标记新建会话。完整的本地构建显示 `version[-commit][-dirty]`。新建会话依次使用操作指定的工作区、当前会话的工作区或最近活跃的工作区。没有工作区时打开空白的新建会话页面。纯图标控件在提示和 `aria-keyshortcuts` 中提供当前生效的快捷键。

### 全局面板入口

插件在 root 作用域的 `sidebar.panellist` list 中注册图标组件，提供 `id`、可选 `order`，以及字符串或 locale-aware 的 `label`。同一个 id 寻址布局中 root 作用域 `main` keyed slot 的组件；选择不存在的主面板条目会抛错，并保留当前选中态。标签提供普通可见文字、无障碍名称和折叠提示。每一行通过 `usePanelInfo` 读取自己的选中态；DOM 焦点移到搜索框或目录选择器时，显示的面板及其列表项选中态不变。没有注册项时，列表及其间距均不渲染。产品随附的组合不注册示例面板。可选的 `sidebar.panel.badge` 贡献使用同一个面板 id，在有待处理事项时渲染一个计数。计数作为该行的无障碍描述，折叠后显示为圆点。

注册了面包屑路径的页面显示其层级。从侧栏打开另一个面板会清除没有此类路径的面板所保留的历史；选择当前条目则保留该历史。可在页面中使用快捷键参考列出的固定 `g` 组合打开已安装的面板。

### 两级导航

打开消息或更多后，二级导航取代空间选择器、快捷操作、主导航和分区页签，底部账号行仍可用。返回时恢复原分区及滚动位置。新建会话按钮只显示操作名称，不附加工作区名称或路径。页面可通过 `sidebarNavigation.openView` 重新打开列表并保留当前对话。侧栏仅在收起时展开。

首页、收件箱、消息和项目与任务在注册后直接显示于侧栏。**更多**列出组织与智能体、自动化、自定义及其他已注册面板。目标和日历是项目与任务中的页签。其独立面板仍可通过命令面板、键盘快捷键和 URL 片段打开。

窄窗口把侧边栏显示为导航抽屉：Web 宽度小于 860px、桌面宽度小于 1024px 时。抽屉关闭时，框架 `shell.leading` 座中的侧边栏按钮负责打开它。按 Esc、点击遮罩或选择面板会关闭抽屉，焦点回到打开抽屉的按钮。

### 折叠行为

侧栏及会话头部的开关从命令目录读取当前有效快捷键，用于悬停、键盘聚焦提示和 `aria-keyshortcuts`。未绑定的命令只显示操作名称。

侧栏收起时，顶部展开按钮承载可选、不可交互的 `sidebar.toggle.badge` slot。占用方提供状态和提示内容，不增加操作，也不改变按钮的导航行为。侧栏隐藏时，框架 `shell.leading` 位置上用于重新打开侧栏的按钮以同样条件承载 `shell.leading.badge` slot。

实时收起时，展开内容在当前宽度淡出，上方控件共用同一段透明度渐变，并向左平移进入 56px 轨道，由布局的栏滑动结束整段动画。页面初始即为收起状态时会静态渲染轨道；减少动态效果模式会禁用两段过渡。固定在底部的 `sidebar.settings` 控件共用相同的透明度渐变时序，但不发生横向位移。

在 Windows Electron 中，`html[data-windows-titlebar]` 将两种状态下的侧栏开关固定在顶栏左上角，仅在展开态与新建会话按钮左边缘对齐。展开态品牌位于顶栏下方、新建会话按钮上方，按钮与搜索并排。收起后，品牌和侧栏内容隐藏，新建会话按钮排在侧栏开关与 Desktop 菜单之间。侧栏在收起态将根元素的 `--dsw-windows-menu-start` 设为 84px；Desktop preload 使用它将菜单放在新建会话之后，展开态默认为 48px。顶栏图标按钮采用紧凑控件圆角的 28px 控件，图标为居中 16px，并从窗口拖拽区域中排除。侧栏开关与新建会话的悬停提示在顶栏下方展开，Desktop 菜单文字不会盖住它们；占用 `sidebar.toggle.badge` 的控件自行决定气泡展开方向。侧边栏收起时，标题栏上还会放置搜索按钮，菜单起点随之移到 116px。

### macOS 桌面

在 `html[data-platform='darwin']`（仅由桌面 preload 设置）下，展开的侧边栏列顶部有一条 52px 的顶部条：避开 hiddenInset 红绿灯并承载收起按钮；顶部条与其下的 logo 行各自打上 `data-window-drag`，于是每行自己的盒子就是窗口的拖拽区（唯一的 darwin drag 规则由 ui-web base.css 声明），因此品牌 wordmark 在 macOS 上不再是 New Session 快捷入口——快捷按钮可新建会话；收起时整列隐藏而非保留轨道。本包向框架的 `shell.leading` 窗口 chrome 座（ui-layout）注册 `HeaderLeadingControls`——打开侧边栏与 New Session 两个控件，由框架仅在列隐藏时挂载于红绿灯旁，覆盖所有主面板。[Desktop 参考](../../../apps/desktop/README.zh.md)负责窗口集成。

<a id="scrollbars"></a>
### 滚动条

面板导航、Space、文件和会话共用一个滚动区域。顶部控件和账号菜单固定在原处。滚动条槽位始终保留，指针离开侧栏后滚动条继续显示两秒。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

外壳是纯组合：`SidebarRootComponentProps` 组合布局 owner share、全局 `useSessions` 与 `useWorkspaces` 钩子、已声明的品牌、`sidebar.workspaces`、`sidebar.navigation` 与 `sidebar.settings` 子 slot，以及注入的导航回调。面板入口及其可选标题使用相同的组合方式。面板元数据由列表注册和 locale 变化派生；选中态属于布局存储。

### slot 纪律

声明感知的 `slots.inject()` 让替换包无论先于还是后于侧边栏激活都能生效。页脚承载 `sidebar.settings` 席位：侧边栏只渲染固定在底部的布局 slot，并共享其栏状态（`wide`）。`/client` 导出接口只包含插件主体（`apply`/`inject`）及约定类型；SidebarRoot、行组件与树派生仍由 slot 注册封装在包内。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖填充外壳席位的各个界面与组合模型。

- [ui-workspace](../ui-workspace/README.zh.md)——渲染到 `sidebar.workspaces` 的 Workspace 与 Session 浏览器。
- [ui-settings](../ui-settings/README.zh.md)——在 `sidebar.settings` 注册触发行与设置面板的设置领域底座。
- [ui-layout](../ui-layout/README.zh.md)——折叠所使用轨道与栏状态的布局 owner。
- [ui-theme](../ui-theme/README.zh.md)——外壳所重新绑定的滚动条 token 间接层。
- [slot 系统标准](../../../.agents/notes/implemented/architecture/2026-07-22-slot-type-chain-implementation.zh.md)——席位背后的组合模型。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义外壳拥有什么、其占位方拥有什么；它们是当前包约束。

- **Session 状态点渲染由 ui-workspace 持有**：本外壳没有可用的 done/error 通知数据源。
- **Workspace 浏览行为由组合持有**：分组、排序、搜索与行状态都属于 ui-workspace，不属于此外壳。
- **「New task completed」未读标记是本地查看状态**：完成时间 > 上次查看时间这一事实永远不会到达宿主。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
