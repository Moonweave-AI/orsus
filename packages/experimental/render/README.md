---
description: "Render and look service and tools: mermaid, graphviz, d2, vega-lite, wavedrom, svg, html, latex, pdf-page, excalidraw, matplotlib, and plotly rendered inside the Session's environment to PNG or SVG attachments with located syntax errors, and images of files, pages, render results, URLs, and windows returned to the model."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-render

English | [中文](README.zh.md)

## Summary

Provides `ctx.render` and the model tool `render({ kind, source, options })`. A call writes the source into the Session workspace, runs the configured renderer command lines through the environment, and returns the PNG or SVG the renderer wrote as an attachment. A rejected source fails with `RENDER_SYNTAX_ERROR` and the line and column parsed from the renderer's own error output. The renderer never runs on the Host. The model tool `look({ target, size?, crop? })` returns an image of a workspace file, a PDF page, a render result, a URL, or a desktop window, and the skill `check-your-visual-work` teaches the render, look, fix loop.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Mount this plugin on a deployment where agents run in isolated environments that carry the renderers (for example the `env-gui` image of [environment-images](../environment-images/README.md)) and where the model should check its own diagrams, charts, and documents by looking at them. The tool belongs to the action class `routine`: it only writes files below the render output directory of the Session workspace.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-render'
  config:
    world: realm
```

| Field | Default | Meaning |
|---|---|---|
| `world` | `binding` | `binding` renders only through a world registered with `ctx.render.registerWorld()`. `realm` uses the `fs` and `subprocess` services visible from this plugin's own realm, which is the environment's when the plugin is loaded in the realm that binds one. With no world the call fails with `RENDER_ENVIRONMENT_UNAVAILABLE`. |
| `outputDir` | `.cantilune/render` | Workspace-relative directory for sources and outputs. |
| `graceMs` | `2000` | Time a finished renderer's process range gets to end before it is terminated. |
| `diagnosticBytes` | `32768` | Bytes of renderer stdout and stderr kept for diagnostics. |
| `limits` | `maxDimension` 4096, `maxDpi` 600, `maxScale` 4, `maxPages` 8 | Largest `width` or `height`, `dpi`, `scale`, and page count one request may ask for. |
| `defaults` | `png`, 1024x768, scale 1, dpi 144, background `white` | Values used for options the model omits. |
| `look` | `maxEdge` 1568, `maxBytes` 4 MiB, `maxSourceBytes` 32 MiB, `maxRounds` 3, `timeoutMs` 90000, `settleMs` 500, `viewport` 1280x800 | Bounds and limits of `look`: the largest edge and encoded size of a returned image, the largest file it reads, the rounds the skill allows, its time limit, the wait after a page loads, and the browser viewport for URL targets. |
| `renderers.<kind>` | built-in command lines | `commands.png` and `commands.svg` (lists of argv templates, at most 4 steps), `timeoutMs`, `maxSourceBytes`, `maxOutputBytes`, and `env`. |

Built-in command lines run `mmdc`, `dot`, `d2`, `vl2png`/`vl2svg`, `wavedrom-cli`, `rsvg-convert`, `chromium --headless` for `html`, `tectonic` then `pdftoppm` for `latex`, `pdftoppm` for `pdf-page`, `excalidraw_export`, and `python3` for `matplotlib` and `plotly`. Default timeouts are 30 to 180 seconds per kind and outputs up to 16 MiB. A template may use `{input}`, `{output}`, `{outputStem}`, `{intermediate}`, `{dir}`, `{format}`, `{width}`, `{height}`, `{scale}`, `{dpi}`, `{page}`, and `{background}`; every template needs `{input}` and `{output}` (or `{outputStem}`). An option is accepted only when a template of the kind uses it, so `dpi` is refused for `mermaid`. `matplotlib` and `plotly` scripts save their figure to the path in the `RENDER_OUTPUT` environment variable.

Unknown keys, a malformed or escaping `outputDir`, a template with an unknown placeholder, an unreachable `{intermediate}`, a reserved or credential-like environment name, and out-of-range numbers fail at load before anything registers.

### Providing the environment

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

The newest provider that answers wins; a provider answers `undefined` for a caller it has no environment for.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Request.** `resolve()` validates the source size, the format, each option against the placeholders of the kind's templates, and the limits, and fills the remaining options from `defaults`. Defaults live only in `resolveSettings()` and `resolve()`; `render()` runs a fully specified request. Files are named `<kind>-<first 12 hex of the request hash>` unless the model gives `name`, so repeated calls with the same request overwrite the same files and different requests never collide.

**Execution.** `render()` obtains the world, writes the source below `outputDir`, and runs each step through `world.subprocess` with `cwd` set to the workspace and the step's environment. A step that exits non-zero is parsed for a diagnostic; a failure with none becomes `RENDER_FAILED` with a bounded tail of the output from which Host and environment paths and credential assignments are removed. One timer covers all steps (`RENDER_TIMEOUT`); the caller's abort terminates the running process range. Every step's process range is waited for and terminated through `release()` before the call settles, and `dispose()` aborts running renders and awaits them.

**Diagnostics.** `diagnostics.ts` holds one parser per kind: Mermaid parser and lexer messages, Graphviz `syntax error in line N near`, D2 `file:line:column`, V8 JSON messages for `vega-lite` and `excalidraw`, the json5 message of `wavedrom`, libxml for `svg`, Tectonic and TeX `l.N` for `latex`, and the Python traceback frame in the source file for `matplotlib` and `plotly`. The error message holds the code, the location, the renderer's message, and the offending source line with a caret.

**Outputs.** A PNG is stored with `ctx.attachments.saveImage` and returned as an image block. An SVG stays unchanged in the workspace; the attachment is a sanitized copy. A file that is not a valid PNG or SVG, or whose bytes exceed the configured limits, fails with `RENDER_FAILED` or `RENDER_TOO_LARGE`. An output that did not change during the run fails with `RENDER_OUTPUT_MISSING`.

**Sanitization.** SVG and HTML sources are parsed with `parse5` and rewritten from an allowlist before a renderer reads them; SVG outputs are sanitized again for the attachment. Scripts, `foreignObject`, frames, event handlers, `javascript:` and other script URLs, and external references are removed, and the result reports the counts. `html` renders in headless Chromium with scripting disabled and returns a screenshot.

**pdf-page.** `source` is a workspace path of a PDF; each page in `options.pages` runs one `pdftoppm` step at `options.dpi` and becomes one output. The page count is checked against `maxPages` and against the number of images a message may carry.

**look.** `look` classifies its `target` first, then asks the service that owns it. A workspace path of an image, `render:<name>` (a file stem `render` reported), and the PNG a render of an SVG, HTML, or PDF page wrote are read from the environment's filesystem and must stay inside the workspace. A URL opens in the calling Agent's browser context of `ctx.browserEnvironment` through its DevTools endpoint, waits for the load event and `settleMs`, and captures the viewport; a window handle `window:<appHandle>#<windowId>` is captured by dispatching the `cua` tool of the mounted computer-use provider as a nested call. A target kind whose service is not mounted fails with `LOOK_SERVICE_UNAVAILABLE` naming the plugin; the other kinds keep working. The image is cropped, scaled to `size`, encoded as PNG within `maxBytes`, and stored as an attachment, so the logged tool result is the image the model saw.

**Skill.** While a skill registry is mounted, the plugin registers `check-your-visual-work`, whose text is in `src/skill.ts`, with `look.maxRounds` filled in as the round limit.

<a id="further-exploration"></a>
## Further Exploration

- [Render subsystem](../../../docs/subsystems/render.md): request flow, error codes, and extension points.
- [Environment images](../environment-images/README.md): the images that carry the renderers.
- [Agent environments design](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.md): why renders run in the environment.

<a id="model-experience"></a>
## Model Experience

### Render tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-render) defines `render`. The result lists each output with its workspace path, format, byte size, and page, then the source path, and adds a sanitization count when markup was removed. PNG outputs follow as image blocks. A failed call returns the error code, the location, the renderer's message, and the offending source line.

#### Token effect

The schema is part of the request while the tool is mounted. A call appends its source and one short text result plus one image per PNG, so image tokens dominate.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

### Look tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-render) defines `look`. The result is one line naming the target kind, the target (a URL without its query), the pixel size shown, and the full-size pixel size, then the image block. A crop is stated in pixels of the full-size image, so a second call can zoom into a region the first call showed. A refused call returns the error code and the fix: `LOOK_SERVICE_UNAVAILABLE` names the plugin that serves the target kind, and `LOOK_CROP_INVALID` states the image dimensions. The skill `check-your-visual-work` lists the loop and stops after `look.maxRounds` rounds.

#### Token effect

The schema is part of the request while the tool is mounted. A call adds one short text result and one image; `size` and `crop` bound the image tokens, and the deployment's `look.maxEdge` caps them.

#### KV Cache effect

An unchanged schema keeps its request prefix. The skill body enters the request only when the model loads it. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No Session-to-environment binding service exists yet.** `ctx.render` runs only through a world registered by a provider or `world: realm`; with neither, every call fails with `RENDER_ENVIRONMENT_UNAVAILABLE`. The binding provider belongs to the environment package.
- **The action class is declared in the design, not in the autonomy package.** `ActionClass` in `@moonweaveai/dsh-experimental-autonomy` has no `routine` member on this branch, so an undeclared tool is classified as `external-send` until it gains one.
- **The environment must ship the renderers.** None of the default commands is installed by this package; a missing binary fails with `RENDER_RENDERER_MISSING`.
- **Most error fixtures are not recorded from real renderers.** The Python and json5 fixtures are recorded; the Mermaid, Graphviz, D2, vega-lite, SVG, LaTeX, Excalidraw, and PDF fixtures reproduce the documented message format. The real-renderer e2e re-checks them where a container runtime and `DSH_RENDER_E2E_IMAGE` exist.
- **`html` is a screenshot of a local file.** Scripting is disabled in the default command line, so pages that need a script cannot be rendered.
- **URL and window targets depend on other plugins.** A URL needs `ctx.browserEnvironment` and an isolated environment bound to the Session; a window needs a computer-use provider that serves the `cua` tool. Without them those targets fail with `LOOK_SERVICE_UNAVAILABLE`.
- **A URL look is a viewport screenshot.** It does not scroll, wait for a selector, or log in; a page behind a login needs the browser handoff first. The browser follows the environment's egress policy, which this package does not widen.
- **An SVG or HTML file is rendered from its text.** Resources it references by relative path are not copied next to the rendered copy, and HTML scripting stays disabled.
- **`look` always returns PNG.** JPEG and WebP inputs are decoded and re-encoded, and an animated GIF shows its first frame.
- **Output file names are content-derived.** Re-rendering an unchanged request overwrites its files; the package never deletes old renders.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/support.ts` holds the in-memory filesystem and scripted process seam used by the fixtures; `tests/composition.ts` boots a test-only `cordis.yml` through the Loader. `tests/look-support.ts` generates test images and scripts a DevTools endpoint for URL targets. `tests/render.e2e.ts` runs graphviz and matplotlib in `docker run` containers and skips without a container engine and `DSH_RENDER_E2E_IMAGE`.

</details>
