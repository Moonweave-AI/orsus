---
description: "Domain pack design: Penpot MCP wiring, media/render/look atoms, W3C DTCG token and WCAG/APCA contrast tools, SVG asset checks, Agent Skills, role and duty templates, and a design rubric evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-design

English | [中文](README.zh.md)

## Summary

Domain pack design. The package bundles a profile overlay (`cordis.patch.yml`), a container image layer (`image/Dockerfile`) with Inkscape CLI, fonts, and headless browser libraries, a `pixi.toml` toolchain manifest, three read-only model tools for W3C DTCG design tokens, WCAG 2.1 / APCA contrast verification, and SVG asset hygiene, five bundled Agent Skills, role and duty charter templates, and a keyless deterministic evaluation suite run by `bench`. Publishing to shared Penpot or Figma design files is classified under the sensitive `publish` action class when `ctx.autonomy` is mounted.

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

Choose this pack for agents that create brand visuals, W3C DTCG design token systems, accessible color palettes, HTML prototypes verified through `render` and `look`, SVG icon sets, or styled slide decks and documents. Apply `cordis.patch.yml` to an agent profile to wire `@moonweaveai/cantilune-experimental-pack-design`, `@moonweaveai/cantilune-experimental-media`, `@moonweaveai/cantilune-experimental-render`, and the self-hostable Penpot MCP client; Figma MCP remains `disabled: true` by default until the owner confirms Dev seats (D10). List `@moonweaveai/cantilune-experimental-pack-design/suite` in the `suites` of `@moonweaveai/cantilune-experimental-bench` to measure the pack.

### Capability table

| Capability | Where | Status |
|---|---|---|
| DTCG token parser, validator, alias resolver, CSS/JSON export | `src/tokens.ts`, `design_tokens_validate` | W3C DTCG `$value`/`$type`, group inheritance, cycle detection, CSS & JSON export |
| WCAG 2.1 & APCA color contrast checker | `src/contrast.ts`, `design_contrast_check` | AA/AAA ratios for normal text, large text, and UI components, plus APCA Lc |
| SVG & SVGO asset hygiene inspector | `src/svg.ts`, `design_svg_check` | `viewBox`, dimensions, element budget, security checks, editor metadata, `currentColor` |
| Autonomy action classification | `src/index.ts` | Sensitive `publish` class for shared Penpot/Figma file publishing; `read` for validation tools |
| Bundled Agent Skills (5) | `skills/*/SKILL.md` | brand image sets, tokens from brief, HTML prototype critique, SVG icon set, slides and docs |
| Role & duty templates | `src/templates.ts` | `product-designer`, `design-systems-steward`; token audit, visual QA, and asset patrol duties |
| Atoms & MCP servers | `cordis.patch.yml` | `media`, `render`/`look`, `pack-design`, Penpot MCP (self-hostable); Figma MCP disabled by default |
| System tools & toolchain | `image/Dockerfile`, `pixi.toml` | Inkscape CLI, librsvg, fonts, Playwright/Chromium libs, Node/Python toolchain tasks |
| Evaluation suite & rubric | `eval/`, `src/rubric.ts`, `src/suite.ts` | 5 deterministic tasks, 4-dimension anchored rubric, keyless DTCG/WCAG/SVG grader |

### Configuration

`Config` fields configure token byte, depth, alias-hop, and count limits (`maxTokenJsonBytes`, `maxTokenDepth`, `maxAliasDepth`, `maxTokens`), the CSS custom property prefix (`cssVariablePrefix`), default WCAG level (`defaultWcagLevel`), APCA Lc minimums (`minApcaBodyLc`, `minApcaLargeLc`), SVG byte and element limits (`maxSvgBytes`, `maxSvgElements`), publish tool patterns (`publishToolPatterns`), and the Figma Dev-seat gate (`enableFigmaMcp`, default `false`). Invalid values fail at load with `PACK_DESIGN_CONFIG` before anything registers.

### Evaluation and latest results

`eval/rubric.json` defines four weighted dimensions (`token-validity`, `contrast-accessibility`, `svg-craft`, and `visual-hierarchy-spec`) with concrete 1/3/5 human-rated quality anchors. `eval/tasks.json` declares five tasks covering brand DTCG tokens, WCAG AAA dark palettes, 24x24 `currentColor` SVG icon sets, HTML prototype critiques, and projector-safe slide deck tokens. `src/suite.ts` grades finished answers deterministically without an LLM key using `validateDtcgTokens`, `checkContrastBatch`, `checkSvgAsset`, and anchored rubric section checks against `thresholds.minPassRate: 0.8` and `thresholds.maxCostUsd: 1.5`. No live model campaign run is recorded yet; unit tests verify the suite, rubric anchors, and deterministic grader.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/tokens.ts` validates W3C DTCG trees in two passes: collecting leaf entries with group `$type` inheritance while enforcing depth and count limits, then resolving `{a.b.c}` aliases with cycle detection and order-independent hop counting before type-specific validation and deterministic CSS/JSON export. `src/contrast.ts` parses hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`, and DTCG sRGB objects, composites translucent foregrounds over backgrounds, and computes WCAG 2.1 relative luminance contrast and APCA-W3 (0.0.98G-4g) signed `Lc`. `src/svg.ts` checks root structure, `viewBox` and aspect ratios, forbidden script/event/external-URL patterns, Inkscape/editor metadata, and optional `currentColor` compliance. `src/index.ts` registers all three tools with `read` effect attestations, classifies publish tool calls under `publish` on `ctx.autonomy`, and mounts all five bundled skills on `ctx.skills`. `src/suite.ts` loads `eval/manifest.json` synchronously for the default `PackSuite` export (avoiding module-scope `await`) and also exports `loadDesignPackSuite` over `bench`'s `loadPackSuite`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend this scaffold.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.
- [Render and look](../../experimental/render/README.md): rendering HTML, SVG, diagrams, and PDF pages for visual critique.
- [Media generation](../../experimental/media/README.md): provider-backed `image_generate` and `image_edit` tools.

<a id="model-experience"></a>
## Model Experience

### Design validation tools

#### What the model sees

When mounted, the pack registers three read-only tools: `design_tokens_validate`, `design_contrast_check`, and `design_svg_check`. Each returns compact JSON diagnostics with concrete paths, contrast ratios, APCA Lc values, and optional CSS or flat JSON token exports.

#### Token effect

The three tool schemas add roughly 520 tokens to the tool block. Tool outputs stay compact unless a large CSS or JSON token export is requested.

#### KV Cache effect

The tools join the tool block once at plugin load, keeping existing prompt prefixes reusable. Each tool result appends to Session history without altering earlier messages.

### Bundled Agent Skills

#### What the model sees

When `ctx.skills` is mounted, five skills appear in the skill catalog: `design-brand-image-sets`, `design-tokens-from-brief`, `design-html-prototype-critique`, `design-svg-icon-set`, and `design-slides-and-docs`. Their full instructions load only when invoked.

#### Token effect

The five catalog listings add roughly 240 tokens total; individual skill bodies (~350–450 tokens each) load only on demand.

#### KV Cache effect

Catalog entries register once at mount and loaded skills append to Session history without invalidating prior prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-design` with an all-zero digest until the container image is built and its digest recorded.
- **No `pixi.lock`.** Run `pixi lock` against conda-forge when publishing the pack environment image.
- **Figma MCP is disabled by default.** Enabling Figma requires explicit owner Dev-seat confirmation (D10) and a configured credential; Penpot is the default self-hostable MCP target.
- **Contrast calculation supports sRGB inputs.** Non-sRGB DTCG color spaces (`oklch`, `display-p3`) pass structural token validation and require an sRGB or `hex` fallback for WCAG 2.1 / APCA contrast evaluation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
