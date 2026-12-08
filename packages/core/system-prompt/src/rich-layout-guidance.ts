/**
 * Model-agnostic system-prompt guidance teaching agents when to stay in plain
 * prose versus when to compose declarative rich layout blocks (`ui` fences),
 * Mermaid diagrams, or sandboxed HTML previews.
 *
 * @module @moonweaveai/orsus-system-prompt/rich-layout-guidance
 */

import type { Context } from '@moonweaveai/cordis'
import type { PromptSection } from './index.ts'

/** Centrally allocated section order value matching `SECTION_ORDERS.RICH_LAYOUT_GUIDANCE`. */
export const RICH_LAYOUT_GUIDANCE_ORDER = 9500

/** Stable prompt section name for rich-layout guidance contributions. */
export const RICH_LAYOUT_GUIDANCE_SECTION_NAME = 'orsus:rich-layout-guidance'

/**
 * Concise, high-aesthetic, model-agnostic instructions covering prose-first
 * restraint, canonical `ui` JSON widget schemas, Mermaid diagram conventions,
 * sandboxed HTML previews, and graceful plain-Markdown degradation.
 */
export const RICH_LAYOUT_GUIDANCE_TEXT = [
  '## Rich Layout & Visual Communication',
  '',
  'Default to crisp prose and standard Markdown for explanations, conversational answers, and short summaries.',
  'Use declarative rich layout blocks only when structured hierarchy, visual comparison, or interactivity materially improves scannability.',
  'Avoid decorative clutter: never wrap a single sentence in a card, never invent metrics, and keep every response understandable in plain Markdown.',
  '',
  '### Declarative `ui` JSON Blocks',
  'Emit strictly valid JSON (double quotes, no comments or trailing commas) inside a ` ```ui ` fence for:',
  '- `tabs`: switchable views or multi-angle comparisons (`{ "type": "tabs", "title"?, "tabs": [{ "label", "content"?, "blocks"?: [{ ... }] }] }`; ideal for language/platform variants, scenarios, or layered breakdowns).',
  '- `bento` / `grid`: responsive 2–4 column bento composition combining concise child blocks (`{ "type": "bento", "cols": 2|3|4, "items": [{ "span"?, "widget": { ... } }] }`; also accepts `"type": "grid"`, keep nesting shallow).',
  '- `comparison-matrix` / `data-table`: sortable, searchable multi-column comparison tables (`{ "type": "comparison-matrix", "title", "columns": [{ "key", "label", "align"?: "left"|"center"|"right", "format"?: "text"|"number"|"currency"|"percent"|"badge", "highlight"? }], "rows": [{ ... }] }`; also accepts `"type": "data-table"`).',
  '- `stat-grid`: KPI cards and optional `bar` | `horizontal-bar` | `line` | `progress` chart (`{ "type": "stat-grid", "title", "stats": [{ "label", "value", "delta"?, "trend"?: "up"|"down"|"neutral", "progress"? }], "chart"?: { "kind", "unit"?, "series": [{ "label", "value", "tone"? }] } }`).',
  '- `callout`: focused takeaways, trade-offs, or risk notices (`{ "type": "callout", "variant": "info"|"tip"|"warning"|"danger"|"note", "title"?, "body", "bullets"? }`).',
  '- `timeline` (or `roadmap`): ordered milestones or phase plans (`{ "type": "timeline", "title", "orientation"?: "vertical"|"horizontal", "items": [{ "title", "date"?, "status": "done"|"active"|"pending"|"blocked", "description"? }] }`).',
  '- `accordion`: expandable deep details, appendixes, or FAQs (`{ "type": "accordion", "title"?, "items": [{ "title", "body", "defaultOpen"? }] }`).',
  '- `diff`: before/after code or config comparison (`{ "type": "diff", "path"?, "view"?: "unified"|"split", "before", "after" }`).',
  '- `carousel`: multi-slide showcase or visual walkthrough (`{ "type": "carousel", "title"?, "slides": [{ "title", "image"?, "description", "caption"? }] }`).',
  '- `actions`: 2–4 high-value next-step prompt buttons (`{ "type": "actions", "items": [{ "label", "prompt", "variant"?: "primary"|"secondary" }] }`), or attach an `"actions"` array to any card above.',
  '',
  '### Diagrams & Interactive Previews',
  '- Use ` ```mermaid ` when flows, sequences, states, schedules, schemas, hierarchies, or XY trends read faster visually (`flowchart`/`graph` with `subgraph`, `sequenceDiagram`, `stateDiagram-v2`, `gantt`, `pie`, `erDiagram`, `classDiagram`, `mindmap`, `xychart-beta`). Keep node labels concise and free of raw HTML.',
  '- Use ` ```html-preview ` only for self-contained interactive micro-tools, calculators, or bespoke visualizations; style with `--dsw-*` CSS tokens for light/dark parity and never make external network requests.',
  '',
  '### Aesthetic Composition & Restraint',
  '- Lead with a concise executive summary in prose, then follow a clear visual rhythm: key metrics or `callout` -> primary structure (`tabs`, `bento`/`grid`, `comparison-matrix`/`data-table`, `timeline`, or `mermaid`) -> deep details in `accordion` -> optional `actions`.',
  '- Match primitive to intent: prefer 1–2 high-signal blocks per response over stacked widgets, keep labels scannable, align numeric columns right, and cap `bento`/`grid` nesting at one level.',
  '- Keep every response readable in plain text and CLI environments without relying on interactive controls to convey the main answer.',
].join('\n')

/** Ready-to-register system prompt section for rich-layout guidance (`interpolate: false` preserves literal JSON/Mermaid braces). */
export const RICH_LAYOUT_GUIDANCE_SECTION: PromptSection = {
  name: RICH_LAYOUT_GUIDANCE_SECTION_NAME,
  order: RICH_LAYOUT_GUIDANCE_ORDER,
  text: RICH_LAYOUT_GUIDANCE_TEXT,
  interpolate: false,
}

/**
 * Register the canonical rich-layout guidance section on `ctx.systemPrompt`.
 * @param ctx - Host or scoped Cordis context providing `systemPrompt`.
 * @returns Cordis effect disposer removing the section when disposed.
 */
export function registerRichLayoutGuidance(ctx: Context): () => void {
  return ctx.systemPrompt.section({
    ...RICH_LAYOUT_GUIDANCE_SECTION,
    order: ctx.systemPrompt.getSectionOrder('RICH_LAYOUT_GUIDANCE'),
  })
}

/** Reusable Cordis plugin registering {@link RICH_LAYOUT_GUIDANCE_SECTION} on `ctx.systemPrompt`. */
export const richLayoutGuidancePlugin = {
  name: 'rich-layout-guidance',
  inject: ['systemPrompt'] as const,
  apply(ctx: Context): void {
    registerRichLayoutGuidance(ctx)
  },
}
