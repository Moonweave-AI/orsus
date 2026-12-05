# 渲染

[English](render.md) | 中文

渲染子系统（`ctx.render`，由 [`@moonweaveai/dsh-experimental-render`](../../packages/experimental/render/README.zh.md) 提供）在会话环境内把图表、文档与 PDF 源码转换为 PNG 或 SVG 附件，并把文件、页面、渲染结果、URL 与窗口的图像返回给模型。包 README 记录配置与限制；本页记录请求字段、执行世界与错误码。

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

## 查看

`ctx.render.look(request, scope)` 为模型返回目标的一幅图像。`LookRequest` 含 `target`、可选的 `size`（长边像素数）与可选的 `crop`（`x`、`y`、`width`、`height`，单位为全尺寸图像的像素）。`LookResult` 含目标种类、按原样书写的目标（URL 会去掉查询与片段）、全尺寸的宽高、是否应用了裁剪，以及已存储的 `ImageAttachmentRef`。

| `target` | 提供方 | 图像 |
|---|---|---|
| PNG、JPEG、WebP 或 GIF 的工作区路径 | 环境世界的文件系统 | 该文件 |
| SVG 或 HTML 文件的工作区路径 | 以 `svg` 或 `html` 为 kind 的 `ctx.render.render()` | 渲染得到的 PNG |
| `path.pdf` 或 `path.pdf#page=N` | 以 `pdf-page` 为 kind 的 `ctx.render.render()` | 按配置的 `dpi` 渲染的第 1 页或第 N 页 |
| `render:<name>` 或 `render:<name>#page=N` | 环境世界的文件系统，`<outputDir>/<name>[-pN].png` | `render` 调用写出的 PNG |
| `http(s)://…` | `ctx.browserEnvironment`：通过调用方智能体浏览器上下文的 DevTools 端点打开的页面 | 加载事件与 `look.settleMs` 之后的视口截图 |
| `window:<appHandle>#<windowId>` | 已挂载计算机使用提供者的 `cua` 工具，作为 `look` 调用的嵌套调用分发 | 该窗口的截图 |

`parseLookTarget()` 在咨询任何服务之前先对字符串分类：含凭据的 URL、`http` 与 `https` 以外的协议，以及其他类型的路径会最先失败。路径通过世界的文件系统解析，且必须留在会话工作区内（`LOOK_TARGET_OUTSIDE_WORKSPACE`）；超过 `look.maxSourceBytes` 的文件会被拒绝。每幅图像都会被解码、按 EXIF 方向旋转、裁剪、缩放到 `size` 以内（从不放大，至多 `look.maxEdge`），并编码为 PNG。PNG 超过 `look.maxBytes` 时，边长每次缩小四分之一直至合规，仍无法合规则以 `LOOK_IMAGE_TOO_LARGE` 失败。PNG 通过 `ctx.attachments.saveImage()` 存储，因此工具结果携带附件引用，下一次模型请求可由会话日志重建。

目标所需的服务未挂载时，调用以 `LOOK_SERVICE_UNAVAILABLE` 失败并指明应挂载的插件；其他目标种类不受影响。一次查看受 `look.timeoutMs` 限制，与渲染一样在释放时被中止，结束后不留任何占用：浏览器页面会在 `graceMs` 内关闭。

只要挂载了技能注册表，本包还会通过 `ctx.skills.register()` 发布技能 `check-your-visual-work`。其正文写明 `look.maxRounds`，即渲染、查看、修复的轮数上限，到达后模型报告剩余缺陷并停止。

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
| `LOOK_TARGET_INVALID` | `look` 目标为空或格式错误、含凭据的 URL，或使用了 `http` 与 `https` 以外的协议。 |
| `LOOK_TARGET_NOT_FOUND` | 工作区文件或渲染结果不存在。 |
| `LOOK_TARGET_OUTSIDE_WORKSPACE` | 路径解析到会话工作区之外。 |
| `LOOK_UNSUPPORTED_TYPE` | 路径不是 PNG、JPEG、WebP、GIF、SVG、HTML 或 PDF 文件。 |
| `LOOK_INPUT_INVALID` | `size` 或 `crop` 不是处于配置范围内的整数。 |
| `LOOK_CROP_INVALID` | 裁剪区域超出全尺寸图像；消息给出其尺寸。 |
| `LOOK_SERVICE_UNAVAILABLE` | 目标所需的浏览器或计算机使用服务未挂载，或调用没有智能体、没有绑定隔离环境。 |
| `LOOK_CAPTURE_FAILED` | 浏览器或桌面没有产出图像，或文件不是可解码的图像。 |
| `LOOK_IMAGE_TOO_LARGE` | 文件超过 `look.maxSourceBytes`，或图像无法在 `look.maxBytes` 或附件限制内编码。 |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxrender--renderservice"></a>

### `ctx.render` — `RenderService`

Service contract mounted on `ctx.render`.

```ts cordis-catalog
/**
 * Resolve a caller request into a fully specified {@link RenderSpec}: validates the source size and options
 * against the kind's command lines and limits, and fills every omitted option from configuration.
 * @param request - kind, source, and optional options.
 * @returns the specification a render executes.
 * @throws RenderError `RENDER_INPUT_INVALID` or `RENDER_TOO_LARGE`.
 */
resolve(request: RenderRequest): RenderSpec

/**
 * Render one request inside the caller's environment.
 * Writes the source into the workspace, runs the configured steps through the environment's process seam,
 * reads the output, and stores it as an attachment. SVG outputs are sanitized in the attachment.
 * @param request - kind, source, and optional options.
 * @param scope - calling agent and cancellation.
 * @returns the workspace paths and attachments of every output.
 * @throws RenderError with a `RENDER_*` code; `RENDER_SYNTAX_ERROR` carries the line and column the renderer reported.
 */
render(request: RenderRequest, scope: RenderScope): Promise<RenderResult>

/**
 * Produce the image of one target for the model: a workspace file, a PDF page, a render result, a URL, or a window.
 * Files, PDF pages, and render results are read through the caller's environment world; a URL goes through the
 * Agent's environment browser and a window through the desktop of the mounted computer-use provider.
 * The image is cropped and scaled to the configured bounds and stored as an attachment.
 * @param request - target, optional size, and optional crop.
 * @param scope - calling agent, calling tool execution, and cancellation.
 * @returns the stored image with the full-size dimensions.
 * @throws RenderError `LOOK_*` for an invalid target, size, or crop, an unmounted service, or a failed capture;
 *   `RENDER_*` for a failed render step.
 */
look(request: LookRequest, scope: LookScope): Promise<LookResult>

/**
 * Register a world provider; the most recently registered provider that answers wins.
 * @param provider - supplies environment seams per caller.
 * @returns a disposer that unregisters the provider; calling it again has no effect.
 */
registerWorld(provider: RenderWorldProvider): () => void
```

Source: [`packages/experimental/render/src/service-types.ts`](../../packages/experimental/render/src/service-types.ts)
<!-- END GENERATED cordis-surface -->
