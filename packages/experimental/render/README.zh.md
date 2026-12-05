---
description: "渲染与查看服务和工具：在会话环境内把 mermaid、graphviz、d2、vega-lite、wavedrom、svg、html、latex、pdf-page、excalidraw、matplotlib、plotly 渲染为 PNG 或 SVG 附件并给出带位置的语法错误，并把文件、页面、渲染结果、URL 与窗口的图像返回给模型。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-render

[English](README.md) | 中文

## 概述

提供 `ctx.render` 与模型工具 `render({ kind, source, options })`。一次调用把源码写入会话工作区，通过环境运行配置好的渲染器命令行，并把渲染器写出的 PNG 或 SVG 作为附件返回。源码被拒绝时以 `RENDER_SYNTAX_ERROR` 失败，并带有从渲染器自身错误输出解析出的行号与列号。渲染器从不在宿主上运行。模型工具 `look({ target, size?, crop? })` 返回工作区文件、PDF 页面、渲染结果、URL 或桌面窗口的图像，技能 `check-your-visual-work` 教授渲染、查看、修复的循环。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 何时选择

在智能体运行于隔离环境、环境内带有渲染器（例如 [environment-images](../environment-images/README.zh.md) 的 `env-gui` 镜像）、且希望模型亲自查看自己生成的图表与文档的部署上挂载此插件。该工具属于动作类别 `routine`：它只在会话工作区的渲染输出目录下写文件。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-render'
  config:
    world: realm
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `world` | `binding` | `binding` 只通过 `ctx.render.registerWorld()` 注册的世界渲染。`realm` 使用此插件自身领域内可见的 `fs` 与 `subprocess` 服务，当插件加载在绑定环境的领域时即环境的服务。没有世界时调用以 `RENDER_ENVIRONMENT_UNAVAILABLE` 失败。 |
| `outputDir` | `.cantilune/render` | 存放源码与输出的工作区相对目录。 |
| `graceMs` | `2000` | 渲染器结束后其进程范围在被终止前获得的结束时间。 |
| `diagnosticBytes` | `32768` | 为诊断保留的渲染器 stdout 与 stderr 字节数。 |
| `limits` | `maxDimension` 4096、`maxDpi` 600、`maxScale` 4、`maxPages` 8 | 一次请求可要求的最大 `width` 或 `height`、`dpi`、`scale` 与页数。 |
| `defaults` | `png`、1024x768、scale 1、dpi 144、背景 `white` | 模型省略选项时使用的值。 |
| `look` | `maxEdge` 1568、`maxBytes` 4 MiB、`maxSourceBytes` 32 MiB、`maxRounds` 3、`timeoutMs` 90000、`settleMs` 500、`viewport` 1280x800 | `look` 的边界与限制：返回图像的最大边长与编码大小、可读取的最大文件、技能允许的轮数、时间限制、页面加载后的等待，以及 URL 目标的浏览器视口。 |
| `renderers.<kind>` | 内置命令行 | `commands.png` 与 `commands.svg`（argv 模板列表，最多 4 步）、`timeoutMs`、`maxSourceBytes`、`maxOutputBytes` 与 `env`。 |

内置命令行依次运行 `mmdc`、`dot`、`d2`、`vl2png`/`vl2svg`、`wavedrom-cli`、`rsvg-convert`、用于 `html` 的 `chromium --headless`、用于 `latex` 的 `tectonic` 加 `pdftoppm`、用于 `pdf-page` 的 `pdftoppm`、`excalidraw_export`，以及用于 `matplotlib` 与 `plotly` 的 `python3`。各类型默认超时为 30 到 180 秒，输出最大 16 MiB。模板可使用 `{input}`、`{output}`、`{outputStem}`、`{intermediate}`、`{dir}`、`{format}`、`{width}`、`{height}`、`{scale}`、`{dpi}`、`{page}` 与 `{background}`；每个模板都需要 `{input}` 以及 `{output}`（或 `{outputStem}`）。只有该类型的某个模板使用了某选项，该选项才被接受，因此 `mermaid` 会拒绝 `dpi`。`matplotlib` 与 `plotly` 脚本把图保存到环境变量 `RENDER_OUTPUT` 给出的路径。

未知键、格式错误或越界的 `outputDir`、含未知占位符的模板、无法到达的 `{intermediate}`、保留或形似凭据的环境变量名、以及超范围的数值，都会在加载时、任何注册发生之前失败。

### 提供环境

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-render'
import type { RenderWorld } from '@moonweaveai/dsh-experimental-render'

declare const ctx: Context
declare function environmentSeams(): RenderWorld

const dispose = ctx.render.registerWorld({
  async world(scope) {
    return scope.agent === undefined ? undefined : environmentSeams()
  },
})
```

最新注册且作出回答的提供者胜出；提供者对没有环境的调用方回答 `undefined`。

<a id="understand-the-implementation"></a>
## 理解实现

**请求。** `resolve()` 校验源码大小、格式、各选项相对该类型模板占位符的适用性以及限制，并用 `defaults` 补全其余选项。默认值只存在于 `resolveSettings()` 与 `resolve()`；`render()` 运行已完全确定的请求。文件名为 `<kind>-<请求哈希前 12 位十六进制>`，除非模型给出 `name`，因此相同请求的重复调用覆盖同一批文件，不同请求不会冲突。

**执行。** `render()` 取得世界，把源码写到 `outputDir` 下，并通过 `world.subprocess` 运行每一步，`cwd` 为工作区，环境为该步骤的环境。退出码非零的步骤会被解析诊断；没有诊断的失败成为 `RENDER_FAILED`，带有一段受限的输出尾部，其中宿主与环境路径以及凭据赋值已被移除。一个计时器覆盖所有步骤（`RENDER_TIMEOUT`）；调用方中止会终止正在运行的进程范围。每步的进程范围在调用结束前都经 `release()` 等待并终止，`dispose()` 中止运行中的渲染并等待其结束。

**诊断。** `diagnostics.ts` 为每个类型提供一个解析器：Mermaid 的解析器与词法消息、Graphviz 的 `syntax error in line N near`、D2 的 `file:line:column`、`vega-lite` 与 `excalidraw` 的 V8 JSON 消息、`wavedrom` 的 json5 消息、`svg` 的 libxml、`latex` 的 Tectonic 与 TeX `l.N`，以及 `matplotlib` 与 `plotly` 在源文件内的 Python 回溯帧。错误消息包含错误码、位置、渲染器的消息，以及带插入符的出错源码行。

**输出。** PNG 通过 `ctx.attachments.saveImage` 保存并作为图像块返回。SVG 在工作区中保持不变；附件是经过清理的副本。不是有效 PNG 或 SVG 的文件、或字节数超出配置限制的文件，分别以 `RENDER_FAILED` 或 `RENDER_TOO_LARGE` 失败。运行期间没有变化的输出以 `RENDER_OUTPUT_MISSING` 失败。

**清理。** SVG 与 HTML 源码在渲染器读取之前先用 `parse5` 解析并按允许列表重写；SVG 输出在生成附件时再次清理。脚本、`foreignObject`、框架、事件处理器、`javascript:` 及其他脚本 URL 与外部引用都会被移除，结果会报告移除数量。`html` 在禁用脚本的无头 Chromium 中渲染并返回截图。

**pdf-page。** `source` 是工作区中 PDF 的路径；`options.pages` 中的每一页以 `options.dpi` 运行一次 `pdftoppm` 步骤并成为一个输出。页数会对照 `maxPages` 与一条消息可携带的图像数检查。

**查看。** `look` 先对 `target` 分类，再询问拥有它的服务。图像的工作区路径、`render:<name>`（`render` 报告过的文件名词干）以及 SVG、HTML 或 PDF 页面的渲染所写出的 PNG，都从环境的文件系统读取，且必须留在工作区内。URL 通过 `ctx.browserEnvironment` 在调用方智能体的浏览器上下文中、经其 DevTools 端点打开，等待加载事件与 `settleMs` 后截取视口；窗口句柄 `window:<appHandle>#<windowId>` 则通过把已挂载计算机使用提供者的 `cua` 工具作为嵌套调用分发来截取。目标种类所需的服务未挂载时，以 `LOOK_SERVICE_UNAVAILABLE` 失败并指明插件，其他种类不受影响。图像经裁剪、缩放到 `size`、在 `maxBytes` 内编码为 PNG 并作为附件存储，因此日志中的工具结果就是模型看到的图像。

**技能。** 只要挂载了技能注册表，插件就注册 `check-your-visual-work`，其正文位于 `src/skill.ts`，并填入 `look.maxRounds` 作为轮数上限。

<a id="further-exploration"></a>
## 进一步探索

- [渲染子系统](../../../docs/subsystems/render.zh.md)：请求流程、错误码与扩展点。
- [环境镜像](../environment-images/README.zh.md)：携带渲染器的镜像。
- [智能体环境设计](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.zh.md)：为什么渲染在环境内运行。

<a id="model-experience"></a>
## 模型体验

### 渲染工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-render)定义了 `render`。结果依次列出每个输出的工作区路径、格式、字节数与页码，再给出源码路径，并在移除过标记时附上清理计数。PNG 输出随后作为图像块给出。失败的调用返回错误码、位置、渲染器的消息以及出错的源码行。

#### Token 影响

工具挂载期间，其 schema 是请求的一部分。一次调用追加其源码、一条简短文本结果以及每个 PNG 一张图像，因此图像 token 占主导。

#### KV Cache 影响

schema 不变时请求前缀保持不变。结果追加在已有历史之后。

### 查看工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-render)定义了 `look`。结果是一行文字，依次写出目标种类、目标（URL 不含查询）、所显示的像素大小与全尺寸像素大小，随后是图像块。裁剪以全尺寸图像的像素表示，因此第二次调用可以放大第一次所显示的某个区域。被拒绝的调用返回错误码与处理办法：`LOOK_SERVICE_UNAVAILABLE` 指明服务该目标种类的插件，`LOOK_CROP_INVALID` 给出图像尺寸。技能 `check-your-visual-work` 列出循环，并在 `look.maxRounds` 轮后停止。

#### Token 影响

工具挂载期间，其 schema 是请求的一部分。一次调用增加一条简短文本结果与一张图像；`size` 与 `crop` 限定图像 token，部署的 `look.maxEdge` 为其设上限。

#### KV Cache 影响

schema 不变时请求前缀保持不变。技能正文只在模型加载它时才进入请求。结果追加在已有历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **尚不存在会话到环境的绑定服务。** `ctx.render` 只通过提供者注册的世界或 `world: realm` 运行；两者皆无时每次调用都以 `RENDER_ENVIRONMENT_UNAVAILABLE` 失败。绑定提供者属于 environment 包。
- **动作类别写在设计中，而不在 autonomy 包里。** 在此分支上 `@moonweaveai/dsh-experimental-autonomy` 的 `ActionClass` 没有 `routine` 成员，因此未声明的工具在其获得该成员之前被归为 `external-send`。
- **环境必须自带渲染器。** 默认命令均不由此包安装；缺少可执行文件时以 `RENDER_RENDERER_MISSING` 失败。
- **多数错误夹具不是从真实渲染器录制的。** Python 与 json5 夹具是录制的；Mermaid、Graphviz、D2、vega-lite、SVG、LaTeX、Excalidraw 与 PDF 夹具复现文档记载的消息格式。在存在容器运行时与 `DSH_RENDER_E2E_IMAGE` 的地方，真实渲染器 e2e 会重新核对它们。
- **`html` 是对本地文件的截图。** 默认命令行禁用脚本，因此需要脚本的页面无法渲染。
- **URL 与窗口目标依赖其他插件。** URL 需要 `ctx.browserEnvironment` 与绑定到会话的隔离环境；窗口需要提供 `cua` 工具的计算机使用提供者。缺少时这些目标以 `LOOK_SERVICE_UNAVAILABLE` 失败。
- **URL 查看是视口截图。** 它不会滚动、不会等待选择器、也不会登录；需要登录的页面要先走浏览器登录交接。浏览器遵循环境的出站策略，本包不放宽它。
- **SVG 或 HTML 文件按其文本渲染。** 它以相对路径引用的资源不会被复制到渲染副本旁，HTML 脚本仍保持禁用。
- **`look` 总是返回 PNG。** JPEG 与 WebP 输入会被解码并重新编码，动画 GIF 只显示第一帧。
- **输出文件名由内容派生。** 重新渲染未变的请求会覆盖其文件；此包从不删除旧的渲染结果。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

`tests/support.ts` 提供夹具使用的内存文件系统与脚本化进程接缝；`tests/composition.ts` 通过 Loader 启动仅用于测试的 `cordis.yml`。`tests/look-support.ts` 生成测试图像，并为 URL 目标脚本化一个 DevTools 端点。`tests/render.e2e.ts` 在 `docker run` 容器中运行 graphviz 与 matplotlib，在没有容器引擎与 `DSH_RENDER_E2E_IMAGE` 时跳过。

</details>
