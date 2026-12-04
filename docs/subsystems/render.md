# Render

English | [中文](render.zh.md)

The render subsystem (`ctx.render`, provided by [`@moonweaveai/dsh-experimental-render`](../../packages/experimental/render/README.md)) turns diagram, chart, document, and PDF source into PNG or SVG attachments inside a Session's environment. The package README records configuration and limits; this page holds the request fields, the execution world, and the error codes.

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

A render runs only through a `RenderWorld`: the `fs`, `subprocess`, and optional absolute `workspace` of one environment. `registerWorld(provider)` adds a `RenderWorldProvider` and returns its disposer; the newest provider that answers a caller with a world wins. Configuration `world: realm` registers a provider over the `fs` and `subprocess` services of the plugin's own realm. When no provider answers, the call fails with `RENDER_ENVIRONMENT_UNAVAILABLE`; it never falls back to the Host.

The service writes the source to `<outputDir>/<stem>.<extension>`, runs each step of the command template with the world's process seam, reads the output through the world's filesystem, and stores it with `ctx.attachments`. All steps share one timer. A step's process range is waited for and terminated before the call returns, and disposal aborts running renders and awaits them.

## Errors

Failures raise `RenderError` (subclass of `HarnessError`) with `kind` and, for syntax errors, `line`, `column`, and `excerpt`. Messages and records contain no Host path and no credential value.

| Code | Meaning |
|---|---|
| `RENDER_INPUT_INVALID` | Empty source, unknown or inapplicable option, a value over a limit, or an invalid `name`. |
| `RENDER_TOO_LARGE` | The source or the output exceeds its configured size. |
| `RENDER_ENVIRONMENT_UNAVAILABLE` | No world answered the caller. |
| `RENDER_RENDERER_MISSING` | The renderer executable is not installed in the environment. |
| `RENDER_SYNTAX_ERROR` | The renderer rejected the source; the message holds the location and the offending line when the renderer's output names them. |
| `RENDER_FAILED` | The renderer failed without a diagnostic, or wrote a file that is not a valid PNG or SVG. |
| `RENDER_OUTPUT_MISSING` | The renderer exited successfully without writing a new output file. |
| `RENDER_TIMEOUT` | The steps of one render exceeded `timeoutMs`. |
| `RENDER_CLOSED` | The service was disposed. |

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
 * @param request - kind, source, and optional options.
 * @param scope - calling agent and cancellation.
 * @returns the workspace paths and attachments of every output.
 * @throws RenderError with a `RENDER_*` code; `RENDER_SYNTAX_ERROR` carries the line and column the renderer reported.
 */
render(request: RenderRequest, scope: RenderScope): Promise<RenderResult>

/**
 * Register a world provider; the most recently registered provider that answers wins.
 * @param provider - supplies environment seams per caller.
 * @returns a disposer that unregisters the provider; calling it again has no effect.
 */
registerWorld(provider: RenderWorldProvider): () => void
```

Source: [`packages/experimental/render/src/service-types.ts`](../../packages/experimental/render/src/service-types.ts)
<!-- END GENERATED cordis-surface -->
