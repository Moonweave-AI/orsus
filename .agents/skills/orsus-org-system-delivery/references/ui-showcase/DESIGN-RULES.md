# Orsus UI v2 — binding rules for every screen

These rules fix the three problems found in v1: (1) it ignored the real Orsus theme and primitives, (2) the theme/accent was not designed, (3) boxes inside boxes with mismatched type and icons.

## 0. Source of truth
- Colors, radii, elevation, fonts come ONLY from `dsw/*.css` (copied unchanged from `packages/client/ui-theme/src/styles`) via `--dsw-*`. Never write a literal color except `#fff` on a filled accent/danger button and `rgba(0,0,0,.0x)` shadows copied from Orsus.
- Controls mirror `packages/client/ui-primitives`: Button md 36px/R12 and sm 28px/R8; Tag 11px capsule; Pill 24px; SegmentedControl R12 outer/R8 segment with 4px inset; SegmentedTabs; Switch 36×20; Menu R16 outer, R12 items; Modal R28; Toast; Tooltip; StateDot; DisclosureRow; PathLabel; HoverCard. Use the `dsx.css` classes (`.btn .tag .pill .seg .tabs .switch .menu ...`) that already encode these. Do not invent new control shapes.
- Radius scale: 4 / 8 / 12 / 16 / 20 / 28 only (`--dsw-radius-*`). Avatars and dots 50%, tags/pills 999px with `corner-shape: round`.

## 1. Flat surfaces — no box in a box
- Allowed container levels: page canvas → content. At most ONE tonal region (`.well`) per screen area, and nothing bordered or filled inside it except rows separated by hairlines.
- Separation tools, in this order: whitespace → hairline (`.hr`, `.rows`, 0.5px `--dsw-alias-border-l2`) → one tonal step (`--dsw-alias-bg-module-platform`) → elevation (only floating layers: menu, popover, modal, toast, the app window itself).
- Lists are `.rows` (hairline-separated rows), never one card per item. Stats are `.facts` (inline, divided by hairlines), never stat cards. Properties are `.kv`. Sections have a plain `.sec-head` and whitespace — no panel around them.
- A "card" is allowed only when the item is an independently draggable/openable object (board card, org-chart node). It then has a tonal fill OR a hairline, never both, and never contains another card, well, or bordered chip. Max one card level.
- Never pair a border with a shadow. Floating layers use `--dsw-elevation-panel` only (hairline is its first layer).
- The showcase presents the app window as ONE elevated surface on the page; nothing wraps it again. Documentation screens (principles/foundations/components) are plain page content, not a window inside a frame.

## 2. Color
- Neutral is Orsus warm cream canvas (`--dsw-alias-bg-base`) with the violet-tinted sidebar (`--dsw-specific-sidebar-fill`). Text uses label-primary/secondary/tertiary only (3 levels).
- Primary action = near-black `--dsw-alias-button-primary-fill` (Orsus default). Accent (Orsus violet `--dsw-alias-brand-accent`) is for selection, links, focus, progress and the single "go" action of agent-driven flows; at most one accent button per view.
- Status colors only mean status: success/warn/danger via `--dsw-alias-state-*`; accent doubles as "info/in-progress". Color is never decoration; icons are label-tertiary, current color when active.
- Per-Space accent: `body[data-accent]` presets (violet default, indigo, teal, green, amber, rose) rebind only the Orsus accent aliases; light and dark variants share lightness/chroma so contrast is stable. Text on filled accent is white and must be ≥ 4.5:1 (all presets checked).

## 3. Typography (one family, one scale)
- Text family is the Orsus system stack (SF / PingFang SC). No Inter, no mixed UI fonts. Orsus Display only for the wordmark and hero lines (`.t-brand`). Code: `--ds-font-family-code`.
- Scale only: 11 caption, 12 meta, 13 dense, 14 body, 16 title, 20 page, 28 display; line-heights 16/18/20/22/24/28/36; weights 400/500/600 (never 700). Page title 20/28 600; section head 14/22 500; row title 14 500; meta 12 tertiary.
- Numbers: `font-variant-numeric: tabular-nums` wherever digits align, update or compare (counts, dates, money, percentages). Number + unit stay in the same size; units use tertiary color (`.fact__v small`), not a smaller font.
- CJK + Latin/digits: set `text-autospace: normal` (already on body); never type manual spaces between Chinese and numbers/English. Punctuation inside Chinese text is full-width; English UI strings use sentence case.
- Never uppercase/letter-spaced labels. No gradient text except none. Max measure 68ch for prose.

## 4. Icons
- One set: 16px, stroke 1.5, round caps, `.ic`; 14 in dense/inline, 20 for empty states and onboarding, 24 only in hero. Icon color = label-tertiary at rest, current color when the row is active. Icon + text gap 6–8px, vertically centered via flex, never baseline-aligned.
- Icons are not placed in colored tiles. Icon-only buttons are 28/36 with tooltip + aria-label. Agents are marked by the rounded-square avatar, not by an icon badge.

## 5. Layout and density
- Sidebar 248px; app bar 48px; sidebar vertical split 7:13 (nav : workspace). Page content max 960 (reading) / 1200 (boards). 4px spacing grid. Row height from `--dsx-row-h` (32 compact / 36 default / 40 comfortable).
- Mobile: single column, sidebar becomes a drawer, rows keep ≥ 44px hit height, no horizontal page scroll.

## 6. Motion and state
- 100–200ms, Orsus ease; reduced-motion respected. Every async surface has loading (skeleton rows, never spinners alone), empty (one sentence + one action), error (notice + retry) states.
