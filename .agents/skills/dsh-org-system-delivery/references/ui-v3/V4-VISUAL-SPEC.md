# Cantilune UI v4 — visual upgrade spec (binding; supersedes DESIGN-SPEC §3–§8 where they differ)

The owner reviewed v3 and judged it still "ugly, not modern, primitive": every button and box looks default, layouts are sparse grey tables, and charts are crude. Diagnosis from the lead's own review of v3 at 1440 (dashboards, automations, settings, home, work):
1. Surfaces are flat cream + hairline boxes. No depth, no material hierarchy; cards look like default bordered divs.
2. Type is timid: 13px everywhere, page titles barely heavier than body, numbers small. No display moments.
3. Almost monochrome. Accent appears as flat blocks; status chips are tiny pale pills; avatars are letter squares that look like placeholders.
4. Charts are default: flat lavender bars, step-shaped sparklines, no gradients, no hover tooltips, one chart per page, half-empty grids.
5. Layouts are sparse: wide empty areas, lists are plain table rows, no bento composition, no illustration or brand moments, empty states are an icon + text.
6. Controls are generic (buttons, selects, inputs, toggles) with no hover/press/focus finesse.
Target quality: Linear, Vercel dashboard, Raycast, Attio, Notion Calendar, Stripe dashboard, plus the component polish of Origin UI/coss, 21st.dev and affectUI. Modern, crisp, layered, colorful where it carries meaning, delightful but calm.

## 1. Material and depth
- Canvas `#F7F7F5` (light) / `#09090B` (dark). Panels `#FFFFFF` / `#111113`. Raised (cards on panel) `#FFFFFF` / `#18181B`. Sunken wells `#F2F2EF` / `#0C0C0E`.
- Hairline ring `rgba(15,15,20,.07)` / `rgba(255,255,255,.07)`; strong `.12`.
- Shadows (layered, light): `--sh-xs: 0 1px 2px rgba(16,24,40,.05)`; `--sh-sm: 0 1px 2px rgba(16,24,40,.04), 0 1px 3px rgba(16,24,40,.06)`; `--sh-md: 0 2px 4px -2px rgba(16,24,40,.06), 0 4px 8px -2px rgba(16,24,40,.08)`; `--sh-lg: 0 12px 16px -4px rgba(16,24,40,.08), 0 4px 6px -2px rgba(16,24,40,.03)`; `--sh-xl: 0 24px 48px -12px rgba(16,24,40,.18)`. Dark uses ring + darker, larger shadows (`rgba(0,0,0,.5)`) and a 1px top inner highlight `inset 0 1px 0 rgba(255,255,255,.04)` on raised surfaces.
- Cards = raised fill + ring + `--sh-xs`; interactive cards lift to `--sh-md` and translateY(-1px) on hover (160ms). This replaces "border-only boxes" everywhere.
- Radii: 6 (chips, kbd) · 8 (buttons sm, inputs) · 10 (buttons md, menu items) · 12 (cards, popovers) · 16 (panels, dialogs, sheets) · 20 (hero cards, onboarding) · full (avatars, pills, toggles). Concentric rule kept.

## 2. Typography (Inter + PingFang SC)
- Display 32/38 650 −0.025em (home greeting, onboarding, empty hero) · Page title 24/30 640 −0.02em · Section 16/24 600 −0.01em · Card title 14/20 600 · Body 14/22 400 · UI 13/20 500 · Meta 12/16 450 · Micro 11/14 500 Latin only.
- KPI numbers 30/36 650 tabular −0.02em; hero KPI 40/44. Units and deltas sit beside at 13px.
- Use weight and color (text-1 vs text-2 vs text-3) for hierarchy; never more than three text colors in a block.

## 3. Color system
- Accent (Space default): indigo `#4F46E5` with a subtle fill gradient for primary accent buttons `linear-gradient(180deg, #5B54F0 0%, #4F46E5 100%)` + inner top highlight `inset 0 1px 0 rgba(255,255,255,.18)` + `--sh-xs`. Soft tint `#EEF2FF`, text on tint `#4338CA`.
- Ink primary button: `#18181B` → hover `#27272A`, same inner highlight. Dark: `#FAFAFA` with `#09090B` text.
- Agent identity violet `#7C3AED` / tint `#F5F3FF`; agent avatars get a 1.5px ring in violet at 60%.
- Categorical palette (projects, Spaces, chart series, tags; each with tint + text variants, checked ≥4.5:1 for text on tint): indigo `#6366F1`, violet `#8B5CF6`, sky `#0EA5E9`, teal `#14B8A6`, emerald `#10B981`, amber `#F59E0B`, orange `#F97316`, rose `#F43F5E`, fuchsia `#D946EF`, slate `#64748B`.
- Status: success emerald, warning amber, danger rose, info sky, neutral slate; chips = dot + 12px 500 text on 10% tint with a 1px ring of the same hue at 20%.
- Human avatars: deterministic soft gradient by name hash from the categorical palette (two adjacent hues at 15–25% lightness tint) with 600 initials in the hue's dark text; agents: rounded square with a violet→indigo gradient and a glyph/initial in white, plus the ring. Support photo avatars.
- Gradients allowed only for: accent/primary button fill (very subtle), avatar backgrounds, chart area fills, the onboarding/welcome brand panel, and empty-state illustrations. No glow, no gradient text, no glass on primary surfaces.

## 4. Components (look and feel)
- Buttons: heights 28 (sm) / 32 (md) / 40 (lg, onboarding and dialogs' main action). Variants: primary (ink), accent (indigo gradient), secondary (white raised + ring + `--sh-xs`, hover tint), ghost, danger (rose), danger-soft, link. Icon-only round/square. Press = translateY(0.5px) + darker. Focus = 3px soft accent ring `0 0 0 3px rgba(79,70,229,.25)` + ring.
- Inputs/selects/textareas: 32/36px, raised white, ring, `--sh-xs`; focus = accent ring + soft halo; leading icon slot; inline clear; select uses a custom popover list with check marks, groups, search over 8 items.
- Segmented: sunken track r10, thumb white raised with `--sh-sm`, slides 200ms. Tabs (page): text + 2px accent indicator that slides; counts in tiny pills.
- Toggles: 36×20, accent fill with gradient, thumb with shadow, spring. Checkbox 16 r5 with animated check.
- Badges/chips: dot+text tinted (status), outline (neutral), solid (count). Count pills in nav: 18px high, 11px tabular.
- Tables: inside a card; header 36px sunken with 12px 500 text-2; rows 44px; hover tint; selected row accent tint + left 2px bar; rich cells (avatar stack, status chip, progress bar with %, sparkline, relative time); sticky header; column dividers none; first column 500.
- List rows: 52–56px with leading avatar/icon tile (32px, tinted by category), title + meta, trailing chips/time; hover reveals actions.
- Cards: header (title + subtitle + actions), body, optional footer; bento grid helpers (`span 1–4`, `row span`), consistent 16/20px padding.
- Page header: breadcrumb (12px), title row (24px title + status chip + actions right), description, optional tabs; sticky with a translucent panel background on scroll (backdrop blur 8px allowed for the sticky header only).
- Sidebar: workspace card at top (32px gradient tile + name + plan), search field with ⌘K, nav rows 32px with 16px icons; active row = raised white pill + `--sh-xs` + text-1 + icon in accent; hover = tint; section labels 11px 600 text-3; count pills; collapsible sections with chevrons; bottom usage card with a gradient progress bar; identity row.
- Empty states: a composed SVG illustration (moon/orbit motif built from tokens: concentric arcs, soft gradient discs, small object glyphs) 120–160px, title 16/600, one line, primary + secondary actions. Variants per domain (tasks, agents, automations, signals, dashboards, docs, inbox zero celebration).
- Skeletons: shimmer sheen on sunken shapes matching the final layout.
- Toasts: raised dark-ink pill-card (light mode) / raised elevated (dark), icon, title, action, progress line.
- Dialogs/sheets: r16, `--sh-xl`, header with title + description, footer actions right, scrim `rgba(9,9,11,.45)` with 2px blur.
- Command palette: r16, `--sh-xl`, 640px, grouped results with icon tiles, kbd hints, preview pane.

## 5. Data visualization kit (`src/ds/charts/`, pure SVG + React, no dependencies)
Every chart: responsive (ResizeObserver), tokens only, animated entrance (path draw 600ms / bar grow 400ms ease-out, staggered; disabled under reduced motion), hover crosshair/highlight with a tooltip card (raised, ring, `--sh-lg`, values tabular, series swatches), accessible (role="img", aria-label summary, visually-hidden data table), legends as clickable chips that toggle series, zh/en number and date formatting via i18n, empty and loading states.
Charts required: AreaChart (smooth monotone curves, gradient fill 24%→0, multi-series, stacked option, comparison dashed series), LineChart, BarChart (vertical/horizontal, grouped/stacked, rounded 4px tops, value labels optional), BarList (ranked horizontal bars with labels + values, like Tremor), DonutChart (rounded segment caps, center total/label, hover segment expands), RadialProgress / Gauge (gradient arc), Sparkline (smooth, gradient fill, end dot), Heatmap (calendar contribution grid, rounded 3px cells, 5-step scale), Tracker (uptime/run-status bars), Funnel (hiring pipeline), RadarChart (scorecard), ProgressBar (gradient, segmented variant), KPI card (label, big number, delta badge good/bad, comparison text, mini sparkline or bar). Gridlines dashed 1px at 6% ink; axes 11px text-3; no chart borders.

## 6. Layout patterns
- Home: greeting display line + date; bento grid: Needs-you card (list with actions), Today timeline card, KPI row (4 KPI cards with sparklines), Agent activity card (live avatars + status), Signals card, Goals progress card (radial), quick capture as a prominent raised input with ⌘K hint.
- Dashboards: bento grid with mixed card sizes; at least 6 chart types across the seeded dashboards; no half-empty rows (grid auto-fills; span rules).
- Detail pages: header + 2-column (main 2/3, side 1/3 properties card).
- Org chart: dot-grid canvas, nodes as raised cards with avatar stack and colored circle stripe, smooth bezier connectors, mini-map, zoom controls card.
- Entry/onboarding: split screen with a rich brand panel (gradient, moon/orbit illustration, product promise, social proof) and a crisp form card.

## 7. Motion
Keep v3 tokens; add hover lift 160ms, thumb slides 200ms spring-like `cubic-bezier(.34,1.3,.64,1)` for toggles/segmented, number count-up 600ms for KPIs, chart entrance as above, list stagger 30ms (max 8). Reduced motion: no transforms, 80ms fades.

## 8. Mapping to code
Token names stay `--dsw-*` (values change) plus `--dsx-*` additions (shadows, palette, chart). The chart kit lands as a new shared package candidate (`ui-primitives/charts` or a new `ui-charts` primitive module); record that in each screen's meta. Everything else as in LAB-ARCH.md.
