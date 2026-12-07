# Render

English | [中文](render.zh.md)

The render subsystem (`ctx.render`, provided by [`@moonweaveai/cantilune-experimental-render`](../../packages/experimental/render/README.md)) turns diagram, chart, document, and PDF source into PNG or SVG attachments inside a Session's environment, and returns images of files, pages, render results, URLs, and windows to the model. The package README records configuration and limits; this page holds the request fields, the execution world, and the error codes.

## Request and result

`RenderRequest` carries `kind`, `source`, and optional `options`. `ctx.render.resolve(request)` returns a frozen `RenderSpec`: the resolved renderer, the output format, every option filled from configuration, the output pages, and the file name stem. Defaults are filled only there.

| `kind` | `source` | Output |
|---|---|---|
| `mermaid`, `graphviz`, `d2`, `vega-lite`, `wavedrom`, `excalidraw` | Diagram or chart text | PNG, or SVG where the kind has an SVG command line |
| `svg` | SVG text, sanitized before the renderer reads it | PNG |
| `html` | HTML text, sanitized before the renderer reads it | PNG screenshot from headless Chromium |
| `latex` | A complete document | PNG per page through a PDF intermediate |
| `pdf-page` | Workspace path of a PDF | One PNG per page in `options.pages` |
| `matplotlib`, `plotly` | Python script that saves its figure to `RENDER_OUTPUT` | PNG or SVG |

`RenderOptions` holds `format`, `width`, `height`, `scale`, `dpi`, `background`, `pages`, and `name`. An option is accepted only when a command template of the kind uses its placeholder. `RenderResult` holds the `kind`, the workspace-relative `sourcePath`, and one `RenderedOutput` per file with `path`, `format`, `bytes`, optional `page`, and a `RenderAttachment`. The attachment is an image reference for PNG and a file reference to the sanitized copy for SVG. `sanitization` counts the elements and attributes removed.

## Execution world

A render runs through a `RenderWorld` with the environment’s `fs`, `subprocess`, and optional absolute `workspace`. The default provider uses the calling Agent’s isolated preset services and binding workspace. `world: realm` uses the plugin realm’s services and requires deployment isolation. A custom provider registered with `registerWorld(provider)` takes precedence when it answers. When no provider answers, the call fails with `RENDER_ENVIRONMENT_UNAVAILABLE`.

The service checks canonical source and output paths against the workspace and rejects dangling symbolic links on write paths. It writes generated source files below `outputDir`, runs the renderer steps in the environment, and stores outputs as attachments. The workspace root stays fixed when the Agent changes its working directory. Renders that share an output directory in the same environment run in sequence. One timeout covers acquiring the environment, waiting for the directory, and running the renderer.

## Look

`ctx.render.look(request, scope)` returns one image of a target for the model. `LookRequest` holds `target`, optional `size` (longest edge in pixels), and optional `crop` (`x`, `y`, `width`, `height` in pixels of the full-size image). `LookResult` holds the target kind, the target as written (a URL loses its query and fragment), the full-size dimensions, whether a crop applied, and the stored `ImageAttachmentRef`.

| `target` | Served by | Image |
|---|---|---|
| Workspace path of a PNG, JPEG, WebP, or GIF | The environment world's filesystem | The file |
| Workspace path of an SVG or HTML file | `ctx.render.render()` with kind `svg` or `html` | The rendered PNG |
| `path.pdf` or `path.pdf#page=N` | `ctx.render.render()` with kind `pdf-page` | Page 1 or page N at the configured `dpi` |
| `render:<name>`, optionally with an extension or `#page=N` | The environment filesystem under `outputDir` | PNG, or an SVG rasterized after sanitization. The full stem takes precedence over a filename with an extension. Use a workspace path to select an exact file. |
| `http(s)://…` | `ctx.browserEnvironment`: a page opened in the calling Agent's browser context over its DevTools endpoint | The viewport screenshot after the load event and `look.settleMs` |
| `window:<appHandle>#<windowId>` | The bound environment desktop through its `cua` tool | The window screenshot |

`parseLookTarget()` classifies the request before consulting a service. A workspace file must stay inside the workspace and fit within `look.maxSourceBytes`. PDF source size is checked after waiting for the render directory. The service rotates the image using EXIF metadata, applies the crop, and scales the result to fit `size` and `look.maxBytes`. It logs the exact image attachment reference returned by the store, including the stored encoding.

A target whose service is unavailable fails with `LOOK_SERVICE_UNAVAILABLE`. `look.timeoutMs` bounds the call. A call cancelled during image shaping skips attachment storage. A URL capture succeeds only when the browser confirms the tab closed within `graceMs`.

The package also publishes the `check-your-visual-work` skill through `ctx.skills.register()` while a skill registry is mounted. Its text states `look.maxRounds`, the number of render, look, and fix rounds before the model reports remaining defects and stops.

## Errors

Failures raise `RenderError`, a subclass of `HarnessError`. Render execution errors use structured failure codes and, for recognized syntax errors, a line and column when available. Raw renderer diagnostics and source excerpts stay out of the tool error text.

| Code | Meaning |
|---|---|
| `RENDER_INPUT_INVALID` | Invalid source or option, a path outside the Session workspace, or a dangling symbolic link on a write path. |
| `RENDER_TOO_LARGE` | The source or the output exceeds its configured size. |
| `RENDER_ENVIRONMENT_UNAVAILABLE` | No world answered the caller. |
| `RENDER_RENDERER_MISSING` | The renderer executable is not installed in the environment. |
| `RENDER_SYNTAX_ERROR` | The renderer rejected the source, with a line and column when available. |
| `RENDER_FAILED` | The renderer failed without a diagnostic, or wrote a file that is not a valid PNG or SVG. |
| `RENDER_OUTPUT_MISSING` | The renderer exited successfully without writing a new output file. |
| `RENDER_TIMEOUT` | The steps of one render exceeded `timeoutMs`. |
| `RENDER_CLOSED` | The service was disposed. |
| `LOOK_TARGET_INVALID` | The `look` target is empty or malformed, names a URL with credentials, or uses a scheme other than `http` and `https`. |
| `LOOK_TARGET_NOT_FOUND` | The workspace file or render result does not exist. |
| `LOOK_TARGET_OUTSIDE_WORKSPACE` | The path resolves outside the Session workspace. |
| `LOOK_UNSUPPORTED_TYPE` | The path is not a PNG, JPEG, WebP, GIF, SVG, HTML, or PDF file. |
| `LOOK_INPUT_INVALID` | `size` or `crop` is not an integer within the configured bounds. |
| `LOOK_CROP_INVALID` | The crop region leaves the full-size image; the message states its dimensions. |
| `LOOK_SERVICE_UNAVAILABLE` | The browser or computer-use service the target needs is not mounted, or the call has no Agent or no bound isolated environment. |
| `LOOK_CAPTURE_FAILED` | The browser or desktop capture failed, the tab close could not be confirmed, or the file is not a decodable image. |
| `LOOK_IMAGE_TOO_LARGE` | The file exceeds `look.maxSourceBytes`, or the image cannot be encoded within `look.maxBytes` or the attachment limits. |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
 * Write paths with dangling symbolic links are rejected before use.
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
 * The PDF source limit is checked after acquiring the render directory.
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
