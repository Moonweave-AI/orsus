---
description: "Render and look service and tools: mermaid, graphviz, d2, vega-lite, wavedrom, svg, html, latex, pdf-page, excalidraw, matplotlib, and plotly rendered inside the Session's environment to PNG or SVG attachments with located syntax errors, and images of files, pages, render results, URLs, and windows returned to the model."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-render

English | [中文](README.zh.md)

## Summary

Provides `ctx.render` and the model tool `render({ kind, source, options })`. A call writes the source into the workspace, runs the configured renderer command lines through the environment, and returns the PNG or SVG the renderer wrote as an attachment. A rejected source fails with `RENDER_SYNTAX_ERROR` and the line and column parsed from the renderer's own error output. The renderer never runs on the Host. The model tool `look({ target, size?, crop? })` returns an image of a workspace file, a PDF page, a render result, a URL, or a desktop window, and the skill `check-your-visual-work` teaches the loop.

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

Mount this plugin where Agents use isolated environments with the required renderers. Agents can render diagrams, charts, and documents and inspect the results.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-render'
  config:
    world: binding
```

| Field | Default | Meaning |
|---|---|---|
| `world` | `binding` | `binding` uses the calling Agent’s mounted isolated environment and its workspace. `realm` uses the plugin realm’s services and requires the deployment to isolate that realm. When no world answers, the call fails with `RENDER_ENVIRONMENT_UNAVAILABLE`. |
| `outputDir` | `.cantilune/render` | Workspace-relative directory for sources and outputs. |
| `graceMs` | `2000` | Time a finished renderer's process range gets to end before it is terminated. |
| `diagnosticBytes` | `32768` | Bytes of renderer stdout and stderr kept for diagnostics. |
| `limits` | `maxDimension` 4096, `maxDpi` 600, `maxScale` 4, `maxPages` 8 | Largest `width` or `height`, `dpi`, `scale`, and page count one request may ask for. |
| `defaults` | `png`, 1024x768, scale 1, dpi 144, background `white` | Values used for options the model omits. |
| `look` | `maxEdge` 1568, `maxBytes` 4 MiB, `maxSourceBytes` 32 MiB, `maxRounds` 3, `timeoutMs` 90000, `settleMs` 500, `viewport` 1280x800 | Bounds and limits of `look`: the largest edge and encoded size of a returned image, the largest file it reads, the rounds the skill allows, its time limit, the wait after a page loads, and the browser viewport for URL targets. |
| `renderers.<kind>` | built-in command lines | `commands.png` and `commands.svg` (lists of argv templates, at most 4 steps), `timeoutMs`, `maxSourceBytes`, `maxOutputBytes`, and `env`. |

Built-in commands use the renderer binaries listed in [defaults.ts](src/defaults.ts). A command override may use `{input}`, `{output}`, `{outputStem}`, `{intermediate}`, `{dir}`, `{format}`, `{width}`, `{height}`, `{scale}`, `{dpi}`, `{page}`, and `{background}`. An option applies when the renderer uses its placeholder. The built-in Excalidraw commands derive the output name from the input. Python renderers receive the output path in `RENDER_OUTPUT`.

Unknown keys, a malformed or escaping `outputDir`, a template with an unknown placeholder, an unreachable `{intermediate}`, a reserved or credential-like environment name, and out-of-range numbers fail at load before anything registers.

### Providing the environment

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

Register a custom provider when the deployment supplies its own isolated environment. The newest provider that can serve the calling Agent wins.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Request.** `resolve()` validates the source, format, options, and limits and fills omitted values from configuration. The output stem is `<kind>-<first 12 hex of the request hash>` unless the caller gives `name`. A later render with the same file name replaces that file.

**Execution.** The service checks canonical paths against the workspace and rejects dangling symbolic links on write paths. Renders that share an output directory within one environment run in sequence. One timeout covers environment acquisition, waiting for that directory, and rendering. Cancellation stops the renderer process range. Disposal waits for pending work to settle.

**Diagnostics.** A recognized diagnostic reports `RENDER_SYNTAX_ERROR` with the line and column when available. Other renderer failures report `RENDER_FAILED` with an exit status when available. The model receives these structured details without subprocess output or source excerpts.

**Outputs.** A PNG is returned as an image block. The SVG file block and its result metadata reference a sanitized attachment. The workspace path names the renderer’s output. Invalid, oversized, or unchanged outputs fail the call.

**Sanitization.** SVG and HTML sources are parsed with `parse5` and rewritten from an allowlist before a renderer reads them; SVG outputs are sanitized again for the attachment. Scripts, `foreignObject`, frames, event handlers, `javascript:` and other script URLs, and external references are removed, and the result reports the counts. `html` renders in headless Chromium with scripting disabled and returns a screenshot.

**PDF pages.** Each requested page becomes a PNG at `options.dpi`. A PDF can be the first render in a workspace. The service creates the output directory with a `.keep` file when it needs to create that directory for a PDF.

**Look.** Workspace targets must stay within the workspace and satisfy the source byte limit. The PDF source limit is checked after acquiring the render directory. A render reference first matches the full stem, preferring PNG over SVG, then tries the supplied extension as a filename when the stem has no matching output. Give the workspace path to select an exact file. URL screenshots use the caller’s environment browser and require confirmation that the screenshot tab closed. Window screenshots use the environment desktop for a bound Agent. The tool logs the image reference returned by the attachment store.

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

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-render) defines `render`. The model receives output paths, formats, byte sizes, page numbers where applicable, and the source path. PNGs appear as image blocks and sanitized SVGs appear as file references. A failed render reports its error code and the source location when available.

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

- **Realm mode trusts the deployment.** Mount `world: realm` only with isolated filesystem and subprocess services. The binding mode checks the calling Agent’s live environment.
- **Autonomy.** `look` uses the routine read class. An undeclared `render` call receives the default `external-send` classification.
- **The environment must ship the renderers.** None of the default commands is installed by this package; a missing binary fails with `RENDER_RENDERER_MISSING`.
- **Most error fixtures are not recorded from real renderers.** The Python and json5 fixtures are recorded; the Mermaid, Graphviz, D2, vega-lite, SVG, LaTeX, Excalidraw, and PDF fixtures reproduce the documented message format. The real-renderer e2e re-checks them where a container runtime and `DSH_RENDER_E2E_IMAGE` exist.
- **`html` is a screenshot of a local file.** Scripting is disabled in the default command line, so pages that need a script cannot be rendered.
- **Remote targets need an isolated binding.** A URL needs the environment browser. A window needs the environment computer-use provider. When the taint plugin is mounted, a successful URL screenshot marks the Session’s input untrusted.
- **URL targets are recorded in the call arguments.** Use URLs that can be stored in Session history. A screenshot shows the viewport after the load event and configured wait.
- **An SVG or HTML file is rendered from its text.** Resources it references by relative path are not copied next to the rendered copy, and HTML scripting stays disabled.
- **Image formats.** `look` shapes a PNG before storage. The attachment store may re-encode it. For animated GIFs, `look` shows the first frame.
- **Output file names are content-derived.** Re-rendering an unchanged request overwrites its files; the package never deletes old renders.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/support.ts` holds the in-memory filesystem and scripted process seam used by the fixtures; `tests/composition.ts` boots a test-only `cordis.yml` through the Loader. `tests/look-support.ts` generates test images and scripts a DevTools endpoint for URL targets. `tests/render.e2e.ts` runs graphviz and matplotlib in `docker run` containers and skips without a container engine and `DSH_RENDER_E2E_IMAGE`.

</details>
