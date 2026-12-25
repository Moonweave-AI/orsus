---
description: "orsus Web 客户端的主题、字号与字体设置：--dsw-* token 样式表、ThemeRuntime 状态、「通用」设置行与插件前引导。"
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-theme

[English](README.md) | 中文

## 概述

`orsus-client-ui-theme` 让 Web GUI 用户在设置中选择 `light`、`dark` 或 `system`，并分别设置正文、代码与终端的字体和字号。每个已认证浏览器都把这些值存入 `ui-theme` 设置命名空间，本地提供方默认将其持久化到 `$ORSUS_HOME/cordis.patch.yml`。插件通过 `prefers-color-scheme` 解析 `system` 并发布不可变的 `ThemeSnapshot`；ui-layout 把每份快照应用到文档。本包还提供 `--dsw-*` token 样式表，并注入同步引导，使所选调色板、字号与字体在外壳加载前生效。第三方主题可通过 `ctx.theme` 注册别名 token 覆盖。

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

用户从设置（「通用」分区）的各行中切换配色方案、字号与字体；在每个已认证浏览器中，这些选择都会跨重启持久化。功能插件通过 `ctx.theme` 消费当前快照，并在 CSS 中读取 `--dsw-*` token；它们不自行管理主题状态。

### 外观与字号

外观还提供紧凑、默认、舒适三档列表密度，以及个人强调色：紫色、青色、绿色、琥珀、玫红，或“跟随主题”（内置明暗主题为靛蓝；保存为 `accent: indigo`，沿用当前主题自身的强调色）。密度以默认高度为基准，将导航和支持密度的列表行高增减一个 4 px 步长。所选强调色会在所有配色中为强调元素、链接、焦点和信息按钮底色着色：内置浅色与深色使用样式表中的值，生成主题和自定义主题则按自身表面重新拟合，对比度至少 4.5:1。这些选项和主题共用宿主设置，并在外壳挂载前生效。

存在成员外观时，该页面还写入由 Host 保存的值：强调色、三种界面字体旁的文字字体列表（`textFontFamily`，优先于界面字体；选择界面字体会清空它）、代码字号，以及终端字体与字号。Desktop 的字号快捷键与这些控件显示同一数值。只读 Host 上这些控件不可用，写入被拒时页面给出提示，“重置外观”会将它们恢复默认。“外观”显示主题和密度选项、强调色、当前正文字体与字号，并提供预览。正文字体可在 Inter、系统界面字体、衬线体和自定义字体栈之间切换。“更多字体设置”展开代码与终端偏好。回退设置弹窗使用紧凑的正文字号步进器，初始折叠字体行。正文字号选择器接受 10 至 22 px 的整数，默认值为 14 px。它以相同增量调整会话标题与基础文本，包括用户气泡与 composer 草稿；流内行的标题、摘要与表格跟随比正文低一档的字号，小号文本保持固定字号。代码步进器（10–16 px，默认 11）设置代码块字号；行内代码保持大 1 px，工具输出的小号变体使用相同字号。终端步进器（10–20 px，默认 13）设置侧栏终端的单元格字号；修改后保留 shell 与输出，并重新适配网格。每次通过的变更都经 Host settings API 写入。连续快速变更按操作顺序携带命名空间 revision 串行写入，最新写入被拒时重新加载持久值。

Desktop 的固定快捷键 `Cmd`/`Ctrl` + `+`（或 `=`）和 `Cmd`/`Ctrl` + `-` 同时将正文、代码与终端字号增减 1 px，各自沿用其取值范围。每次实际按下按键，通过一次设置操作保存变化字段；正文字号（12–18 px）属于成员的外观，因此改为保存在成员偏好中；长按不会连续调整字号。这些操作显示在快捷键参考中，可在主文档的对话框和文本输入框内使用，但会让已消费输入的本地控件先处理；终端输入保留自身的按键处理。Web 保留浏览器的缩放快捷键。

### 字体

三行分别独立设置正文字体（界面与会话正文）、代码字体（代码块、行内代码及其他使用 `--dsw-font-family-code` 的文本）与侧栏终端字体。每个输入框接受逗号分隔的字体名，失焦或按 Enter 时提交；清空输入框即恢复内置字体栈。服务会规范化每个列表：去掉引号、反斜杠、尖括号与控制字符，并给 CSS 通用字体族以外的名称加双引号，然后存入 `textFontFamily`、`codeFontFamily` 或 `terminalFontFamily`。用户列表排在该类内置字体栈之前，因此本机缺少的字体会回退到默认字体。输入框接受任何已安装字体的名称，但不枚举本地字体。

### 注册主题

组合可以通过 `ctx.theme` 注册带别名 token 覆盖的第三方主题 id；覆盖层按注册顺序折入活动快照的 token 中。移除其中一个绝不会覆盖最后一个持久化的内置偏好。第三方主题 id 仍是进程内扩展，不会跨越内置 settings schema。

### 插件前调色板

当主机组合包含 HTTP 服务器时，宿主侧会把已注册的 `ui-theme` 设置或 schema 默认值嵌入每份 index 响应。head CSS 会在任何脚本运行前选择文档画布的配色方案，其中 `system` 偏好使用 `prefers-color-scheme` 查询；随后，body 脚本会在加载页面和应用脚本之前设置 `body[data-ds-dark-theme]`、`--dsw-content-font-size`、`--dsw-code-font-size`、`--dsw-terminal-font-size` 以及每个非空的字体列表变量（`--dsw-font-family-text`、`--dsw-font-family-code-user`、`--dsw-font-family-terminal`），因此首帧绘制就采用所选调色板与正文、代码字号，`ThemeRuntime` 也从已保存的字号与字体开始，不会先渲染默认值。成员自己的外观要到登录后才可知，因此浏览器会把上次应用的外观保存在 `localStorage`（`orsus.member-appearance.v1`）中：body 脚本用其中的颜色模式代替主机偏好，客户端在插件启动时应用完整外观，随后由主机的应答取代。尚未保存任何内容的成员以 `ui-theme` 设置中的颜色模式、行密度、正文字号（限 12 至 18px）和代码字体为起点。主机不提供成员偏好时，该条目会被移除；存储被阻止或损坏时，沿用主机设置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

公共菜单通过 `MenuSurface` 共享不透明的浮起层填充 `--dsw-menu-surface-fill`，平台代码须保留这些 token 值。菜单吸顶分组标题可使用 `--dsw-alias-menu-group-header-fill`，其浅／深色填充均为 94% 不透明度，独立于菜单材质。其他浮层使用 `--dsw-specific-menu`，即同一不透明填充。源码约束见[样式参考](../../../docs/web-styling.zh.md#component-rules)。 模态遮罩保留黑色半透明填充，不模糊背景。

<details>
<summary>实现细节——点击展开</summary>

服务拥有主题、字号与字体状态并发布快照。ui-layout 展示转换器应用这些快照，token 样式表则拥有颜色与会话文本尺度。

### 样式表

`base.css` 持有按用途命名的圆角别名、文字角色、字体 token 与设置卡片材质别名。`--dsw-font-family-text-default` 与 `--dsw-font-family-code-default` 在 `:root` 上保存内置字体栈；在 `body` 上，`--dsw-font-family` 与 `--dsw-font-family-code` 把 `--dsw-font-family-text` 与 `--dsw-font-family-code-user` 排在这些字体栈之前，未设置的列表解析为内置字体栈（重复一次，字体匹配会忽略重复项）。材质别名在 `body` 上随当前色板解析。组件圆角选择遵循 [Web 样式参考](../../../docs/web-styling.zh.md#corner-radii-and-settings-cards)。`tokens.css` 还定义状态角色 `--dsw-danger-*`、`--dsw-success-*` 和 `--dsw-warn-*`，两种主题下各有 `-fg`、`-bg`、`-border` 成员（`-fg` 文字色在每个表面角色上都满足 4.5:1），以及别名用户所选代码字体的 `--dsw-font-family-code`。

`tokens.css` 是规范 token 样式表；新代码只读取其中的 `--dsw-*` 名称。间距为 4px 网格上的 `--dsw-space-1`…`16`。字号为 `--dsw-font-size-11`/`12`/`13`/`14`/`15`/`16`/`20`（另有展示字号 `24`、`28` 与 `32`），字重为 `--dsw-font-weight-regular`/`medium`/`semibold`（400/500/600），行高为 `--dsw-leading-<字号>`，中文下需要多 2px 的标题使用 `--dsw-leading-heading`；`base.css` 将它们组合为 `--dsw-type-caption`、`-label`、`-body`、`-prose`、`-heading`、`-title`、`-record`、`-display`、`-mono` 与 `-kpi` 字体简写。圆角为 `--dsw-radius-4`/`6`/`8`/`12`/`16`/`full`，所有作为整体按压的控件使用 `--dsw-radius-control`；结构线为 `--dsw-border-width`（1px）。控件高度为 `--dsw-control-h-xs`/`sm`/`md`/`lg`（默认密度下 24/28/32/36，由 `md` 派生）；使用粗指针时，四者都变为 `--dsw-control-h-touch`（44px）。动效为 `--dsw-dur-color`（100ms）、`--dsw-dur-move-fast`/`move`/`move-slow`（150/200/250ms）、`--dsw-dur-menu-enter`/`-exit`（140/90ms）、`--dsw-ease-out`、`--dsw-ease-standard` 与 `--dsw-press-scale`（0.97）；`prefers-reduced-motion` 把所有时长设为 1ms，并取消位移与按下缩放。颜色是少数几个色相在固定明度上的色阶：[`theme-spec.ts`](src/theme-spec.ts) 为 13 个预设和自定义主题从底色与强调色计算每个角色，`tokens.css` 保存其在明暗主题下的输出。每个底色都配有对比度不低于 4.5:1 的文字色（[颜色角色](../../../docs/web-styling.zh.md#color-roles)）。组件读取角色 token `--dsw-bg-chrome`/`canvas`/`surface`/`raised`/`sunken`/`inset`/`elevated`、`--dsw-text-1`/`2`/`3`、`--dsw-state-*` 与 `--dsw-border-subtle`/`default`/`strong`，三级文字角色在两种主题的每个表面上都保持 4.5:1。阴影只用于浮层：`--dsw-shadow-menu`、`-popover`、`-dialog` 与 `-toast`；卡片和面板使用边框。

共享入场动画（`dsw-enter`、`dsw-enter-menu` 及 `.dsw-enter` 类）从 `--dsw-enter-opacity-from`（0.7）开始，绝不从透明度 0 开始，因此窗口在后台、动画时钟暂停时内容仍然可见。ui-theme 的 token 测试会拒绝任何从透明度 0 开始的共享入场关键帧，并列出各包中仍然如此的关键帧。

所有 `--dsx-*`、`--ds-*`、`--dsw-alias-*`、`--dsw-static-*` 与按尺寸命名的 `--dsw-radius-*` 名称都是转发到这些 token 的遗留别名，现有使用方无需改动；新代码与迁移后的代码使用规范名称。静态中性色阶解析到 `--dsw-gray-*`，并对两种主题只声明一次。

`src/styles/` 下有八张样式表，由 ui-theme 的动态客户端 entry 依次导入：`tokens.css`、`base.css`、`design-platform.css`、`focus.css`、`onboarding.css`、`scrollbar.css`、`gradient-shadow-text.css` 与 `shiki.css`。客户端 bundle 将其编译并注入为插件持有的全局样式，因此卸载与 HMR（热模块替换）会随 ui-theme 一同移除。`scrollbar.css` 消费 `--dsw-alias-scrollbar-*` token，必须排在声明这些 token 的 `design-platform.css` 之后。状态标记使用各自的语义状态 token。`--dsw-alias-bg-document-selection` 在两种主题中均使用 40% 不透明度的 blue-500，供保留文档原色的选区使用。`design-platform.css` 还负责代码差异底色的别名及其静态透明度色阶，以及文件对比所用的 `--dsw-alias-file-diff-*` 代码区、行号区和标记配色；`shiki.css` 负责语法颜色。

[`focus.css`](src/styles/focus.css) 提供 `:focus-visible` 兜底：通过 `var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))` 声明焦点环颜色，并通过 `--dsw-focus-ring-width` 声明标准宽度，但不声明轮廓样式——因此禁用轮廓的控件仍然不绘制，而没有自有焦点环的控件保持标准几何，而不是落到 Chromium 的 `auto 1px`。主题将该颜色解析为当前色板的强调文字色。组件轮廓与焦点环阴影使用同一颜色表达式，包括后代和伪元素上的环。`--dsw-focus-ring-width`（2px）是标准宽度；密集表格与工具栏可以保留 1px，offset 仍由组件决定。

只有存在 `html[data-input-modality='keyboard']` 时才绘制焦点环；其他情况下 `--dsw-focus-ring-color` 为透明。后代与伪元素继承该值；规则不清除 `box-shadow`，因此 elevation 阴影与选中态边框独立于焦点环可见性。匹配 `:read-write` 的文本控件在两种模态下都用中性的 `--dsw-border-strong` 作为焦点线。按钮自身不画边线：安静的按钮和胶囊使用 `--dsw-control-fill` 及其悬停、按下两级。[输入模态](../ui-primitives/README.zh.md#input-modality)决定何时恢复键盘焦点样式；它不移动 DOM 焦点。

菜单图标使用 `--dsw-alias-menu-icon`，即次级文字色。

`base.css` 仅抑制[基础控件焦点工具](../ui-primitives/README.zh.md)通过 `data-orsus-automatic-focus` 标记的聚焦元素外轮廓线；正常键盘焦点样式、边框、阴影及错误状态保持不变。

系统提示使用 `--dsw-alias-toast-bg` 和 `--dsw-alias-toast-label`，在各调用方之间统一背景与文字颜色。文档预览配对使用 `--dsw-alias-bg-document-preview` 与 `--dsw-alias-label-document-preview`，使底色与状态文字遵循相同主题。Tooltip 键帽使用 `--dsw-alias-tooltip-key-bg`，由各主题的 tooltip 背景派生稍浅的填充。分段控件以 `--dsw-thumb` 绘制已选分段，在两种主题下都比轨道更亮。

`--dsw-alias-label-shimmer` 为共享文字扫光提供叠加色：36% alpha 的主文字色。`--dsw-alias-label-deep-diving` 使活动文本使用智能体文字色。

`--dsw-alias-turn-trigger-*` token 使轮次触发通知在常态使用悬停底色，在悬停时使用选中底色。

`brand-font.css` 导出 Orsus Display（字重 400、500 和 600）以及本地 Montserrat Light、Regular 和 Medium 字体（正体、字重 300、400 和 500），`lib/styles/` 同时提供 `orsus-display-*.woff2`、`montserrat-light.woff2`、`montserrat-regular.woff2`、`montserrat-medium.woff2` 及 Montserrat 的 SIL Open Font License。Desktop 将同一份样式表、字体和许可证打包，用于欢迎页品牌文字的离线显示；普通界面保留系统字体栈。

`gradient-shadow-text.css` 从 `--dsw-content-font-size` 派生 `--dsw-content-font-delta`，并以该增量移动 Markdown 标题与基础文本阶梯。它同时派生低一档变量 `--dsw-content-font-size-secondary`（设置 ≤14 时为设置值 −1，>14 时为设置值 −2；默认设置下为 13 px）及配套的 `--dsw-content-font-delta-secondary`，供表格变体与比正文低一档的流内行使用。紧凑的小号文本变体保持固定字号。代码变体（`--dsw-font-markdown-code`、`-code-block`、`-code-block-small`）按 `--dsw-code-font-delta`（`--dsw-code-font-size` 与 11 px 之差）调整字号与行高。阶梯之外，用户气泡与 composer 草稿直接读取正文字号变量对，流内行的标题及摘要读取低一档变量对。该表还持有阴影阶（`--dsw-shadow-lv*`）、半透明菜单使用的 `--dsw-menu-backdrop-filter` 与 elevation token：`--dsw-elevation-stroke` 经可重绑的 `--dsw-elevation-stroke-color` 画 1px（`--dsw-border-width`）描边，`--dsw-elevation-panel`/`--dsw-elevation-prominent`/`--dsw-elevation-soft`（composer 专用的更大模糊、更低透明度档）在描边之上叠两层极淡柔光，因此高层级表面设 `border: 0`，不会产生占布局的轮廓；派生 token 逐元素重声明，使表面对描边色的重绑真实生效。绘制 `--dsw-specific-menu` 的高层级表面还会应用 `backdrop-filter: var(--dsw-menu-backdrop-filter)`（[样式参考](../../../docs/web-styling.zh.md#component-rules)）。 深色菜单使用不透明度为 45% 的灰色底与 `border-l3` 描边；浅色菜单保留 `border-l1` 描边。

`brand-font.css` 引用随包提供的 `montserrat-regular.woff2` / `montserrat-light.woff2` / `montserrat-medium.woff2`，其中包含 Montserrat Regular、Light 和 Medium 字体，SIL Open Font License 与样式表和 WOFF2 一同随包保存在 `lib/styles/`。`--dsw-font-family-brand` 为品牌文字先选择 Orsus Display，再选择 Montserrat，普通界面仍使用系统字体栈。源文件来自 Google Fonts 的 Montserrat 发布。Web 入口导入包的 `./brand-font.css` 导出，由 Vite 输出并解析字体资源，Web 构建也包含其许可。Web 应用（包括 Desktop 引导）可离线加载字体；原生凭证欢迎页保留系统字体。

`onboarding.css` 管理引导强调色、紫、品牌紫和金的渐变停点，以及卡片、复选框和次要操作的浅色与暗黑配色。卡片阴影的偏移与模糊尺寸由业务组件管理。

### 滚动条重新绑定

`scrollbar.css` 在 `body` 上把 `--dsw-scrollbar-thumb` 与 `--dsw-scrollbar-thumb-hover` 绑定到 l1 基础表面 token；高层级表面（菜单、浮层、对话框）在自己的容器上把它们重新绑定为 l2 token；这组变量的另一个合法目标是 `transparent`（ui-sidebar 在指针不在栏内时就这样重新绑定自己的列）。WebKit 系浏览器默认使用 5px 的 `--dsw-scrollbar-width`，并读取 `--dsw-scrollbar-thumb-border` 与 `--dsw-scrollbar-track-margin`；滚动表面可重新绑定它们，在较窄的可见滑块外保留较宽的拖动区域，或让轨道避开圆角两端。两条渲染路径在构造上互斥：Firefox 走 `@supports not selector(::-webkit-scrollbar)` 内的标准细滚动条，WebKit 系引擎走伪元素，因此几何与 hover 定制只经由伪元素路径生效。

### 偏好持久化

服务先以 schema 默认值立即提供自身，随后加载 `ui-theme` 命名空间，并把每次通过的主题、字号或字体变更经 Host settings API 写入。收到推送的设置变更时或重连后都会重新拉取该命名空间。自身写入尚未完成时，服务忽略重新拉取的配置段，避免较早写入的回显覆盖之后的修改；写入全部完成后再采用持久配置段。成员外观生效期间，强调色、文字与终端字体以及代码与终端字号跟随该配置段，其余由成员偏好提供。该持久化边界由 [Host 支撑的偏好参考](../ui-settings/README.zh.md) 拥有。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖布局展示转换器、token 消费方与样式规则。

- [ui-layout](../ui-layout/README.zh.md)——应用解析后主题快照的展示转换器。
- [ui-sidebar](../ui-sidebar/README.zh.md)——滚动条重新绑定约定的消费方。
- [ui-conversation](../ui-conversation/README.zh.md)——为 composer 席位消费 `--dsw-scrollbar-width` 的消费方。
- [Web 样式](../../../docs/web-styling.zh.md)——Web 客户端组件的权威样式规则。
- [已认证浏览器 Host 偏好](../../../.agents/notes/implemented/bug-fix/2026-09-15-authenticated-browser-host-preferences.zh.md)——持久化策略决策。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义主题扩展表面与颜色权威；它们是当前包约束。

- **第三方主题是扩展点，不是产品**：注册主题意味着覆盖同名别名变量；目前不会验证一组覆盖是否完整。
- **token 样式表是颜色值的唯一权威来源**：设计系统中缺失的值会有意不补入；一律采用最接近的语义 token，设计负责人批准的新增值须在同一变更中以一个静态尺度层级与一个语义别名的形式进入。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
