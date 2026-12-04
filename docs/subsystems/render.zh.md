# 渲染

[English](render.md) | 中文

渲染子系统（`ctx.render`，由 [`@moonweaveai/dsh-experimental-render`](../../packages/experimental/render/README.zh.md) 提供）在会话环境内把图表、文档与 PDF 源码转换为 PNG 或 SVG 附件。包 README 记录配置与限制；本页记录请求字段、执行世界与错误码。

## 请求与结果

`RenderRequest` 携带 `kind`、`source` 与可选的 `options`。`ctx.render.resolve(request)` 返回冻结的 `RenderSpec`：已确定的渲染器、输出格式、全部由配置补全的选项、输出页以及文件名词干。默认值只在这里补全。

| `kind` | `source` | 输出 |
|---|---|---|
| `mermaid`、`graphviz`、`d2`、`vega-lite`、`wavedrom`、`excalidraw` | 图表文本 | PNG；该类型有 SVG 命令行时也可为 SVG |
| `svg` | SVG 文本，渲染器读取前先清理 | PNG |
| `html` | HTML 文本，渲染器读取前先清理 | 无头 Chromium 的 PNG 截图 |
| `latex` | 完整文档 | 经 PDF 中间文件，每页一张 PNG |
| `pdf-page` | PDF 的工作区路径 | `options.pages` 中每页一张 PNG |
| `matplotlib`、`plotly` | 把图保存到 `RENDER_OUTPUT` 的 Python 脚本 | PNG 或 SVG |

`RenderOptions` 包含 `format`、`width`、`height`、`scale`、`dpi`、`background`、`pages` 与 `name`。只有该类型的某个命令模板使用了对应占位符，选项才被接受。`RenderResult` 包含 `kind`、工作区相对的 `sourcePath`，以及每个文件一个 `RenderedOutput`，其中有 `path`、`format`、`bytes`、可选的 `page` 与 `RenderAttachment`。PNG 的附件是图像引用，SVG 的附件是指向清理后副本的文件引用。`sanitization` 统计被移除的元素与属性数。

## 执行世界

渲染只通过 `RenderWorld` 运行：某个环境的 `fs`、`subprocess` 与可选的绝对路径 `workspace`。`registerWorld(provider)` 添加一个 `RenderWorldProvider` 并返回其释放函数；对调用方给出世界的最新提供者胜出。配置 `world: realm` 会注册一个基于插件自身领域内 `fs` 与 `subprocess` 服务的提供者。没有提供者作答时，调用以 `RENDER_ENVIRONMENT_UNAVAILABLE` 失败，绝不回退到宿主。

服务把源码写到 `<outputDir>/<词干>.<扩展名>`，用该世界的进程接缝运行命令模板的每一步，通过该世界的文件系统读取输出，并用 `ctx.attachments` 保存。所有步骤共用一个计时器。调用返回前，每步的进程范围都已被等待并终止；释放时中止运行中的渲染并等待其结束。

## 错误

失败抛出 `RenderError`（`HarnessError` 的子类），带有 `kind`，语法错误还带有 `line`、`column` 与 `excerpt`。消息与记录不含宿主路径，也不含凭据值。

| 错误码 | 含义 |
|---|---|
| `RENDER_INPUT_INVALID` | 源码为空、选项未知或不适用、取值超过限制，或 `name` 无效。 |
| `RENDER_TOO_LARGE` | 源码或输出超过配置的大小。 |
| `RENDER_ENVIRONMENT_UNAVAILABLE` | 没有世界对调用方作答。 |
| `RENDER_RENDERER_MISSING` | 环境内未安装该渲染器可执行文件。 |
| `RENDER_SYNTAX_ERROR` | 渲染器拒绝了源码；渲染器输出给出位置时，消息包含位置与出错行。 |
| `RENDER_FAILED` | 渲染器失败且没有诊断，或写出了不是有效 PNG 或 SVG 的文件。 |
| `RENDER_OUTPUT_MISSING` | 渲染器成功退出，却没有写出新的输出文件。 |
| `RENDER_TIMEOUT` | 一次渲染的各步骤超过 `timeoutMs`。 |
| `RENDER_CLOSED` | 服务已释放。 |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->
<!-- END GENERATED cordis-surface -->
