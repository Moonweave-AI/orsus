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
  '- `stat-grid`: KPI cards and optional `bar` | `horizontal-bar` | `line` | `progress` chart (`{ "type": "stat-grid", "title", "stats": [{ "label", "value", "delta"?, "trend"?: "up"|"down"|"neutral", "progress"? }], "chart"?: { "kind", "unit"?, "series": [{ "label", "value", "tone"? }] } }`).',
  '- `data-table` (or `comparison-matrix`): sortable, searchable tables (`{ "type": "data-table", "title", "columns": [{ "key", "label", "align"?: "left"|"center"|"right", "format"?: "text"|"number"|"currency"|"percent"|"badge", "highlight"? }], "rows": [{ ... }] }`).',
  '- `timeline` (or `roadmap`): ordered milestones (`{ "type": "timeline", "title", "orientation"?: "vertical"|"horizontal", "items": [{ "title", "date"?, "status": "done"|"active"|"pending"|"blocked", "description"? }] }`).',
  '- `callout`: focused takeaways or risk notices (`{ "type": "callout", "variant": "info"|"tip"|"warning"|"danger"|"note", "title"?, "body", "bullets"? }`).',
  '- `diff`: before/after comparison (`{ "type": "diff", "path"?, "view"?: "unified"|"split", "before", "after" }`).',
  '- `grid` (or `bento`): responsive 2–4 column layout combining concise child blocks (`{ "type": "grid", "cols": 2|3|4, "items": [{ "span"?, "widget": { ... } }] }`; keep nesting shallow).',
  '- `accordion`: expandable deep details or FAQs (`{ "type": "accordion", "title"?, "items": [{ "title", "body", "defaultOpen"? }] }`).',
  '- `carousel`: multi-slide gallery (`{ "type": "carousel", "title"?, "slides": [{ "title", "image"?, "description", "caption"? }] }`).',
  '- `actions`: 2–4 high-value next-step prompt buttons (`{ "type": "actions", "items": [{ "label", "prompt", "variant"?: "primary"|"secondary" }] }`), or attach an `"actions"` array to any card above.',
  '',
  '### Diagrams & Interactive Previews',
  '- Use ` ```mermaid ` when flows, sequences, states, schedules, schemas, hierarchies, or XY trends read faster visually (`flowchart`/`graph` with `subgraph`, `sequenceDiagram`, `stateDiagram-v2`, `gantt`, `pie`, `erDiagram`, `classDiagram`, `mindmap`, `xychart-beta`). Keep node labels concise and free of raw HTML.',
  '- Use ` ```html-preview ` only for self-contained interactive micro-tools or visualizations; style with `--dsw-*` CSS tokens for light/dark parity and never make external network requests.',
  '',
  '### Graceful Degradation',
  'Pair rich blocks with a brief prose lead stating the core conclusion so plain-text and CLI consumers still receive the complete answer.',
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
