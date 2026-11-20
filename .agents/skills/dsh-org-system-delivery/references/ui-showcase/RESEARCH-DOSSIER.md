# Cantilune UI Redesign: Research Dossier

Source legend used throughout:
- [F] = read from a fetched page this session (URL given in Section 0).
- [S] = from a web search summary (secondary).
- [K] = my own prior knowledge of the product or standard; not re-verified this session. Treat as opinion until checked in the live product.

Cantilune has many dense, state-heavy surfaces (agents with heartbeat/autonomy/budget, requisitions, approvals, automations). The main design risk is not a lack of polish on any one screen but the lack of one coherent system carrying density, status and trust signals across all of them. The recommendations below optimise for that.

---

## 0. Sources actually read

Fetched [F]:
- https://www.radix-ui.com/colors/docs/palette-composition/understanding-the-scale
- https://linear.app/now/how-we-redesigned-the-linear-ui
- https://vercel.com/geist/colors
- https://react-aria.adobe.com/
- https://base-ui.com/react/overview/quick-start
- https://ui.shadcn.com/docs
- https://www.radix-ui.com/themes/docs/overview/getting-started
- https://www.radix-ui.com/colors/docs/overview/usage (dark mode section only)
- https://linear.app/docs/inbox
- https://raycast.com/blog/a-fresh-look-and-feel
- https://fluent2.microsoft.design/ (landing only; no principles text)
- https://primer.style/product/getting-started/ (partial)
- https://lucide.dev/guide/
- https://developer.chrome.com/docs/css-ui/css-color-mix
- https://smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/
- https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html

Search [S]: Material 3 Expressive (secondary coverage), agentic UX patterns roundup.

Could not access (returned only a title, 404, or nothing): Material 3 Expressive blog, Apple HIG Sidebars and Motion pages (JS-rendered, title only), GOV.UK accessibility page (404), Carbon density page (404), Notion Calendar blog (404). For those, statements are [K]. I did not fetch pages for Height, Notion, Things 3, Arc, Vercel dashboard, Stripe, Superhuman, Cursor, Claude desktop, ChatGPT, Slack, Discord, Asana, Plane, Attio, Figma, Zed, Ark UI, Mantine, Phosphor, Tabler, fonts. Those sections are [K] and flagged. The caller should treat them as informed opinion and spot-check the live products.

---

## 1. Product references and what to learn

### 1.1 Linear [F for redesign and inbox, K for the rest]
- Their redesign goal was less visual noise, better alignment, more hierarchy and density in navigation, evolving rather than tearing down. Lesson for us: the redesign should be an evolution of an IA we already have (the 7:13 nav/workspace split), not a rethink of every flow. [F]
- Colour generated from three inputs (base, accent, contrast) in a perceptual space (LCH) instead of ~98 hand-set variables; the contrast knob also yields high-contrast accessibility themes. Lesson: define our theme as a function of few inputs, in OKLCH, and generate surfaces and elevation from lightness steps. [F]
- Inter Display for headings, Inter for body: a single family with optical-size personality. [F]
- Process: prototype in code early, feature-flagged rollout, daily designer-engineer pairing, six weeks overall. Lesson: ship the redesign behind a flag, route by route. [F]
- Inbox: Priority tab, J/K movement, U read/unread, H snooze, Backspace delete, G-then-I go-to, right-click property edit, quick search within the inbox, cap of open notifications. Lesson: our inbox/approvals triage should copy this vocabulary exactly (J/K, E/Backspace, H, U), since muscle memory transfers. [F]
- [K] Issue peek, list/board/timeline/graph via display options, compact status glyphs (a small circle that fills as work progresses), sparse colour reserved for status and priority. Cycles and project health updates are good templates for our goals and agent scorecards.

### 1.2 Height [K]
- Chat-like task discussion attached to each task, with AI-assisted triage. Lesson: tasks and chat should share a thread component so a task conversation with an agent looks identical to a channel thread.

### 1.3 Notion [K]
- Block model, databases with multiple views over the same data, inline slash commands. Lesson: our project/task/goal lists should be one "collection view" component with switchable layouts (list, board, timeline, graph) and saved views. Avoid Notion's weakness: page-level chrome that dilutes density.

### 1.4 Things 3 [K]
- Calm, generous whitespace, a restrained type hierarchy, "Today / Upcoming / Anytime / Someday" as a minimal temporal model, a magic-plus quick entry, delightful drag animation. Lesson: Home/Today should be calm and single-column with a clear "today" list; microinteraction polish (springy checkbox completion, drag lift) is where "extremely polished" is felt.

### 1.5 Arc [K]
- Vertical sidebar with pinned items above a divider, spaces with their own accent colour, split view. Lesson: Spaces in Cantilune can carry a per-Space accent hue (one OKLCH hue rotation), shown subtly in sidebar header and focus ring, so context is always legible.

### 1.6 Raycast [F]
- One central command bar handles almost everything; a bottom action bar shows context-specific actions with their shortcuts so users learn them over time; restrained, heavier-stroke outline icons; compact mode. Lesson: the command palette is a primary surface, and an "action bar" footer showing shortcuts for the selected item is a cheap, strong discoverability pattern. [F]

### 1.7 Vercel / Geist [F colours, K rest]
- Ten-step scales (100 to 1000) with explicit roles: 100-300 component background default/hover/active, 400-600 borders, 700-800 solid backgrounds, 900-1000 text; two page backgrounds; an alpha gray scale. Lesson: the role-per-step mapping is the real value; we should publish ours as tokens with names that state the role. [F]
- [K] Monochrome-first UI with near-black/white, hairline borders, tight tabular numerals, and status shown by tiny dots. Geist Sans/Mono fonts are open source.

### 1.8 Stripe dashboard [K]
- Information density with excellent hierarchy: key numbers large, secondary meta muted, tables with sticky headers, copy-able ids, side-panel detail drawers that preserve list context, test-mode banner. Lesson: scorecards and budget views should follow Stripe's "big number, delta, sparkline" tile and its detail-drawer pattern; and a persistent environment banner pattern fits our "simulation/dry-run" states.

### 1.9 Superhuman [K]
- Keyboard-first, instant (target well under 100ms per action), inbox-zero framing, split inbox, undo toast on every destructive action, hints that teach the shortcut when you click. Lesson: every mouse action in inbox shows its shortcut in the toast or tooltip; latency budget is a design requirement.

### 1.10 Cursor [K]
- Agent diffs presented inline with accept/reject per hunk, plan before act, checkpoints, model/mode picker in the composer, background agents. Lesson: approvals for agent work are best shown as a reviewable diff/preview with per-item accept/reject, not a yes/no modal.

### 1.11 Claude desktop and ChatGPT [K]
- Streaming text with a stable scroll anchor, collapsible tool-call blocks, artifact side panel, thinking indicators that are brief and non-skeuomorphic, a composer that grows and holds attachments and mode controls. Lesson: our agent chat should have a collapsed "N tool calls" summary row by default that expands to see arguments and results, and a side panel for deliverables/evidence.

### 1.12 Slack and Discord threads [K]
- Channel list grouped with unread weight (bold plus count), thread replies in a right pane, mentions, reactions, presence dots on avatars. Lesson: channels need unread semantics (bold = unread, badge = mention), and an agent's presence dot should be identical to a human's, with a distinct shape cue (ring vs disc) so colour is not the only signal.

### 1.13 Asana [K]
- Strong project overview with milestones, workload view for capacity, goals linked to work with automatic progress roll-up, rules builder in "trigger / condition / action" form. Lesson: our automations builder should use the same three-slot sentence layout and our goals should roll up progress from linked tasks with a visible "manual override" marker.

### 1.14 Plane [K]
- Open-source Linear-like tracker: cycles, modules, layouts (list, kanban, calendar, spreadsheet, gantt). Lesson: confirms the five-layout set; its open design gives us reference for gantt dependencies.

### 1.15 Attio [K]
- Table-first CRM that feels like a spreadsheet crossed with Notion: typed columns, inline editing, record side peek, soft colour chips, compact density. Lesson: typed attribute columns with inline edit are the right model for requisitions, agents roster and task tables; chips use low-saturation tinted backgrounds with step-11 text.

### 1.16 Figma [K]
- Multiplayer cursors and presence, property panel with dense but grouped controls, scrubbable numeric fields, comment pins. Lesson: presence of both humans and agents on the same object (who is looking at or editing this task) is valuable; use avatar stacks in the header.

### 1.17 Apple HIG apps (Mail, Notes, Reminders, Calendar) [K; HIG pages not retrievable]
- Sidebar for navigation only, grouped with section headers, collapsible; content in a list column; detail in a third column; toolbars with minimal, consistent icons; system vibrancy. Lesson: three-column mental model (nav, list, detail) is the most proven for triage apps; stick to nav-only sidebar items (no inline actions that are not navigation).

### 1.18 Notion Calendar / Cron [K]
- Keyboard-first time blocking, multiple calendars overlaid, a quick "find a time" and a compact left rail with mini-month, joining calls from a menu bar. Lesson: Planner time blocking should support dragging tasks onto the grid, with tasks shown as blocks coloured by project, and a mini-month in the rail.

### 1.19 Zed [K]
- Native-feeling, extremely fast, restrained theme system with a JSON theme schema, collaboration presence in the titlebar. Lesson: performance is part of aesthetics; adopt a "no jank" budget (see Section 3.8).

### 1.20 GOV.UK [K]
- Plain language, one thing per page for forms, error summary at top linked to fields, very visible focus (thick yellow outline with dark underline), no reliance on colour alone. Lesson: borrow focus visibility and the error-summary pattern for onboarding, requisition and offboarding wizards.

### Cross-cutting takeaway from all references
The best products share five traits: (1) one dominant neutral palette with colour reserved for meaning, (2) a three-pane layout with a quiet sidebar, (3) keyboard-first everything with discoverable shortcuts, (4) fast optimistic updates with undo instead of confirmation dialogs, (5) microinteraction polish on a few high-frequency actions (complete, drag, send, open). Cantilune should chase those five rather than decoration.

---

## 2. Design systems, component libraries, icons, fonts

### 2.1 Headless primitives (behaviour and accessibility)

| Option | Facts | Verdict |
|---|---|---|
| Radix Primitives / Themes | Themes is pre-styled; setup is one package, a stylesheet and a Theme wrapper; props accentColor, grayColor, radius, scaling; ThemePanel for live tuning. [F] | Do not adopt Themes wholesale (its CSS fights CSS modules and our tokens). Adopt Radix Colors as the palette source and Primitives where needed. |
| React Aria Components | 50+ unstyled components; ARIA Authoring Practices behaviour; tested with screen readers; 30+ locale translations, 13 calendar systems, RTL; keyboard multi-select, typeahead, accessible drag and drop, table column resizing; state exposed as data attributes (data-pressed, data-selected); focus rings only for keyboard users. [F] | Best fit for us. Data attributes pair naturally with CSS modules. Its calendar/date picker, table, drag and drop and listbox cover planner, inbox lists and boards. Strong i18n helps Chinese locale. |
| Base UI | Single package `@base-ui/react`, ~37 components (Dialog, Menu, Popover, Select, Combobox, Tabs, Toast, Scroll Area, Meter, Progress, Toolbar…), unstyled, any styling approach incl. CSS Modules, tree-shakable, recommends `isolation: isolate` on app root for popups. [F] | Strong second choice; smaller surface than React Aria (no calendar, table, drag). Fine for popups and form fields if we already like its API. Pick one headless family to avoid two focus models. |
| shadcn/ui | Not a library but a distribution model: you copy component source into your repo with a CLI and own it; "open code, composition" principles. [F] | Imitate the philosophy (we own our components, composition over props), not the dependency: it is Tailwind plus Radix oriented and would introduce a second styling system. |
| Ark UI, Mantine | [K] Ark is state-machine headless (Zag). Mantine is full styled library with its own theming and CSS modules support. | Skip. Mantine would impose a competing token system; Ark overlaps React Aria. |

Recommendation: adopt **React Aria Components** as the single headless layer, style with **CSS modules driven by our own tokens**, and keep a thin in-repo `ui/` kit (shadcn-style ownership). Warranted dependencies: `react-aria-components` (or Base UI as the alternative), `@radix-ui/colors` (only as palette seed; or generate our own OKLCH steps and drop the dependency), an icon package (Lucide), `@dnd-kit` is NOT needed if React Aria drag and drop suffices, plus a virtualiser (`@tanstack/react-virtual`) for long lists and a small chart helper only if the existing chart code cannot reach the needs (prefer hand-rolled SVG for sparklines). Check against the repo's dependency policy (prefer maintained dependencies over hand-rolling when they delete owned code) and the client i18n gate (all copy via dictionaries; React Aria's built-in strings are locale-aware).

### 2.2 Visual systems to imitate
- **Geist**: role-named steps and the monochrome-first, hairline-border look. [F]
- **Radix Colors**: 12 steps grouped by purpose: 1-2 app and subtle backgrounds; 3-5 interactive component background (rest, hover, pressed/selected); 6-8 borders (6 separators, 7 subtle interactive border, 8 strong border and focus ring); 9-10 solid backgrounds (9 purest accent, 10 its hover; a few hues like Sky, Mint, Lime, Yellow, Amber need dark text on step 9); 11-12 text (low-contrast and high-contrast), designed to hit about Lc 60 and Lc 90 APCA against step 2. [F] This is the best-documented scale semantics available; **adopt the 12-step role model** as the structure of our tokens.
- **Primer (GitHub)**: strong separation of primitives, semantic tokens and components; accessibility from the start. [F partial] Imitate the three-layer token architecture (primitive, functional, component).
- **Carbon**: [K] explicit density via fixed row heights (compact 24/32/40/48) and layered backgrounds in "layers" (each nested container steps one layer). Imitate the layering model for panels inside panels.
- **Fluent 2**: [K, site had no principles text in fetch] cross-platform components, with accessibility tools (focus order, contrast checker). Borrow nothing visual; do borrow the idea of shipping focus-order annotations in design reviews.
- **Material 3 Expressive**: [S] expanded shape library with morphing, more type and colour options, spring-based motion that conveys spatial relations; Google cited 46 studies, 18k participants (press reports only). Imitate only the motion philosophy (spring, spatial continuity). Do not adopt the exaggerated shapes: they conflict with a dense, professional tool.
- **Apple HIG**: [K] purposeful motion, honour Reduce Motion with crossfades, sidebar for navigation only, recognisable icons with concise labels. HIG pages did not load; verify specifics.
- **GOV.UK**: [K] accessible patterns for forms and errors (see 1.20).

### 2.3 Icon sets
- **Lucide**: 1600+ icons, official React package, tree-shakable, SVG compressed. [F] Consistent 24px grid with 2px stroke by default (K), adjustable stroke. Recommended primary set: adjust stroke to 1.75 at 16px and 1.5 at 20px+ for optical weight (Raycast likewise favours simple outline icons with heavier strokes [F]).
- **Phosphor** [K]: six weights (thin to fill, duotone). Useful for a filled "active" state in the sidebar (outline when idle, fill when selected). Adoption would mean two sets; prefer Lucide and draw ~10 custom glyphs (agent, heartbeat, requisition, probation, circle/org) in the Lucide grid and stroke.
- **Tabler** [K]: 5000+ outline icons, same grid style; good fallback for missing icons, visually compatible with Lucide.
- **SF Symbols style** [K]: licensed for Apple platforms only; do not use the glyphs; imitate its weight/scale matching to text (icon stroke tracks font weight).
- Official plugin artwork is governed separately by the repo's plugin-artwork skill; toolbar and action icons are not in that scope.

### 2.4 Fonts (Latin and Chinese)
All [K]; verify licences before bundling.
- **Inter** (OFL, variable, optical size axis in v4): safest UI default; Linear uses Inter plus Inter Display for headings [F]. Use tabular numerals feature (`font-variant-numeric: tabular-nums`) for budgets and tables.
- **Geist Sans / Geist Mono** (OFL): crisp, slightly geometric; a good alternative to Inter if we want a distinct voice. Pair Geist Mono with Geist Sans.
- **Söhne-like** (commercial Söhne is not free): near-free analogues are Inter, Instrument Sans, or "Hanken Grotesk". Not worth the licence cost.
- **JetBrains Mono** (OFL): code and ids; ligatures off in tool output.
- **Chinese**: Noto Sans SC (OFL, widest compatibility, heavy download unless subset or system), **HarmonyOS Sans SC** (free for use per Huawei licence terms; verify redistribution), **MiSans** (free, with licence terms; verify). Recommended stack: Latin face first so Latin glyphs are Inter while Han falls to system or Noto: `"Inter Variable", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", system-ui, sans-serif`. Rely on system PingFang SC on macOS and Microsoft YaHei UI on Windows rather than shipping 4MB+ fonts; bundle only the Latin variable font (subset to Latin plus punctuation, ~100KB woff2). Use `font-feature-settings` carefully: CJK needs `line-height` ~0.1 larger than Latin and no italics (use weight or colour for emphasis).

---

## 3. Foundations

### 3.1 Colour science
- Build palettes in **OKLCH** (perceptually uniform lightness; hue stays more stable than HSL, same logic that led Linear to LCH theme generation [F]). CSS support: `color-mix()` works in Chrome 111, Edge 111, Firefox 113, Safari 16.2; default mixing space is oklab; supports hue interpolation for cylindrical spaces. [F] Electron and modern browsers are fine; keep a hex fallback only if the web build targets older engines.
- Structure: neutral scale (12 steps) plus one accent scale per theme plus semantic scales (success, warning, danger, info) plus a categorical set (for project/Space colours). Step meanings follow Radix (Section 2.2). [F]
- Light and dark are separate scales, not inversions; dark steps are tuned so step 2 is lifted slightly above step 1 (elevation = lighter in dark mode, shadow in light mode).
- Generating from inputs: `base hue`, `accent hue`, `contrast` (Linear model [F]). Provide three contrast levels: standard, higher (borders step +1, text step 12 on step 1), and forced-colors fallback.
- Semantic status colours (fixed meanings across the product): neutral/idle = gray; active/running = blue-indigo; success/healthy = green; waiting/needs-you = amber; failed/blocked = red; paused/probation = violet; budget-warning = amber to orange ramp. Never rely on hue alone: pair each with a glyph shape (check, clock, pause, x, dot).
- Contrast targets: WCAG 2.x 4.5:1 for body text, 3:1 for large text and UI component boundaries. APCA (advisory, WCAG 3 draft) Lc 60 for body-ish text, Lc 75 preferred for body, Lc 90 for fluent reading text; Radix step 11 is designed for about Lc 60 and step 12 for Lc 90 on step 2. [F for Radix claim; K for APCA bands]. Practical rule: ship text only from steps 11 and 12; muted/placeholder text is step 11 and never lower; disabled text is exempt but must remain distinguishable.
- Gotcha: some accents need dark text on step 9 (Sky, Mint, Lime, Yellow, Amber). [F] Our accent button text colour must be a token (`--on-accent`) chosen per hue.

### 3.2 Type scale
Base 14px for dense app text on desktop (13px compact), 16px on touch. Scale (ratio about 1.125 to 1.2, rounded):
| Token | Size/line | Use |
|---|---|---|
| `--text-2xs` | 11/16 | counters, kbd hints |
| `--text-xs` | 12/16 | meta, captions, table secondary |
| `--text-sm` | 13/20 | dense list rows, buttons |
| `--text-md` | 14/22 | body default |
| `--text-lg` | 16/24 | section titles, chat message body option |
| `--text-xl` | 20/28 | page titles |
| `--text-2xl` | 28/36 | Home greeting, empty-state heads |
| `--text-3xl` | 36/44 | onboarding/login hero only |
Weights: 400 body, 500 labels and row titles, 600 headings; avoid 700 in UI. Letter-spacing: -0.01em above 20px; 0 below. Numerals tabular in any column of numbers. Chinese: same sizes, line-height +2px, weight 400/500/600 only, no negative tracking.

### 3.3 Spacing rhythm
4px base with an 8px visual rhythm: `0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64`. Component paddings use 8/12/16; page gutters 24 (16 on mobile); row heights 28 (compact), 32 (default), 40 (comfortable), 48 (touch). Rule: icon-to-text gap 6, control-to-control gap 8, section gap 24.

### 3.4 Radius and elevation
- Radius scale: 4 (chips, kbd), 6 (inputs, buttons), 8 (cards, rows when selected), 12 (popovers, large cards), 16 (modals, sheets), full (avatars, presence dots, pills). Nested radius rule: inner radius = outer radius minus padding. Single `--radius-scale` multiplier mirrors Radix Themes' radius prop idea [F] so density/personality can be tuned in one place.
- Elevation: five levels. 0 canvas; 1 panel (1px hairline border, no shadow); 2 raised card (border plus 1px/2px soft shadow); 3 popover/menu (border plus 8px blur, 12% black); 4 modal (24px blur, 20% black plus scrim). In dark mode: raise lightness by one step per level and keep borders; shadows stay but are weak.
- Borders do the work; shadows are for floating layers only. Hairline = 1px at step 6 (alpha-based so it sits on any surface).

### 3.5 Glass and blur
Use sparingly: only for (a) the sticky top toolbar over scrolling content, (b) the command palette backdrop, (c) macOS-style translucent sidebar on desktop if the shell supports vibrancy. Rules: `backdrop-filter: blur(16px) saturate(1.2)` plus a 70-85% opaque surface colour; never place body text on glass without checking contrast at the worst-case background; provide an opaque fallback under `prefers-reduced-transparency` and when `backdrop-filter` is unsupported; do not blur large areas (performance on low-end GPUs).

### 3.6 Motion
- Durations: 80-120ms for hover/press feedback; 160-200ms for popovers, menus, tooltips; 240-320ms for panel/drawer/page shell transitions; 400ms max for emphasis. Exits are about 70% of entries.
- Easing: standard `cubic-bezier(0.2, 0, 0, 1)` for entrances (decelerate), `cubic-bezier(0.4, 0, 1, 1)` for exits, springs (stiffness about 400, damping about 32, mass 1) for drag settle, checkbox complete, and reorder. Material Expressive's spring philosophy supports spatial continuity [S]; the cubic-bezier approximations I saw online are not official, so use ours.
- Principles: motion explains cause and spatial relation; never animate layout properties on long lists (use transforms/opacity); stagger at most 20ms per item and cap at 6 items.
- Reduced motion: under `prefers-reduced-motion`, replace slides/zooms with 120ms crossfades, stop looping pulses (heartbeat) and replace with static state plus a timestamp, keep progress indication but not decorative motion. [K, consistent with HIG guidance on Reduce Motion]
- Streaming text: no per-character animation; append in chunks, keep scroll anchor if user has not scrolled up; show a single subtle trailing cursor.

### 3.7 Density modes
Three modes controlled by one `data-density` attribute: `compact` (row 28, text 13), `default` (row 32, text 14), `comfortable` (row 40, text 14 or 15). Carbon's fixed-row-height model is the template [K]. Touch/mobile forces 44 pixel hit targets (WCAG 2.2 minimum is 24x24 CSS px or sufficient spacing [F]; Apple recommends 44pt [K]; we should make 32px rows have hit areas padded to 24+ and interactive icons at least 28px). Density also scales icon size (14/16/18) and gaps.

### 3.8 Performance as aesthetics
Targets (propose, measure with the repo's performance gates): input to visual response under 100ms; route switch under 150ms for cached data; virtualise lists over 100 rows; skeletons only after 200ms delay; optimistic updates with rollback. Zed and Superhuman are the cultural reference [K].

---

## 4. Surface-by-surface patterns

For each: recommended pattern, key states, and references.

### 4.1 Sidebar and information architecture
- Three layers: **workspace/Space switcher** at top (avatar plus Space name plus accent hue; Arc-style per-Space colour [K]), **navigation** (about 7/20 of height by your 7:13 split: fixed core destinations such as Home, Inbox, Planner, Chat, Signals, Search) and **workspace list** (13/20: pinned, projects, circles, agents, channels as collapsible groups) with a scroll shadow between them. Use a draggable splitter between nav and workspace list, double-click to reset to 7:13.
- Items: icon 16, label 13/500, trailing count badge (mentions in accent solid; unread in neutral), hover reveals "+" or overflow. Selected item: step 4 background, step 12 text, 2px accent bar optional. Collapsible groups with persisted state; "Pinned" group at the top of workspace list with drag to reorder. Nav-only rule from Apple sidebars [K]: items navigate; actions live in a header "+" menu.
- Collapse modes: full, icon rail (48px), hidden (hover-edge peek); keyboard `Cmd+\` toggles. At narrow widths becomes a drawer; mobile uses a bottom tab bar (Home, Inbox, Chat, Plan, More).
- Search entry at top opens command palette; keyboard `G` then letter for go-to (Linear style [F]).
- States: loading (skeleton rows with real group titles), offline (thin banner at sidebar bottom with retry), many items (virtualised, with filter box appearing after 12 items).

### 4.2 Home / Today
Single column, max width 760px (Things 3 calm [K]). Sections in order: greeting plus date plus one-line org health ("3 things need you, 2 agents working"); **Needs you** (approvals, blocked, requisition decisions) as a compact stack; **Today** (tasks and time blocks); **Agents now** (strip of agent cards with live state); **Goals pulse** (2-3 progress rings); **Signals** (top 3). Each section collapses; empty sections vanish except Needs you which shows "All clear". Quick-add composer pinned at top (`C`). States: first day (guided checklist card), zero-agents, overdue pile (collapsible "Overdue, 5" with bulk reschedule).

### 4.3 Inbox triage (keyboard-first)
Use Linear's model exactly: J/K move, Enter open, `E` or Backspace archive/dismiss, `H` snooze (with presets), `U` toggle unread, `Cmd+A` select, `G I` go-to. [F] Two-pane: list left (row = icon by type, title, source, agent/human avatar, time), preview right. Tabs: **Priority** (approvals, mentions, blockers), **All**, **Snoozed**, **Done**. Approvals appear as rows with inline `Approve / Reject / Ask` buttons plus a diff/preview in the right pane. Toast on every action with Undo for 8s. Bulk actions bar on multi-select. Cap and "Inbox zero" empty illustration (small, abstract). States: loading skeleton rows, offline queue ("3 actions will sync"), error row-level retry. Teach shortcuts: tooltips and action bar footer [F Raycast].

### 4.4 Planner and calendar time blocking
Week view default, with day and month; left rail: mini-month, unscheduled tasks list (drag source), calendars toggles. Time grid: 15-minute snap, blocks coloured by project hue (step 3 bg, step 7 border, step 11 text), agent-owned blocks have a small agent glyph and dashed border while "proposed", solid when accepted. Drag from list to grid creates a block; `Cmd+Enter` schedules at next free slot. Conflict display: overlapping blocks side-by-side; capacity bar per day (hours planned versus available). Keyboard: arrows move block, `Shift+arrows` resize. Notion Calendar/Cron are the references [K, page not accessible]. React Aria offers calendar and date picker primitives with 13 calendar systems and RTL [F], which also helps lunar/regional needs. States: empty week, all-day lane, timezone change banner, agent-proposed-schedule review ("Accept all / edit").

### 4.5 Org chart and circles
Two views: **Tree** (top-down, collapsible, nodes as compact person/agent cards 220x64, humans circular avatar, agents rounded-square avatar plus presence ring) and **Circles** (nested/enclosed rounded rectangles for sociocratic/holacratic circles, role chips inside). Interaction: pan/zoom with minimap, `/` search focus, click node opens peek, drag to reassign with ghost preview and a diff summary ("Reports to changes from A to B; budget unchanged"). Avoid giant canvas by default: start with a list-with-indentation fallback (accessible tree grid, ARIA treegrid; React Aria Tree). Colour only by role type or Space, not by status; status is a small dot. Use SVG with CSS variables so theme works; keyboard navigation along edges.

### 4.6 Agent profile cards (presence, heartbeat, budget, autonomy)
Card anatomy (width 320, height auto):
1. Header: avatar (rounded square, hue from agent id), name, role chip, presence dot.
2. **Presence states**: `working` (blue dot, soft ring pulse 2s), `idle` (gray hollow dot), `waiting on you` (amber dot with tiny clock), `paused` (violet bars), `error` (red), `offline` (gray slashed). Shape differs per state (disc, ring, clock, bars, triangle, slash) so colour is not the only cue.
3. **Heartbeat**: a 24-tick strip of the last 24 beats (taller tick = successful beat, short gray = missed, red = failed), plus "last beat 2m ago, next in 3m". Under reduced motion no pulse; the strip is static. The strip is a sparkline, not a chart: no axes.
4. **Budget**: thin meter (6px) with spent/limit text (`$4.20 / $10.00 today`), amber at 75%, red at 95%, projected-burn tick mark; link "why" opens cost breakdown. Meter semantics for assistive tech (`role="meter"`).
5. **Autonomy dial**: segmented 4-level control (Observe, Propose, Act with approval, Act freely) as per Smashing's autonomy dial levels [F], with a one-line consequence under the active level ("Will ask before sending anything external"). Per-task-type override accordion.
6. Footer: current task line, open scorecard, message, pause.
Density variants: row (36px: avatar, name, state dot, mini budget bar), chip, card, full profile page with tabs (Overview, Work, Scorecard, Permissions, Activity/Audit, Settings).

### 4.7 Requisition, probation and scorecards
- **Requisition** = a stepped request to hire an agent/role: Role intent, Skills/tools, Autonomy and budget ceiling, Reviewer, Success criteria, Review summary. Use a stepper with a persistent right-hand "summary" card showing the resulting profile and cost projection (GOV.UK one-question-per-step clarity for long forms [K], but allow fast mode with all fields). Draft autosave. Approval stage shows approvers and SLA. States: draft, pending approval, approved, rejected with reasons, filled.
- **Probation**: timeline header (day 12 of 30), criteria checklist with live evidence links, trend sparkline for each criterion, a "confidence to confirm" summary (clearly labelled as estimate, with the evidence count behind it; calibrate according to the confidence-signal advice [F Smashing]). Actions: Extend, Confirm, Adjust autonomy, End. Decision requires a note.
- **Scorecard**: 4-6 metrics maximum, each as tile with big number, delta versus last period, sparkline, target marker; below, a table of evidence. Stripe tile model [K]. Avoid single composite score without breakdown.

### 4.8 Offboarding wizard
Steps: Reason, Handover (select successor or archive; list of open tasks/threads/schedules with per-item destination), Access and budget (revoke credentials, release remaining budget, show what will stop), Knowledge (export memory/notes), Review and confirm (type the agent name to confirm only for irreversible parts). Always show what is reversible (archive 30 days) versus irreversible. Final screen shows a receipt and Undo window if applicable. Per Smashing: state undo deadlines explicitly. [F] Destructive button uses danger scale and appears only on last step.

### 4.9 Chat with agents
- Layout: channel or thread timeline, composer at bottom, right panel for thread/evidence/context. Messages are not bubbles for agents/humans in channels (Slack-like rows: avatar, name, time, content); in 1:1 agent chat, assistant text is full-width without bubble and user messages are subtle tinted blocks (Claude/ChatGPT style [K]).
- Agent message anatomy: streaming markdown; **collapsed tool-call group** ("Used 4 tools, 3.2s") expandable to name, arguments, result; **thinking** row brief and collapsible; **citations** as numbered footnote chips opening source preview; **approval card inline** (what, why, scope, cost, Approve/Edit/Reject; keeps the plan's step list, per Intent Preview [F]); **artifact/deliverable card** that opens the side panel.
- Threads: reply count chip opens right pane; thread keeps same components. Mentions `@agent` autocomplete with presence and autonomy level.
- Composer: auto-growing, attachments, slash commands, mode chip (Ask/Plan/Act mirrors autonomy), model and budget cap indicator, `Enter` send, `Shift+Enter` newline, `Esc` stops stream. Stop button replaces Send while streaming.
- States: streaming, stalled (no tokens 10s: "Still working..." with elapsed and cancel), tool error (inline red row with Retry), agent offline, rate/budget exceeded (inline banner with raise-budget action), history loading (virtualised, keep scroll anchor).

### 4.10 Automations builder
Sentence-style builder: **When** (trigger: event, schedule, webhook) → **If** (conditions, chips) → **Then** (actions, ordered, can include "ask an agent"). Rules (event-driven) and Schedules (time-driven) are tabs of the same list with shared run history; a rule row shows enabled switch, last run, success rate sparkline. Builder is a vertical flow of cards connected by a thin line (not a free canvas; Asana-style rules form [K]) with a right-hand "test with sample event" panel that shows predicted effects before enabling (dry run). Guardrails: per-automation budget cap and max runs per hour; show a "will act as: Agent X with autonomy: Propose" line. Run history table with filter, per-run trace. States: draft, disabled, failing (red banner with first error), paused by guard, over budget.

### 4.11 Goals and OKRs
Tree: Objective → Key results → linked work. Each KR: progress bar with target and current, confidence chip (on track/at risk/off track with last updated and who set it), auto-progress from linked tasks with a "manual" badge if overridden. Goal detail has updates feed (weekly check-ins with prompts, agents may draft). Visuals: horizontal bars and small rings; avoid dials. Timeline strip showing quarter and today marker. States: no KRs yet, stale (no update > 14 days badge), achieved (quiet check, no confetti by default).

### 4.12 Signals and news radar
Feed plus radar. Feed: cards with source favicon, title, 2-line summary, relevance tag (why this matters to you, tied to goals/projects), origin details (source, time, agent that filed it), actions (Save, Create task, Dismiss, Mute source). Radar view: concentric rings (Now/Soon/Watch) with dots by topic cluster, for scanning; ensure list equivalence for accessibility. Filters by topic and confidence. Rank explanation on hover ("matched Goal Q4 pricing"). Duplicate clustering with expandable "7 more sources". The repo recently moved feed navigation into Plugins; keep radar as plugin-contributed page that uses core components.

### 4.13 Dashboards and charts
Grid of tiles on 12 columns; tile = title, big number, delta, sparkline, optional drill-down. Chart rules: max 2-3 series, direct labels over legends, categorical colours from a validated colourblind-safe ramp of about 6 hues sourced from our semantic scales at step 9 with step 11 labels, gridlines at step 5-6 alpha, tabular numerals, tooltips following keyboard focus, a table-view toggle for every chart (accessibility), consistent time-range control with presets. Build charts with plain SVG for spark/bar/line; add a charting library only when axes with brushing are needed. Reference: Stripe/Geist [K]. Budget charts show forecast as dashed line and cap as a red threshold.

### 4.14 Project and task management
- One collection component, four layouts: **List** (grouped, inline-edit chips, 32px rows, Attio-like typed columns [K]), **Board** (columns by status, WIP counts, card shows title, assignee avatar, priority glyph, due chip, agent badge, drag with spring settle), **Timeline/Gantt** (bars, dependencies as thin elbow lines, today marker, zoom day/week/month, drag to reschedule with snapping), **Graph** (dependency/relationship graph with auto layout, filter to subgraph around selected, list fallback). Saved views, filters as removable chips, group/sort/properties in a Display popover (Linear-like [K]).
- Status glyph set: backlog (dashed circle), todo (circle), in progress (half), in review (three-quarters), done (check), canceled (x). Priority glyph: 4 bars.
- Bulk: multi-select with floating action bar; keyboard `X` to select, `S` status, `A` assign, `P` priority, `L` label (Linear-like [K]).

### 4.15 Task detail and peek with acceptance evidence
- **Peek** (right drawer 480px, keeps list visible, `Space` to preview, `Enter` to expand to full page [K Linear/Attio]). Sections: title, property grid (status, assignee human/agent, due, project, labels), description, **Acceptance criteria** checklist where each criterion has: state (unmet, met by agent, verified by human), **evidence** (links, diffs, screenshots, test results, log excerpt) shown as compact chips that open in the side viewer, who and when. "Mark complete" is disabled until required criteria are verified, or requires an explicit override with reason. Activity timeline merges comments, status changes, agent runs, tool calls (collapsed).
- Agent work attached to a task shows the run summary, cost, duration and "Review work" CTA leading to a diff/preview with accept/reject per item (Cursor-like [K]).

### 4.16 Command palette
Open with `Cmd+K`. Sections: Recent, Navigate, Create, Actions on current selection, Agents (message/ask), Settings. Fuzzy and typo-tolerant, shows shortcut at row right, `Tab` to refine into sub-commands (e.g., "Assign to" then pick), `Cmd+Enter` secondary action, footer action bar with context-sensitive actions and shortcuts that teach (Raycast [F]). Natural-language entry: "ask agent…" fallback row. Opaque or glass surface, 640px wide, max 8 visible rows, virtualised. States: no results (offer "Create task 'xyz'" and "Ask an agent"), loading remote results (inline spinner, local results appear immediately).

### 4.17 Settings
Two-level: left rail of sections (General, Appearance, Agents defaults, Autonomy and budgets, Notifications, Integrations, Keyboard, Language, Account, Advanced); content in cards with row-per-setting (label, helper text, control right-aligned). Changes apply immediately with a "Saved" micro-confirmation, except destructive ones. Search across settings. Appearance panel: theme (Light/Dark/System), accent hue, density, contrast, font size, reduced motion override, language (English / 简体中文). Keyboard shortcuts page with search and rebind. Show a live preview strip for theme and density.

### 4.18 Onboarding and login
- **Login**: centered card 400px; primary actions "Continue with browser" (opens external browser sign-in) and email; "What happens next" line. **External-browser return screen**: after launching the browser, the app shows a waiting state (not a spinner alone): headline "Finish signing in in your browser", the status steps (Opened browser, Waiting for approval, Signed in), a 5-minute timeout countdown in text, buttons: "Reopen browser", "Copy link", "Paste code" fallback, "Cancel". On return deep-link, animate to success and enter the app; if it fails show specific error (expired, denied, network) with one retry primary. Never leave a dead blank window; a web-hosted "You can close this tab" page must match the same visual language.
- **Onboarding**: 4 steps max: name your Space, choose a starting template (Solo, Small team, Agency), invite people or hire first agent (with default conservative autonomy "Propose"), tour via checklist card on Home rather than blocking modal. Skippable at every step.

### 4.19 Empty, loading, error, offline states
- Empty: one-line explanation, one primary action, one secondary link, small monochrome illustration (line art in step 7); contextual (never generic "No data").
- Loading: skeletons that match final layout after a 200ms delay; progress for long operations with step names; never a blank canvas.
- Error: inline first (field or row), then section banner, then full-page only for fatal; message states what happened, what is safe, what to do, includes error id copy button; follows repo error-handling guidance (localized, actionable, visible unknown outcomes).
- Offline: persistent slim banner, actions queued with visible "pending" markers, per-item sync state, no data loss.
- Partial failure: list items that failed remain with red marker and Retry.

### 4.20 Notifications and approvals
Notification channels: in-app toast (transient, max 3 stacked, bottom-right, 5s, pause on hover, action button, Undo variant 8s), inbox (persistent), OS notification for approvals only by default, email digest. Approval request anatomy (Smashing: intent preview, rationale, confidence, undo [F]): **What** (plain-language action), **Why** (tied to instruction or goal), **Scope and cost**, **Reversibility** (reversible / reversible until time / irreversible), **Evidence**, buttons **Approve, Edit, Reject, Ask question**; keyboard `Y`/`N`. Batch similar approvals ("approve 5 similar") with preview. Expiry and escalation shown ("expires in 2h; will ask Maya").

### 4.21 Mobile and responsive
Breakpoints: 480 / 768 / 1024 / 1280 / 1600. ≥1024 three-pane; 768-1023 two-pane with drawer sidebar; <768 single pane with bottom tabs and full-screen detail pushes; sheets from bottom for peeks. Touch targets ≥44px; hover-only affordances need touch alternatives (long-press, visible kebab); no fixed pixel truncation: use CSS ellipsis with title tooltips and ensure they work on focus (the repo's responsive-ui skill covers truncation/tooltip/focus during width changes). Use container queries for cards so the same card works in rail, grid and drawer. Safe-area insets for notched devices.

### 4.22 Accessibility
- Baseline WCAG 2.2 AA: contrast per Section 3.1; target size 24x24 CSS px minimum or spacing exceptions, inline links exempt [F]; focus visible on every interactive element: 2px solid step-8 accent ring offset 2px, plus high-contrast mode thicker (GOV.UK-like prominence [K]); keyboard operability for all drag operations (React Aria drag and drop is keyboard accessible [F]); status never by colour alone; live regions for streaming (polite, throttled) and toasts; `aria-busy` on loading; reduced motion and reduced transparency respected; forced-colors support (use system colours for borders/focus).
- React Aria's focus management: containment in overlays, restore on close, focus moves sensibly when list items are deleted; focus rings only for keyboard modality. [F] This directly fixes the commonest bug classes in triage lists.
- Language: lang attributes per message; CJK-aware line breaking (`word-break: normal; line-break: auto`; avoid `break-all`).
- Test: axe in unit/e2e, manual VoiceOver pass for chat, inbox, planner.

---

## 5. AI-native UX patterns

Source base: Smashing 2026 article [F] and a roundup of practitioner guides [S]; metrics there are illustrative benchmarks, not research results.

1. **Agent presence**: always visible, never ambiguous: identical presence component across sidebar, avatars, chat headers and profile (Section 4.6). Beyond "online", show *what it is doing* in one line ("Drafting reply to Acme, step 3 of 5").
2. **Heartbeat honesty**: a missed beat is shown as missed, not hidden; agent cannot appear "working" if last beat is stale beyond its window (switch to "unresponsive").
3. **Confidence**: display only where calibrated and useful; pair a number with scope ("good at: invoices; unsure: contracts") and a visual cue that raises scrutiny for low values. Gate approvals primarily by irreversibility and cost, not confidence alone [S]. Show "estimated" labels and evidence counts. Smashing suggests calibration (correlation of confidence and acceptance) as a metric [F]; plan telemetry for that.
4. **Sources and citations**: every claim from a source gets a footnote chip; every autonomous action stores inputs, tools, outputs, cost; "Why did it do that?" link on any agent action opens rationale tied to the instruction/pre-approval that licensed it [F Explainable Rationale]. The repo rule "model-visible implies logged" gives us the data; UI must expose it.
5. **Human-in-the-loop approvals**: Intent Preview with Proceed / Edit / Take over [F]; inline in chat plus mirrored in Inbox; batch approvals; expiry and escalation; approvals show context to avoid blind click-through [S].
6. **Autonomy dials**: four levels (observe, propose, act with confirmation, act freely within limits) per agent and per task type, defaulting low for new agents and increased only by explicit user action; the system may *suggest* raising autonomy after a clean record, but never auto-raise [F, S]. Track setting churn as signal.
7. **Cost and budget transparency**: cost shown before action when above a threshold (preview), running during, and total after; budgets as meters with forecast; hard stop behaviour explicit ("pauses at 100%, asks to extend"); per-agent and per-automation caps; currency formatting locale-aware.
8. **Undo**: design undo before the action [S]. Every agent action is in an audit list with status and Undo; show the deadline when an action becomes irreversible ("Undo for 15 min") [F]. Smashing's rule of thumb: if over ~5% of a task's actions get undone, suspend automation for that task [F]. Toast Undo for human actions too.
9. **Escalation pathway**: agent asks a clarifying question, offers options, or hands to a human; healthy escalation rate guidance ~5-15% [F]; design escalations as first-class inbox items, not chat noise.
10. **Streaming and waiting**: show plan first, then progress per step, then result; allow interrupt at any time; keep partial results.
11. **Honest failure**: agents report what they did and did not complete; unknown outcomes are flagged visibly (aligns with repo error-handling rule).
12. **Distinguishing agent from human content**: subtle badge plus avatar shape; agent-authored edits are attributable and revertible.

---

## 6. Synthesis

### 6.1 Twelve design principles for Cantilune
1. **Calm by default, loud only for meaning.** Neutral surfaces; colour reserved for status, accent and selection.
2. **One system, three layers of tokens**: primitive, semantic, component (Primer model [F partial]); no raw colours in components.
3. **Content before chrome.** Thin chrome, hairlines over shadows, collapsible sidebar, no persistent decorative panels.
4. **Keyboard first, mouse friendly.** Every action has a shortcut and shows it (Linear, Raycast, Superhuman).
5. **Instant and optimistic.** Perceived latency is a feature; undo instead of "are you sure".
6. **Humans and agents are peers on one canvas**: same avatars, threads, task properties, with distinct shape cues for agents.
7. **Autonomy is visible and adjustable.** The current level, budget and last heartbeat are never more than one glance away.
8. **Every agent claim links to its sources.** Click through to source, tools, cost, and the rule that permitted the action.
9. **Approvals carry context.** What, why, scope, cost, reversibility, evidence; never a bare yes/no.
10. **Density is a user setting, not a redesign.** Compact/default/comfortable from one attribute.
11. **Accessible and international from the start.** AA contrast, keyboard, reduced motion, CJK typography, all copy in locale dictionaries.
12. **Polish is concentrated, not sprinkled.** Spend craft on the high-frequency moments: complete a task, send a message, triage an item, approve an action, open the palette.

### 6.2 Proposed token set

Names use `--cl-` prefix suggestion; map onto the existing token system (rename rather than duplicate). Values are starting points in OKLCH; tune with a contrast checker (APCA and WCAG) before freezing.

**Neutral scale (cool-slightly-warm gray, hue about 260, chroma 0.008-0.015)**
| Step | Light | Dark | Role |
|---|---|---|---|
| gray-1 | oklch(0.995 0.002 260) | oklch(0.155 0.006 260) | app background |
| gray-2 | oklch(0.980 0.003 260) | oklch(0.185 0.007 260) | subtle surface (sidebar, cards) |
| gray-3 | oklch(0.955 0.004 260) | oklch(0.225 0.008 260) | component rest |
| gray-4 | oklch(0.935 0.005 260) | oklch(0.255 0.009 260) | component hover |
| gray-5 | oklch(0.910 0.006 260) | oklch(0.285 0.010 260) | pressed/selected |
| gray-6 | oklch(0.880 0.007 260) | oklch(0.325 0.011 260) | separators |
| gray-7 | oklch(0.840 0.008 260) | oklch(0.375 0.012 260) | subtle borders |
| gray-8 | oklch(0.760 0.010 260) | oklch(0.455 0.013 260) | strong border, focus ring base |
| gray-9 | oklch(0.600 0.012 260) | oklch(0.560 0.013 260) | solid neutral |
| gray-10 | oklch(0.550 0.012 260) | oklch(0.610 0.013 260) | solid hover |
| gray-11 | oklch(0.470 0.012 260) | oklch(0.780 0.010 260) | secondary text |
| gray-12 | oklch(0.220 0.010 260) | oklch(0.955 0.004 260) | primary text |

**Accent (default Cantilune indigo-violet, hue about 275; per-Space hue override)**
- `accent-3` oklch(0.950 0.030 275) / dark oklch(0.260 0.060 275)
- `accent-9` oklch(0.560 0.200 275) / dark oklch(0.620 0.190 275), `on-accent` white
- `accent-10` oklch(0.520 0.200 275) / dark oklch(0.670 0.190 275)
- `accent-11` oklch(0.470 0.170 275) / dark oklch(0.800 0.120 275)
- Generated by function from hue plus contrast, per Linear's approach [F].

**Semantic hues (same lightness/chroma pattern, step 9 about L 0.60-0.72)**
`success` hue 150, `warning` hue 75 (dark text on step 9), `danger` hue 25, `info` hue 235, `paused/probation` hue 300, `active/running` uses accent or hue 250.

**Semantic aliases**
`--bg-canvas`=gray-1, `--bg-surface`=gray-2, `--bg-raised`=white / gray-3 dark, `--bg-hover`=gray-4, `--bg-selected`=accent-3 or gray-5, `--border-subtle`=gray-6, `--border-default`=gray-7, `--border-strong`=gray-8, `--text-primary`=gray-12, `--text-secondary`=gray-11, `--text-disabled`=gray-9 at 70%, `--focus-ring`=accent-8, `--overlay-scrim`=oklch(0 0 0 / 0.40) light, / 0.60 dark.

**Spacing**: `--space-0..12` = 0,2,4,6,8,12,16,20,24,32,40,48,64.
**Radius**: `--radius-xs 4, sm 6, md 8, lg 12, xl 16, full 9999`, scaled by `--radius-scale`.
**Shadow**: `--shadow-1: 0 1px 2px oklch(0 0 0/.06)`; `--shadow-2: 0 2px 6px oklch(0 0 0/.08)`; `--shadow-3: 0 8px 24px oklch(0 0 0/.12), 0 0 0 1px var(--border-subtle)`; `--shadow-4: 0 24px 64px oklch(0 0 0/.20)`.
**Type**: families `--font-sans`, `--font-mono`; sizes per 3.2; weights 400/500/600.
**Motion**: `--dur-fast 100ms`, `--dur-base 180ms`, `--dur-slow 280ms`, `--ease-out cubic-bezier(.2,0,0,1)`, `--ease-in cubic-bezier(.4,0,1,1)`, `--spring-snappy` (stiffness 400 / damping 32).
**Layout**: `--sidebar-w 264`, `--sidebar-rail 48`, `--peek-w 480`, `--content-max 760` (home), `--row-h` by density 28/32/40, `--hit-min 24`, touch 44.
**Z-index**: base 0, sticky 10, dropdown 30, overlay 40, modal 50, toast 60, palette 70.
**Blur**: `--glass: blur(16px) saturate(1.2)`.

### 6.3 Component inventory with priorities

P0 (foundation, build first)
- Theme provider and token CSS (light/dark/contrast/density), Text, Heading, Icon wrapper (size/stroke by density), Button (primary, secondary, ghost, danger; icon-only), IconButton with tooltip, Input, Textarea, Select, Checkbox, Switch, Radio, Kbd, Tooltip, Popover, Menu/Dropdown, Dialog, Toast with undo, Tabs, Badge/Chip, Avatar (human/agent), PresenceDot, Skeleton, Spinner, Separator, ScrollArea with shadows, FocusRing utility, VisuallyHidden, Live region announcer.
P1 (shell and lists)
- AppShell (sidebar, splitter, peek drawer, responsive), SidebarGroup/Item, CommandPalette, ListRow (virtualised), Table (sort, resize, select, inline edit), Toolbar with filter chips and Display popover, EmptyState, ErrorState, OfflineBanner, Sheet/Drawer, Breadcrumbs, Pagination/infinite loader, SegmentedControl, ProgressBar, Meter, Sparkline, StatusGlyph, PriorityGlyph, DatePicker/Calendar, Combobox/Mention picker, ContextMenu, ShortcutHint/ActionBar.
P2 (domain)
- AgentCard (row/chip/card/profile), HeartbeatStrip, BudgetMeter, AutonomyDial, ApprovalCard, IntentPreview, ToolCallGroup, ThinkingRow, MessageRow, Composer, CitationChip, ArtifactCard, ThreadPane, AcceptanceCriteriaList with Evidence chips, TaskPeek, BoardColumn/Card, TimelineBar, GraphCanvas (with list fallback), OrgTree/CirclesView, Stepper/Wizard shell, RequisitionSummary, ScorecardTile, GoalTree/KRRow, AutomationBuilder (TriggerCard, ConditionChip, ActionCard), RunHistoryTable, SignalCard, RadarView, DashboardGrid/Tile, ChartPrimitives (Line, Bar, Donut), TimeBlock/PlannerGrid.
P3 (polish)
- Onboarding checklist card, tour spotlight, confetti-free success states, illustration set, keyboard shortcut sheet (`?`), theme editor panel (ThemePanel idea from Radix Themes [F]), density preview, motion playground in a dev-only gallery.

Process note: build a Storybook-like internal gallery route (or the repo's existing equivalent) with every component in all states, themes, densities and locales; use it as the gate and for visual regression snapshots.

### 6.4 Screen inventory (purpose and key states)

| Screen | Purpose | Key states |
|---|---|---|
| Login | Start sign-in | default, loading, error, offline |
| Browser sign-in return | Finish external-browser auth | waiting, success, expired, denied, timeout, paste-code fallback |
| Onboarding (4 steps) | Create Space, first agent | each step, skipped, error |
| Home / Today | Daily command center | first-run, normal, all-clear, overdue pile, offline |
| Inbox | Triage approvals, mentions, blockers | priority/all/snoozed/done, empty, bulk select, undo, offline queue |
| Planner | Time blocking | week/day/month, proposed blocks, conflicts, empty |
| Chat channel / DM / agent thread | Collaboration | streaming, tool call, approval inline, error, offline agent, budget exceeded |
| Thread pane | Side conversation | open, loading, long thread |
| Projects list / Project detail | Plan work | list/board/timeline/graph; empty; filtered empty; loading; error |
| Task peek / Task page | Do work, verify acceptance | unmet/met/verified criteria, agent run attached, override reason |
| Org chart | Structure | tree, circles, search, reassign preview |
| Agents roster | Manage workforce | grid/table, filter by state, empty |
| Agent profile | Know and control an agent | tabs; probation; paused; error; over budget |
| Requisition flow | Request new agent/role | steps, draft, pending approval, rejected |
| Probation review | Decide to confirm | in progress, ready, decision |
| Scorecards | Performance | tiles, trends, period selector, no-data |
| Offboarding wizard | Safely retire an agent | handover, revoke, export, confirm, receipt |
| Automations list / builder | Rules and schedules | draft, enabled, failing, dry-run results, run history |
| Goals | OKRs | tree, at risk, stale, achieved |
| Signals feed / radar | Awareness | feed, radar, cluster, empty, source muted |
| Dashboards | Metrics | tiles, drill-down, table toggle, loading |
| Command palette | Anywhere navigation | recents, results, no results, remote loading |
| Settings | Preferences, budgets, integrations | sections, search, saved, validation errors |
| Notifications center / toasts | Awareness | stacked, undo, persistent |
| Global states | Empty, error, offline, 404, permission denied, maintenance | each |

### 6.5 Suggested rollout (keep each step shippable)
1. Tokens plus theme provider behind a flag; replace raw values in existing CSS modules with semantic aliases.
2. Primitives kit on React Aria Components with the P0 list.
3. Shell: sidebar, palette, peek drawer, density and responsive.
4. Lists and inbox (highest-frequency).
5. Chat and approvals.
6. Agent/workforce surfaces.
7. Planner, dashboards, signals, automations.
8. Polish pass (motion, empty states, illustrations), then accessibility and i18n audit including Chinese typography check.
Each step updates keyless snapshots and the Web/Desktop visual checks required by repo policy.

### 6.6 Open questions for the design owner
- Final accent hue and whether per-Space hue is user-editable.
- Whether to bundle fonts or rely on system CJK fonts (licensing and size).
- React Aria versus Base UI final pick (this dossier favours React Aria for calendar, table, drag-and-drop and i18n).
- Is the org chart canvas-based or list-first for v1.
- Confidence display: do we have calibrated signals today, or should confidence be omitted until we do?
- Shortcut scheme conflicts with desktop shell and OS-level keys (especially `Cmd+K`, `G` sequences).
