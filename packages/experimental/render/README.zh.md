---
description: "渲染与查看服务和工具：在会话环境内把 mermaid、graphviz、d2、vega-lite、wavedrom、svg、html、latex、pdf-page、excalidraw、matplotlib、plotly 渲染为 PNG 或 SVG 附件并给出带位置的语法错误，并把文件、页面、渲染结果、URL 与窗口的图像返回给模型。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-render

[English](README.md) | 中文

## 概述

提供 `ctx.render` 与模型工具 `render({ kind, source, options })`。一次调用把源码写入会话工作区，通过环境运行配置好的渲染器命令行，并把渲染器写出的 PNG 或 SVG 作为附件返回。源码被拒绝时以 `RENDER_SYNTAX_ERROR` 失败，并带有从渲染器自身错误输出解析出的行号与列号。渲染器从不在宿主上运行。模型工具 `look({ target, size?, crop? })` 返回工作区文件、PDF 页面、渲染结果、URL 或桌面窗口的图像，技能 `check-your-visual-work` 教授该循环。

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

在智能体使用隔离环境且环境具备所需渲染器的部署中挂载此插件。智能体可以渲染图示、图表和文档，并查看结果。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-render'
  config:
    world: binding
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `world` | `binding` | `binding` 使用调用方智能体已挂载的隔离环境及其工作区。`realm` 使用插件所在领域的服务，部署必须隔离该领域。没有可用世界时，调用以 `RENDER_ENVIRONMENT_UNAVAILABLE` 失败。 |
| `outputDir` | `.cantilune/render` | 存放源码与输出的工作区相对目录。 |
| `graceMs` | `2000` | 渲染器结束后其进程范围在被终止前获得的结束时间。 |
| `diagnosticBytes` | `32768` | 为诊断保留的渲染器 stdout 与 stderr 字节数。 |
| `limits` | `maxDimension` 4096、`maxDpi` 600、`maxScale` 4、`maxPages` 8 | 一次请求可要求的最大 `width` 或 `height`、`dpi`、`scale` 与页数。 |
| `defaults` | `png`、1024x768、scale 1、dpi 144、背景 `white` | 模型省略选项时使用的值。 |
| `look` | `maxEdge` 1568、`maxBytes` 4 MiB、`maxSourceBytes` 32 MiB、`maxRounds` 3、`timeoutMs` 90000、`settleMs` 500、`viewport` 1280x800 | `look` 的边界与限制：返回图像的最大边长与编码大小、可读取的最大文件、技能允许的轮数、时间限制、页面加载后的等待，以及 URL 目标的浏览器视口。 |
| `renderers.<kind>` | 内置命令行 | `commands.png` 与 `commands.svg`（argv 模板列表，最多 4 步）、`timeoutMs`、`maxSourceBytes`、`maxOutputBytes` 与 `env`。 |

内置命令使用 [defaults.ts](src/defaults.ts) 列出的渲染器。覆盖命令时可使用 `{input}`、`{output}`、`{outputStem}`、`{intermediate}`、`{dir}`、`{format}`、`{width}`、`{height}`、`{scale}`、`{dpi}`、`{page}` 与 `{background}`。渲染器使用对应占位符时选项才生效。内置 Excalidraw 命令根据输入确定输出文件名。Python 渲染器通过 `RENDER_OUTPUT` 接收输出路径。

未知键、格式错误或越界的 `outputDir`、含未知占位符的模板、无法到达的 `{intermediate}`、保留或形似凭据的环境变量名、以及超范围的数值，都会在加载时、任何注册发生之前失败。

### 提供环境

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-render'
import type { RenderWorld } from '@moonweaveai/cantilune-experimental-render'

declare const ctx: Context
declare function environmentSeams(): RenderWorld

const dispose = ctx.render.registerWorld({
  async world(scope) {
    return scope.agent === undefined ? undefined : environmentSeams()
  },
})
```

部署自行提供隔离环境时，可以注册自定义提供者。能够服务调用方智能体的最新注册提供者优先。

<a id="understand-the-implementation"></a>
## 理解实现

**请求。** `resolve()` 校验源码、格式、选项及限制，并按配置补全省略的值。调用方未指定 `name` 时，输出文件名词干为 `<kind>-<请求哈希前 12 位十六进制>`。后续渲染使用相同文件名时会替换该文件。

**执行。** 服务检查规范化路径是否位于工作区，并拒绝写入路径上指向不存在目标的符号链接。同一环境内使用同一输出目录的渲染按顺序执行。环境获取、等待目录及渲染共用一个超时。取消会终止渲染器的进程范围。释放服务会等待所有未结束的操作。

**诊断。** 可识别的诊断返回 `RENDER_SYNTAX_ERROR`，并在有信息时给出行号和列号。其他渲染器故障返回 `RENDER_FAILED`，并在有信息时给出退出状态。模型只收到这些结构化信息，子进程输出与源码摘录不会发送给模型。

**输出。** PNG 作为图像块返回。SVG 文件块及结果元数据引用清理后的附件。工作区路径指向渲染器的输出。输出无效、过大或未更新时，调用失败。

**清理。** SVG 与 HTML 源码在渲染器读取之前先用 `parse5` 解析并按允许列表重写；SVG 输出在生成附件时再次清理。脚本、`foreignObject`、框架、事件处理器、`javascript:` 及其他脚本 URL 与外部引用都会被移除，结果会报告移除数量。`html` 在禁用脚本的无头 Chromium 中渲染并返回截图。

**PDF 页面。** 每个请求的页面以 `options.dpi` 渲染为 PNG。工作区中的第一次渲染即可处理 PDF。需要创建 PDF 输出目录时，服务会用 `.keep` 文件创建目录。

**查看。** 工作区目标必须位于工作区内并符合源文件字节上限。服务取得渲染目录后检查 PDF 源文件的大小。查找渲染结果时，优先匹配完整的文件名词干，并优先选择 PNG，其次是 SVG。词干没有对应的输出时，服务再将带扩展名的引用作为文件名查找。要指定某个文件，请使用其工作区路径。URL 截图使用调用方的环境浏览器，并要求确认截图标签页已关闭。窗口截图使用已绑定智能体的环境桌面。工具记录附件存储返回的图像引用。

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

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-render)定义了 `render`。模型收到输出路径、格式、字节数、适用时的页码及源码路径。PNG 以图像块显示，清理后的 SVG 以文件引用显示。渲染失败时会报告错误码，并在有信息时给出源码位置。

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

- **领域模式依赖部署的隔离。** 仅在文件系统和子进程服务已隔离的领域挂载 `world: realm`。绑定模式会检查调用方智能体的实时环境。
- **自主性。** `look` 使用常规读取类别。未声明类别的 `render` 调用按默认的 `external-send` 类别处理。
- **环境必须自带渲染器。** 默认命令均不由此包安装；缺少可执行文件时以 `RENDER_RENDERER_MISSING` 失败。
- **多数错误夹具不是从真实渲染器录制的。** Python 与 json5 夹具是录制的；Mermaid、Graphviz、D2、vega-lite、SVG、LaTeX、Excalidraw 与 PDF 夹具复现文档记载的消息格式。在存在容器运行时与 `DSH_RENDER_E2E_IMAGE` 的地方，真实渲染器 e2e 会重新核对它们。
- **`html` 是对本地文件的截图。** 默认命令行禁用脚本，因此需要脚本的页面无法渲染。
- **远程目标需要绑定隔离环境。** URL 目标需要环境浏览器，窗口目标需要环境计算机使用提供者。挂载污点跟踪插件时，成功获取 URL 截图会将会话输入标为不可信。
- **调用参数会记录 URL 目标。** 请使用可以存入会话历史的 URL。截图显示加载事件及配置的等待时间结束后的视口。
- **SVG 或 HTML 文件按其文本渲染。** 它以相对路径引用的资源不会被复制到渲染副本旁，HTML 脚本仍保持禁用。
- **图像格式。** `look` 在存储前生成 PNG。附件存储可能重新编码。对于动图 GIF，`look` 显示第一帧。
- **输出文件名由内容派生。** 重新渲染未变的请求会覆盖其文件；此包从不删除旧的渲染结果。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

`tests/support.ts` 提供夹具使用的内存文件系统与脚本化进程接缝；`tests/composition.ts` 通过 Loader 启动仅用于测试的 `cordis.yml`。`tests/look-support.ts` 生成测试图像，并为 URL 目标脚本化一个 DevTools 端点。`tests/render.e2e.ts` 在 `docker run` 容器中运行 graphviz 与 matplotlib，在没有容器引擎与 `DSH_RENDER_E2E_IMAGE` 时跳过。

</details>
