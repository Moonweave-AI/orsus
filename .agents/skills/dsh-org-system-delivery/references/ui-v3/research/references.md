# Cantilune UI v3 — reference research

Researched 2026-11-19 with the built-in browser (own tab, no sign-in, no downloads, no forms submitted; the only click on a consent banner was "Decline" on affectUI). Values below were read from computed styles / CSS custom properties via `javascript_tool` unless marked "(visual)" (read from a screenshot only) or "(text)" (read from page copy). Screenshots taken by the tool are stored by the harness under the session tool-results folder (not kept) (not copied into this folder).

Honesty notes (what I did not see):
- 21st.dev: component source is behind a free account; I inspected the live preview iframes (they are standalone pages on cdn.21st.dev) so computed styles are real, source is not.
- affectUI: Pro components are code-locked but previews and token pages are public; I read token pages and ~12 component previews.
- beautiful-ui.dev (Notchset): live previews would not render in the pane (skeleton only). I read the "Behaviour/Motion" spec text per component, the site's CSS tokens, and screenshots of the shell. I did NOT see its components rendered.
- Uiverse Design: every system's files are behind sign-in. I only read the public "Concept" paragraphs and tags. Uiverse (main): grid previews lazy-loaded; I saw screenshots of switches/forms/loaders/checkboxes/inputs, no code.
- Aceternity: only a few previews rendered; no source read. Block pages `/blocks/login-and-signup` 404.
- motionsites.ai: video/gallery, prompts are paywalled; I saw thumbnails and 3 detail views (screenshots only).

---

## Site identification

| Request | Used | Why |
|---|---|---|
| beautiful ui dev | **https://beautiful-ui.dev** (Notchset) as primary; **https://www.beautifului.dev** as secondary | All three candidates exist. `beautiful-ui.dev` is the literal match ("Beautiful UI", .dev) and has 150 shadcn components + 50 app blocks (app shell, command palette, agent run, chat app, sign in, onboarding, sprint board). `beautifului.dev` is a different product ("Beautiful UI for AI-native interfaces": approval card, tool chips, task rows, sidebar nav, records table) and is directly on-topic for chat/tool-call UI, so I studied both. `beui.dev` is a third thing (beUI, Framer-Motion animated components, "Animated Components for React"); only landing page seen, not studied. |
| motionsites | **https://motionsites.ai** | `motionsites.com` is a parked GoDaddy "for sale" page. motionsites.ai is a gallery of AI-generated website/dashboard concepts with copy-able prompts. |
| Origin UI | **https://coss.com/ui** (originui.com redirects there; "coss ui", Base UI + Tailwind, 530 "particles") | redirect |
| Uiverse | https://uiverse.io/design and https://uiverse.io | as requested |

---

## 1. 21st.dev  (https://21st.dev)

Looked at: library index (12K components, categories), AI chats category (430), Sidebar/Dashboard/Sign-in categories; and the live previews of Approval Card, AI Task List, Astryx Chat Tool Calls (expandable), Tool Invocation, Agent Chat (21st's own), Dashboard Shell (isaiahbjork), Data Grid Table, Clean & Minimal sign-in, Stat Card. (~10 components.)

Site chrome (dark, computed):
- Body bg `oklch(0.141 0.004 285.824)` (≈#0f0f11), text `oklch(0.968 0.001 286)`, border `oklch(0.274 0.005 286)`, muted fg `oklch(0.654 0.014 286)`; primary/ring = electric blue `oklch(0.485 0.291 264.121)` (≈#2b3fff). Radius `0.5rem`. Neutrals are very slightly violet-tinted (hue 286).
- Fonts: General Sans (headings, wt 500), Inter for UI (wt 450/500, letter-spacing -0.176px at 16px = -0.011em). Buttons 14px/21px, radius 8–10px. Primary button has an inset top highlight `inset 0 1px 0 rgba(255,255,255,.22)` — a cheap "lit from above" cue.

Extracted from components:
- **Approval Card** (light): text-only, no card chrome. Row = 10px-radius icon tile (`oklch(.97)`), title 14px/450 muted, buttons are pills (`radius 9999`): Approve = filled `oklch(.205)` w/ `oklch(.985)` text, Deny = ghost `oklch(.556)`. Status prop `pending|approved|denied`. Idea: the decision is the only thing with fill; Deny is visually quiet but one click.
- **AI Task List** (light): *concentric radius* — outer card r16 / 1px border `oklch(.922)` / padding ~20–24; inner list panel r14 / 1px border / padding 12. Title 14/500, counter "4/7" 12px `oklch(.556)`, per-row right-aligned meta ("6 files", "in progress", "blocked on tests"). Check = outlined green square, failed = red outlined x, in-progress row has a thin shimmering line under it. Nested indent for sub-tasks (16px).
- **Astryx Chat Tool Calls** (light, Figtree): collapsed header "🔧 3 tool calls ⌃", each row: green dot (`rgb(47,125,51)`), monospace-ish tool name, grey pill for server (`rgb(226,226,226)` bg, 12px/500, radius 9999, px 8), then arg summary 12px `rgb(71,71,71)`, `+6`(green) `-3`(red) diff stats, duration "85ms", chevron to expand. 12px everywhere = very dense.
- **Tool Invocation** (light): card with header (status icon + tool title 14/500), sub-row "Tool Details … collapse", then small-caps labels ARGUMENTS / RESULT (11px, tracking-wide, `#666`) above mono code blocks on `#f9f9f9` r8 with 1px border. Layered section separation via 1px dividers, not shadows.
- **Agent Chat** (dark): page `rgb(10,10,10)`, panel `rgb(23,23,23)` r12 border `rgb(38,38,38)`; user bubble `rgb(38,38,38)` r16, px14 py8, 14px; assistant text has NO bubble, `rgb(212,212,212)` 14px; composer r16 with *ring-as-border* shadow `0 0 0 1px rgb(38,38,38)`; send = 9999-radius button `rgb(38,38,38)` with icon `rgb(82,82,82)` while empty.
- **Dashboard Shell (Halcyon)** — the best surface study on the site (warm light): canvas `rgb(247,243,234)` (#F7F3EA), sidebar `rgb(248,242,231)` + 1px `rgb(238,230,219)` right border, cards `rgb(255,252,246)` r12 border `rgb(238,230,219)`, accent orange `rgb(236,125,67)`/`rgb(224,105,44)`; nav items 36px high r9 px10 13.5px/500; active item = lighter fill `rgb(255,252,246)` + a 2px orange bar on the left (`border-radius 0 9999 9999 0`, 20px tall); section labels mono 10.5px, letter-spacing 1.05px (0.1em), alpha .46; counts in mono pill (`rgb(239,231,216)`, r6, 11px); "New" pill = accent/10% bg + `rgb(180,83,31)` text; H1 28px/700 tracking -0.56px (-0.02em), italic; delta chips = soft green bg w/ arrow; sparklines inline; time-range segmented control with raised active segment; quota widget = card r12 + 6px progress bar in sidebar bottom; profile row w/ 28px avatar ring `inset 0 0 0 1px` tinted. Text alpha ladder: 1.0 / .72 / .56 / .46 / .22 of `rgb(23,23,23)`.
- **Data Grid Table**: wrapper r10 + 1px border; header row 40px, bg `oklab(.97 / 40%)`; body rows ~45px (12px/16px padding), 1px bottom borders `oklch(.922)`; name column 500, numbers 600; pagination "Rows per page [5]" select r8 h40, page buttons 28px r8, active = `oklch(.97)` fill.
- **Sign-in "clean & minimal"**: card r24 w/ light blue 1px border `rgb(219,234,254)`; inner icon tile r16 w/ shadow; H2 24/600; inputs h38 r12 `#f9fafb` w/ border `#e5e7eb`, leading icon; primary = dark gradient button r12 h40; "Or sign in with" divider (12px `#9ca3af`) + 3 square social buttons h48 r12.
- **Stat Card**: three KPIs in one bordered strip, label 12px, value ~36px/600 tight tracking, unit small, sparkline with end-dot, delta text colored by *good/bad tone* (not by up/down), "in 12 min" context.

5 best ideas for us
1. Concentric radii (outer 16 → inner 14 with 12–16px padding gap) for card-in-card (task list, tool call).
2. Assistant text without a bubble; only the human gets a fill — keeps long agent output readable.
3. Warm paper neutral (Halcyon) feels more premium than #fff/gray-50; alpha-ladder text colors.
4. Active nav = fill + 2px edge bar; mono uppercase 10.5px section labels with 0.1em tracking.
5. Ring-as-border shadow (`0 0 0 1px`) for composer/cards so borders never shift layout.

Do not copy: shader/aurora/liquid-glass heroes, scroll-expansion heroes (the bulk of the 12K), electric-blue #2b3fff as a *large* fill (vibrates on dark), tiny 11–12px mono tool rows without enough hit-area.

---

## 2. Aceternity UI  (https://ui.aceternity.com)

Looked at: /components index (full list), Sidebar (rendered), Empty States block (5 variants), Stateful Button (clicked: pending → success), Timeline, Multi Step Loader, Animated Tabs, Animated Modal (opened), 404 page, docs chrome. (~9.)

Tokens (docs site, dark): `--background #09090b`, `--foreground #fafafa`, `--border #27272a`, muted/accent `#27272a`, radius `.6rem`. Zinc scale. Titles 30px/600 tracking -0.75px (-0.025em). Preview frames: r~13.6px (`oklch(.205)` + 1px border `oklch(.269)`), inner r9.6–6px stacked 3-deep. Primary CTA = cobalt gradient pill-ish button.

Findings:
- **Sidebar**: icon rail that expands on hover ("animate" prop), inset content panel with 1px border + r16 top-left, nested neutral steps: shell `oklch(.205)`, inner panel `oklch(.145)`, cards `oklch(.269)`. Avatar at bottom, back arrow. Good "inset canvas" structure.
- **Stateful Button**: width animates to make room for a spinner, then check, then back; transition `0.2s cubic-bezier(.4,0,.2,1)` on color/bg/transform; 8×16 padding, 500 weight, radius pill, green `oklch(.723 .219 149.6)`.
- **Animated Modal**: scrim `black/85` + `backdrop-filter blur(12px)`, modal r~16 dark card, icon pills with tiny labels, footer actions (Cancel dark / primary white) right-aligned.
- **Animated Tabs**: pill-highlight glides behind label (layout animation), content card slides under it.
- **Empty States blocks**: illustration = fanned/stacked mini-cards or avatar card stack, centered title + one-line explanation + one primary and one secondary button. Visual only.
- **Timeline**: sticky year/title on the left, content right, progress line that draws with scroll (marketing).
- **Multi Step Loader**: full-screen overlay listing steps with check marks; cursor-driven step.
- **404**: huge gradient numerals, "Go back home" white pill + "Browse components" ghost pill.

Best ideas: (1) inset content panel with nested surface steps; (2) stateful button width-morph; (3) gliding tab highlight; (4) empty state = small composed illustration + 1 primary + 1 secondary; (5) scrim = black/85 + blur 12.
Do not copy: spotlight, meteors, beams, 3D cards, lamp, wobble cards, text scramble/flip effects, 3D globe, canvas reveal; they are landing-page decoration and cost contrast + CPU.

---

## 3. affectUI  (https://www.affectui.com) — most relevant site

Looked at (public pages): /design-system (+ colors, typography, radius, shadows, spacing, motion, layers, focus), Agent Tree, Agent Inbox, Trace Waterfall, Agent Steering, Agent Handoff, Agent Lanes, Tool Call Card, Permission Request, Chat Composer; component index (Approval Card, Approval Gates, Command Menu, Toaster, Task Board, AI Chat screens…). (~12.)

**Tokens (dark)**, all read from /design-system:
- Text: ink `rgba(255,255,255,.90)`, muted `.46`, placeholder `.30`.
- Surfaces: surface `#1c1c1e`, subtle `rgba(255,255,255,.04)`, overlay `#1f1f22`; page/panel `#121213` (light panel `#fcfcfc`; stroke dark `#222224`, light `#ececec`).
- Borders: `rgba(255,255,255,.14)`, strong `.20`. Card shadow `0 0 0 .5px rgba(255,255,255,.10), 0 1px 2px rgba(0,0,0,.4)`; popover `0 0 0 .5px rgba(255,255,255,.12), 0 12px 32px -8px rgba(0,0,0,.6)`; light panel shadow `0 1px 0 #0000000a, 0 2px 1px -1px #0000000d`.
- Primary: `rgba(255,255,255,.9)` with on-primary `#161618` (primary button is *inverted ink*, not a brand color). Focus `rgba(77,141,255,.8)`.
- Status text / soft bg (14% alpha): danger `#ff8a7a`/`rgba(255,107,95,.14)`, warning `#ffb35c`/`rgba(242,161,92,.14)`, success `#7dcf9f`/`rgba(125,207,159,.14)`, info `#4fb0fe`/`rgba(79,176,254,.14)`. Palette: blue #4fb0fe, green #7dcf9f, amber #e6c24d, orange #f2a15c, red #ff6b5f, pink #f06db5, purple #b98af0, teal #4fc3b4, cyan #5cc6ee.
- Radius: sm 5, base 7, lg 10 (cards computed 8 / group frame 18). Spacing: 2px grid; gaps 4/6/8, padding 12/16, section gap 24. Control heights **24 / 28 / 32** (touch 32–40 w/ 16px text). Font Inter 13px base (12px meta, 11px badges 500, 20px section headings -0.02em).
- Focus: `outline: 2px solid` focus color, offset 2px outside (−2px inside scrollers/cells), `:focus-visible` only; text fields get no ring — edge firms from border→border-strong.
- Layers: modal = native `<dialog>` top layer; overlays use `popover`; toasts fixed corner under dialogs; component z-index 1–6 only.
- **Motion** (the most useful spec I found): ease `cubic-bezier(0.22,1,0.36,1)`; spring-pop `cubic-bezier(0.34,1.56,0.64,1)` only for small pops (scale .86→1), never for travel. Durations: instant 120 (hover/press colors, button dip), quick 160 (fades, chevron, tooltip), standard 220 (menus/popovers, highlight glide, branch fold), calm 320 (card moves, panel resize), slow 420 (list entrances, 30–60ms stagger). Exits faster than entrances. Patterns: Rise (fade in from 4px below), Pop, Glide (one highlight moves instead of jumping), Sheen (skeleton sweep), Twinkle (agent-at-work pixel mark pulses opacity 1→.2). One eye-catching motion per component. `prefers-reduced-motion` keeps only state change/fade.

**Component anatomy observed**
- Agent Tree: card r8 `#1c1c1f`, ring shadow, padding 10/10/8; title 13/500, model 11px `.45`; status chip 11px/500 r4 with tinted bg ("Running" `rgba(0,119,255,.23)`+`#70b8ff`, "Done" `rgba(0,240,74,.12)`+`#5fc88a`, "Failed" `rgba(255,53,35,.17)`+`#ff8a7a`, "Needs you" amber); task line 12px `.62`; cost `$1.16 · 49s` 11px; overlapping 16px tool tiles before the task; children folded by a count button "3 ⌄"; connectors = 1px blue elbow lines with a ring node; header strip pill r18 w/ inset 1px ring: "Agents · 8 agents · 3 running · [1 failed] · $1.88"; costs roll up each branch.
- Agent Inbox: grouped "NEEDS YOU 2 / RUNNING 2" (11px caps label + count), focus card expands inline into a timeline of last steps (relative times right aligned, last item bright) and `Reject` (outlined) / `Approve` (inverted-ink primary); failed row has red dot + counters (search 2, tools 6).
- Trace Waterfall: KPI strip (DURATION/COST/TOKENS/LLM CALLS/TOOL CALLS/ERRORS, 10px caps), span tree left, time axis right with "now" playhead, bars tinted by agent kind, "SLOWEST" amber micro-tag, hairline between rows.
- Agent Steering: run header (title, model · Step 2 of 5, `Running · 2m 08s` pill, pause), step list with check / spinner / dashed-circle for pending, per-step duration right, steer input with hints "↵ next step · ⌘↵ interrupt now".
- Agent Handoff: from→to header ("Researcher → Writer" with count), handoff packet cards with "Looks good" status dots.
- Agent Lanes: time lanes per agent, items as chips with icon+title, "Needs you" amber outline chip, 'idle' tag, time axis −25m…now.
- Tool Call Card: user bubble, then collapsible "Used 2 tools · 1 failed", row = icon, `search_web` mono, summary, status dot + duration, chevron; failed row tinted.
- Permission Request: "Coder wants to push to main" (bold on action) + repo chip, quoted reason, "What will happen · 3" list with file diffs (+12 −4), risk pill "Risky" amber, segmented scope **Just once | 1 hour | Always**, Deny (Esc) ghost + Allow.
- Chat Composer: textarea + toolbar (`+`, "Request approval", mode select "Auto", mic, send), attached footer strip ("Work in a folder", "Connect apps" w/ app icons).

Best ideas: (1) "Needs you" as a first-class state and inbox section; (2) approval = what will happen + scope (once/1h/always) + risk + keyboard hints; (3) cost/time on every agent card, rolled up per branch; (4) ink-inverted primary and 14%-alpha status pills; (5) the motion + focus + layer rules above verbatim.
Do not copy: pixel-mark "twinkle" brand glyph as-is, 11px caps everywhere (use for section labels only), dark-only demos (we need a light mode with equal polish).

---

## 4. beautiful-ui.dev (Notchset) + beautifului.dev

### 4a. https://beautiful-ui.dev — Notchset (shadcn registry, 150 items / 50 blocks)
Looked at: landing; app-shell, agent-run, command-palette, chat-app, sign-in, sprint-board, empty-state, toast, hold-to-confirm, notifications, segmented control (behaviour specs); component catalogue (Actions, Inputs, Overlays, Feedback, Navigation, Data, Charts, AI interfaces, Application UI). Previews did not render in this environment.

Brand skin (their site, NOT for us): near-black `#0d0d0c`, text `#ecebe5`, orange `#ff5a1f`, mono caps (Martian Mono 11px, 0.08em tracking), Archivo 800 headlines, dotted-grid background, hard 2px outlines. Brutalist-instrument aesthetic.

Token system (`--fm-*`), worth stealing structurally:
- Light: bg `#fff`, surface `#fff`, **sunken `#f5f5f5`**, elevated `#fff`, fg `#0a0a0a`, muted `#666`, subtle `#737373`, border `#e8e8e8`, border-strong `#d4d4d4`, hairline `#00000012`, primary `#0a0a0a`, success `#1c985a` / soft `#defae6`, warning `#df911a` / soft `#fff3d9`, danger `#d73337` / soft `#ffeeec`.
- Dark: bg `#000`, surface `#0d0d0d`, sunken `#0a0a0a`, elevated `#141414`, fg `#fff`, muted `#999`, border `#1f1f1f`, strong `#2e2e2e`, hairline `#ffffff14`, soft success `#0f3620`, warning `#442e09`, danger `#4b1d1b`.
- One accent defined by 3 numbers: `--fm-accent-h/-c/-l` → oklch; `accent-soft = oklch(.96 .035 h)` light / `oklch(.3 .06 h)` dark; `ring = accent @ 45%`; dark lightens L from .32 → .86. Radii xs6 / sm8 / md12 / lg16 / xl22 / 2xl28.

Behaviour/motion specs (text, exact numbers):
- App Shell: ⌘\ collapses sidebar to a **58px rail (380ms glide, labels fade 160ms)**; active item's **2px bar grows from the centre (300ms)**; menus unroll on grid rows (320ms) and roll up faster (180ms); ⌘K "jump to"; sidebar is a `nav`.
- Command Palette: opens scale .98→1 + fade **280ms** over a scrim, closes **180ms**; one highlight block glides between rows **160ms** with the glyph inverting; preview pane cross-fades **200ms**; result count rolls; preview hides < 640px; Esc/Backspace-on-empty backs out of a nested step then closes; IME-safe Enter.
- Agent Run: new row rises 4px + fade **260ms**; step body opens on grid-rows **380ms**, closes **260ms**; FOLLOW switch thumb stretches leading edge first, trailing edge +85ms (**300ms**); numbers (clock, tokens, cost) roll; test nodes pop hollow→filled **280ms**; steer box ignores Enter during IME composition.
- Chat App: sidebar history slides **380ms** / back **260ms**; first send lifts empty state 16px; new chat row grows in and **types its title with a block caret**; answer shows a scanner while checking then streams words; tables/follow-ups rise in when done.
- Sign In: step content rises 6px fade **300ms**; SSO organisation card unrolls **360ms**; wrong OTP code shakes and clears; resend counter rolls down; "working" scanner on the active key.
- Sprint Board: card enters its new column from the side it came from (**460ms**); Done = strike-through draws across each line (**420ms**); WIP limit → whole column shakes + outlines in signal colour; keyboard "Tab then Enter" moves cards.
- Empty State: frame settles from 130% (460ms pop), ring draws (620ms), node/ticks fade in; leave = fade + lift 8px (240ms).
- Toast: enters rising **20px/420ms**, stack slide **72px/420ms**, exit shrinks to .96 + fade **260ms**, **2px countdown line** along the bottom that "keeps time with motion off".
- Notifications: bell swings 14° (380ms); panel opens with clip from top-right (380ms), closes 240ms; result shows 1.5s then row folds away (320ms) and counts roll.
- Hold-to-Confirm (destructive): five nodes light in turn (300ms pop), let go early → drain right-to-left (220ms, 12ms apart); restore one dot/second.

Best ideas: (1) every component documents Keyboard / A11y / Motion / Responsive / Performance — adopt as our component doc template; (2) tokens `sunken / surface / elevated` triplet + `hairline`; (3) accent from three numbers; (4) hold-to-confirm for offboarding an agent / deleting a Space; (5) countdown line on toasts; (6) types-itself new chat title; (7) exits ≈ 60–70% of enter duration.
Do not copy: mono-caps for all labels, brutal outlines, sound effects/“clicks”, instrument gauges, heavy dotted grid.

### 4b. https://www.beautifului.dev — "Beautiful UI for AI-native interfaces" (single page, 21 sections)
Looked at: Loading State, Thinking, Approval Card, Tool Chips, Task Rows, Chat, Sidebar Nav, Records Table, Filter Table, Agent Screen (screenshots + computed styles on Approval Card).
- Palette (dark): body `oklch(.226 .004 264)` (≈#1e1f22 cool graphite), text `oklch(.964 .002 248)`, muted `oklch(.541 .01 264)`/`.731 .008 261`, accent `oklch(.68 .173 253.3)` (sky-indigo, ≈#4f9cff), body 14px Inter, labels 13/600, meta 11–12.5px.
- Approval Card (question form the agent asks): card r14 `oklch(.231)`, padding 12, title 14/500 w/ close ×; radio options 13px with 8px-radius hover tiles `oklch(.289)`; free-text "Something else…" row; footer "‹ 1/3 ›" pager + pill buttons: Skip (`oklch(.318)`), Continue (accent).
- Tool Chips: "▾ 4 tool calls, 2 messages" disclosure; rows = glyph + verb ("Write 204 lines") + filename in an inset chip; file chips with `+74 −41`.
- Task Rows: capsule rows r~14, status dot/spinner with step number, title, count meta ("12 suppliers"), green "Completed" pill, chevron; "Capsules | List" switch.
- Chat: tabbed chat panel (Flavors / Suppliers, + history ⋯), user pill, assistant lines with inline "Sales History · Flavor Data for 4s" tool trace, composer `@`-mentions.
- Sidebar Nav: workspace switcher header ("Creamery Ops ⌄" + collapse icon), New chat / Home / Invite users 3/10, "Chats ⌄ 🔍" list, Upgrade button at bottom; gliding hover.
- Records/Filter table: coloured category tags (muted tinted bg + same-hue text), row numbers, "60 count" footer calc row, status filter chips with counts ("All 5 · To do 2 · In Progress 2 · Completed 1").
Best ideas: tags as tinted pills with same-hue text; status filter chips with counts; question-form approval with pager.

---

## 5. Origin UI → coss.com ui  (https://coss.com/ui)

Looked at: home, Composer, Frame, Empty, Chat UI (replies/reactions/delivery states), Particles index (530), component list (Command, Drawer, Meter, Kbd, Input Group, Toast, Table, Tabs, Segmented Control, Sheet, Skeleton…). (~8.)

Tokens (read from CSS):
- Light: bg `#fff`, fg `neutral-800 (#262626)`, **muted/secondary/accent = `#0000000a`** (4% black), muted-fg `#686868`, **border `#00000014`**, input `#0000001a`, sidebar `neutral-50`, sidebar-border `#0000000f`, ring `neutral-400`, radius `.625rem`.
- Dark: bg `#141414`, fg `neutral-100`, **muted/secondary/accent `#ffffff0a`**, muted-fg `#818181`, border `#ffffff0f`, input `#ffffff14`, sidebar `#111`, sidebar-border `#ffffff0d`, destructive `#fb414a`.
- Semantic: info blue-500/700|400, success emerald, warning amber, destructive red; chart palette 5 hues.
- Neutral system = *alpha overlays on one background* (4% / 6% / 8% / 10%) — hover, selected, muted fills all derive from one value, so light/dark parity is automatic.
- Typography: custom display sans for headings (tight tracking), 14px UI, 12px meta, 10px timestamps; buttons h~30–32, radius 10.

Component facts:
- **Frame**: a tray (bg white 3%, r16, 1px border 6%) holding a header and inset "panel" (r14, bg `#191919`, border 6%) + footer text. A layout primitive for settings groups / grouped lists — borders + fill, zero shadow.
- **Composer**: growing textarea r16 in a 1px-border box, persistent actions row (attach left, round send right), optional mentions/slash commands.
- **Chat UI**: bubbles `rgba(white,.04)` (received, corner r 8 16 16 16 → "tail" on first corner) and `.12` (sent, r 16 8 16 16), padding 10×14, 14px/21.7px; name above (12/500 muted), timestamp 10px under; reaction chips pill with 1px 8% border; delivery ticks; "Enter to send / Shift+Enter newline" hint; avatar 24px with initials on a tinted colour (hue-derived bg + same-hue light text).
- **Empty**: 36px icon tile r8 w/ border, title 20px/700 (hmm: bold), one-line description 14px muted, primary (white pill) + secondary (ghost w/ icon) actions.
- Alert / Alert Dialog / Drawer (swipe + snap points + nested) / Command (Dialog+Autocomplete) / Kbd / Meter / Number Field w/ scrub.
Best ideas: (1) alpha-overlay neutrals; (2) Frame primitive; (3) message-bubble corner asymmetry; (4) Drawer with snap points for mobile; (5) composer anatomy.
Do not copy: Tailwind/Base UI class structure (we translate into CSS Modules + vars).

---

## 6. Uiverse Design  (https://uiverse.io/design) and Uiverse (https://uiverse.io)

Uiverse Design: catalogue of 56 "design systems" for AI coding agents (premium, files/colours locked behind login). Public text only. Concept paragraphs most relevant to us:
- **Nightdesk**: "graphite operations dashboard… flat graphite slabs separated by 1px hairlines instead of shadows. Color is rationed like a signal: green only for gain, red only for loss, cobalt only for progress… figures in monospace with tabular rhythm". → adopt: colour rationing; tabular numerals for all numbers; hatch pattern for idle/empty time.
- **Cirrus**: "pill-radius surfaces with hairline borders and ultra-soft shadows… every heading holds one family at one weight… CTAs obsidian-black pills… calm tri-colour accent (sky blue, citrus orange, meadow green)".
- **Fairweather**: "plain, generous white cards with large soft corners and a single hairline… one saturated message green marks the only thing that is ever actually happening" → one "live" colour for live agent activity.
- **Caliper**: monochrome, hairline grids, bracketed mono labels; **Meridian**: warm paper surfaces, serif display, ink-black pills; Halcyon/Savepoint/Grid noted only by tagline.
Verdict: useful as *rules*, not visuals. Everything visual is marketing-site oriented.

Uiverse (community snippets): seen screenshots of Toggle switches (460), Checkboxes (342), Inputs (320), Forms (251), Loaders (1218), Cards (1179). Mostly novelty/skeuomorphic (neumorphic switches, glow, neon, 3D buttons, brutalist forms). Takeaways only: (a) underline-style input whose line animates from grey to accent on focus; (b) toggle with thumb stretch on press; (c) checkbox whose tick draws via stroke-dashoffset; (d) pill "Download" button morphing into progress. Not recommended: neon glow, neumorphism, gradient-border spin, any 3D shadows.

---

## 7. motionsites.ai  (https://motionsites.ai)

Viewed: home (Black Friday promo, filters: Hero, Landing Page, SaaS, 3D, AI, Dashboard…), Dashboards tab (≈103 items: Label Workspace, Job Dashboard, Dashboard UI, Smart Home, Fitness Dashboard, Spatial Closet, ADHD Planner, Iris Assistant, Aurora Onboard…), detail views for Aurora Onboard, Label Workspace, Iris Assistant. Site tokens: bg `#121212`, fg `#f5f5f5`, border `#303030`, card `#292929`, primary `#1a40ff`, radius 1rem; H1 Roboto Flex 72/800 tracking -0.04em.
Takeaways (visual):
- **Aurora Onboard**: split screen — left panel with gradient (deep violet → black) containing logo, "Join Aurora" and a 3-step vertical stepper (active step = white filled row, others dark rows w/ numbers); right: "Create New Profile", Google/Github buttons, OR divider, 2-column name fields, email, password with eye, full-width white primary button, "Member of the team? Log in".
- **Label Workspace**: soft beige canvas, big display number KPIs ("34 releases / 12 charting / 3 delayed") with tiny delta badges, orange as the only action colour, dark "session notes" floating panel, avatar cards with metric rows — rich, but too dense/decorative.
- **Iris Assistant**: dark AI home — orb mark, greeting, centered composer with attachments/model chips, 3 suggestion cards (icon tile + title + sub), "Recent conversations" list below.
Do not copy: video backgrounds, glass blur everywhere, 3D hero objects, neon/gradient text, parallax. None of that survives a productivity tool's daily use.

---

## SYNTHESIS — proposed visual language for Cantilune ("Paper & Ink")

### Principles
1. **Quiet by default, loud only for "Needs you".** Neutral surfaces + one accent; colour is rationed to status, selection and the agent identity hue (Nightdesk/Fairweather rule).
2. **Separate surfaces with hairlines + 1–2 fill steps, not shadows.** Shadow only for things that float (menu, dialog, toast). Use `0 0 0 1px` ring-as-border where layout shift matters (affectUI/21st).
3. **Alpha-based neutrals** for hover/selected/muted so light and dark derive from one rule (coss).
4. **Humans = neutral/ink; agents = violet mark**; the org chart, chat, and member lists always disambiguate with the avatar shape (human = circle, agent = rounded-square r8) plus violet hairline ring — never colour alone.
5. **Compact, calm density**: 13px body in dense surfaces (tables, tools), 14px in chat/documents; controls 24/28/32.
6. **Motion explains change** (rise, glide, fold); one expressive motion per component; exits 65% of enter; everything respects reduced motion.

### Palette — Light ("Paper")
All values are hex; contrast = WCAG ratio computed.

| Token | Value | Use / contrast |
|---|---|---|
| `--bg-canvas` | `#F6F5F1` | app background, sidebar (warm paper; ref. Halcyon `#F7F3EA` toned down) |
| `--bg-surface` | `#FFFFFF` | main content panel, cards, popovers |
| `--bg-sunken` | `#EFEEE9` | inputs wells, code blocks, table header, segmented track |
| `--bg-elevated` | `#FFFFFF` + shadow | menus/dialog |
| `--hover` / `--selected` / `--pressed` | `rgba(27,26,23,.045)` / `.07` / `.10` | alpha overlays |
| `--border` (hairline) | `rgba(27,26,23,.09)` ≈ `#E6E5E0` on canvas | default 1px |
| `--border-strong` | `rgba(27,26,23,.16)` | input hover, focus-adjacent |
| `--text-1` | `#1B1A17` | 17.4:1 on surface, 15.95:1 on canvas |
| `--text-2` | `#57554E` | 7.46 / 6.84 |
| `--text-3` (meta, never for essential info) | `#6F6C64` | 4.81 on canvas, 4.51 on sunken |
| `--placeholder` | `#9A978E` | 2.9:1 — placeholder/disabled only (acceptable per WCAG exemption, never use for labels) |
| `--accent` (Ink Indigo) | `#3F44D1` (≈ oklch .50 .20 275) | white text 7.1:1; links/primary-ish emphasis |
| `--accent-hover` | `#353AC0` | white 8.3:1 |
| `--accent-soft` | `#ECEDFB` | selected row/active nav tint |
| `--primary-btn` | ink `#1B1A17` w/ `#FFFFFF` text (affectUI-style inverted ink) — accent only for the single "go" action per view |
| `--focus-ring` | `rgba(63,68,209,.55)` 2px, offset 2px | keyboard only |
| success text / soft | `#17754A` / `#E3F5EA` | 5.71 on white, 5.03 on soft |
| warning (Needs you) | `#8A5A0B` / `#FFF1D6`, dot `#DF911A` | 5.92 / 5.30 |
| danger | `#C42B2F` / `#FDECEA` | 5.62 / 4.92 |
| info / running | `#1F63B5` / `#E6F0FB` | 5.19 |
| agent (violet) | `#6A3FC4` / `#F0EAFB`, dot `#8B5CF6` | 5.72 |
| scrim | `rgba(19,22,26,.36)` | |

### Palette — Dark ("Graphite")
Near-neutral with a trace of warmth (hue ≈ 80–90, chroma < 0.005) so dark and light feel like one family; no pure black.

| Token | Value | Notes |
|---|---|---|
| `--bg-canvas` | `#0F0F10` | shell / sidebar |
| `--bg-surface` | `#171718` | content panel, cards |
| `--bg-sunken` | `#121213` | input wells, code |
| `--bg-elevated` | `#202022` | menus, dialogs, toasts (plus ring) |
| `--hover` / `--selected` / `--pressed` | `rgba(255,255,255,.05)` / `.08` / `.11` | |
| `--border` | `rgba(255,255,255,.08)` (coss uses .06, affectUI .14 → pick .08, raise to .14 for inputs) | |
| `--border-strong` | `rgba(255,255,255,.16)` | |
| `--text-1` | `#EDEDEC` | 15.3 on surface |
| `--text-2` | `#A5A5A3` | 7.26 |
| `--text-3` | `#8F8F8D` | ≈5.2 on surface, ≈4.8 on elevated (affectUI muted .46 fails AA; we deliberately lift it) |
| `--accent` | `#9DA1FF` text/links (7.66 on surface); solid fill `#5B60F0` with white 4.8:1 | |
| `--primary-btn` | `#EDEDEC` bg w/ `#0F0F10` text | |
| success / warning / danger / info / agent | `#5FC88A` / `#F2B24C` / `#FF7B70` / `#6AB6FF` / `#BE9CFF` | 8.6 / 9.6 / 7.1 / 8.3 / 8.0 on surface |
| soft backgrounds | same hue at 14–16% alpha over surface | text on soft ≥ 5.5 |
| shadow floating | `0 0 0 1px rgba(255,255,255,.10), 0 12px 32px -8px rgba(0,0,0,.6)` | |

Dark-mode rules: elevate by *lightening* fill (+3–4% each step), never by heavier shadow; keep accent desaturated (L .8) for text but allow a saturated solid for fills; avoid coloured glows; check chart colours separately (coss dark chart set: blue-700, emerald-500, amber-500, purple-500, rose-500).

### Semantic status map (consistent across tasks, agents, jobs)
`queued` text-3 hollow dot · `running` info-blue + sheen · `needs you` warning amber (always the loudest non-error colour, with count badge) · `done` success · `failed` danger · `paused/stopped` text-3 muted · `probation` agent-violet outlined · `offboarding` text-2 striped hatch. Status chip = 11px/500, r4–6, soft bg + same-hue text, always with a glyph (never colour alone).

### Typography (Latin + CJK)
- UI family: `Inter` (variable, `font-feature-settings:"cv11","ss03","tnum"` for numerals in tables) + CJK fallbacks: `"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei UI",system-ui`. Mono: `"JetBrains Mono","SF Mono",ui-monospace,monospace` for ids/tool names/costs. Optional display (page titles only): same Inter at 650 — keep one family (Cirrus rule); no serif.
- Scale (px / line-height / weight / tracking). CJK uses +0.1 line-height and 0 letter-spacing (never negative tracking for CJK; apply tracking only to Latin via `:lang()` or by setting CJK tracking to 0).
| Role | Size/LH | Weight | Tracking (Latin) |
|---|---|---|---|
| Page title | 24/32 (CJK 24/34) | 650 | -0.02em |
| Section title | 18/26 | 600 | -0.01em |
| Card/dialog title | 15/22 | 600 | -0.005em |
| Body (chat, docs) | 14/22 (CJK 14/24) | 400 | 0 |
| UI default (lists, nav, buttons) | 13/20 (CJK 13/20) | 450–500 | 0 |
| Meta/caption | 12/16 | 400 | 0 |
| Micro (badges, timestamps) | 11/14 | 500 | +0.01em |
| Section eyebrow | 11/14 caps | 600 | +0.08em (Latin only; in Chinese use 12px 600, no caps) |
| Numbers (KPI) | 28–36/1.1 | 600 | -0.02em, tabular |
- Minimum 12px for CJK text (11px CJK is unreadable); 11px allowed for Latin badges only.

### Radii (concentric)
`--r-xs 4` (chips, kbd) · `--r-sm 6` (badges, inputs-small) · `--r-md 8` (buttons, inputs, nav items 9 in dense) · `--r-lg 12` (cards, popovers) · `--r-xl 16` (dialogs, composer, frame tray) · `--r-pill 9999` (avatars-human, toggles, pill buttons). Rule: inner radius = outer − padding (e.g. 16 tray → 14 inner at 2px inset; 12 card → 8 inner row).

### Elevation
- L0 canvas; L1 surface (hairline only); L2 raised card on hover: `0 1px 2px rgba(0,0,0,.06)` + border-strong; L3 popover/menu: `0 0 0 1px var(--border), 0 8px 24px -6px rgba(20,18,14,.18)` (light) / affectUI popover shadow (dark); L4 dialog: `0 0 0 1px var(--border), 0 24px 64px -12px rgba(20,18,14,.28)` + scrim. Top-layer via `<dialog>` and `popover` (no z-index wars).

### Motion tokens
```
--ease-out: cubic-bezier(.22,1,.36,1);         /* default (affectUI) */
--ease-standard: cubic-bezier(.4,0,.2,1);       /* colour/transform small */
--ease-pop: cubic-bezier(.34,1.56,.64,1);       /* small settle only (checks, picked chip) */
--dur-instant: 120ms; --dur-quick: 160ms; --dur-std: 220ms; --dur-calm: 320ms; --dur-slow: 420ms;
--exit-factor: .65;                              /* exits = enter × .65 */
```
Patterns: **Rise** (opacity 0→1, translateY(4px→0), 220ms), **Glide** (single shared highlight translates between rows/tabs, 160–220ms), **Fold** (grid-template-rows 0fr→1fr, 320ms open / 220ms close), **Pop** (scale .86→1, 200ms, ease-pop), **Sheen** (skeleton + running text, 1.4s linear loop, 3% luminance sweep), **Count roll** for numbers (200ms). Stagger lists 30–60ms/item cap 8. No animation on layout-critical first paint; reduced-motion = state change + 80ms fade only. Never animate: table row sort positions > 8 rows, scroll position, chat history re-render.

### Density & spacing
2px grid; gaps 4/6/8; padding 12 (rows/fields) / 16 (cards/panels) / 24 (page sections); control heights **24 compact / 28 default / 32 large**; list row 36 (nav 32–36), table row 40, chat gutter 16, sidebar width 248 (rail 56–58), content max-width 720 (chat) / 1120 (dashboards). Touch (`pointer:coarse`): min 40px, text 16px.

### Icons
1.5px stroke, 16px default in 28px controls (20 in nav on mobile), rounded caps, one set (Lucide-like or Solar linear as in 21st's Approval Card). Agent/tool glyphs in a 16–20px rounded-square tile (r6, bg sunken). No duotone/emoji in chrome.

### Focus / press / hover
- Focus-visible: 2px ring `--focus-ring`, offset 2px (−2px inside scroll containers/table cells); text fields: no ring, border → border-strong; ring on inner buttons.
- Hover = alpha overlay `--hover` (120ms); press = `--pressed` + translateY(1px) for filled buttons (affectUI "dip"); disabled = 45% opacity + `cursor:not-allowed`; selected = `--selected` + 2px accent edge bar on nav (grows from centre, 300ms).

### What makes the references feel premium (and what we keep)
Restraint with colour; hairline borders at 8–14% alpha; consistent heights; tabular numbers; concentric radii; real keyboard affordances (⌘K, kbd hints); micro-motion limited to rise/glide/fold; status shown with text + glyph; generous but not wasteful whitespace (16/24); warm-neutral light mode.

### What NOT to copy (consolidated)
Glow/aurora/meteor/spotlight/beams/shader backgrounds; gradient text; glassmorphism for primary surfaces; neumorphism; neon; 3D hero objects/video backgrounds (motionsites); mono-caps everywhere + hard outlines (Notchset); sub-4.5:1 muted text (affectUI `.46` alpha, Halcyon `.22` separators for text); 11px CJK; infinite looping decorative animation on persistent screens; sound effects.

---

## Component patterns to adopt (34)

Notation: A = anatomy, S = states, M = motion.

1. **App shell (inset canvas)** — A: left sidebar on `--bg-canvas`, main content as inset panel (`--bg-surface`, 1px border, r16 top-left / r12 else, 8px margin) (Aceternity/coss/21st). Top bar 44px inside panel: breadcrumb (13px), ⌘K search field (h28, "⌘K" kbd), actions. S: sidebar expanded 248 / rail 58 / drawer on mobile. M: collapse 320ms ease-out, labels fade 160ms (Notchset 380/160).
2. **Workspace (Space) switcher** — A: 32px rounded-square logo tile + name 13.5/600 + "plan/role" 11.5 muted + ⌄; opens menu listing Spaces with checkmark and "Create Space". S: hover overlay, open. M: menu unrolls (grid-rows) 220ms.
3. **Sidebar nav item** — A: 32–36h, r8, icon16 + label 13.5/500, optional count (mono 11 pill r6) or "New" pill; section eyebrow 11 caps 0.08em. S: default text-2 (.72 alpha), hover `--hover`, active `--bg-surface` fill + 2px accent bar, focus ring inside. M: active bar grows from centre 300ms; hover highlight glides (one shared element).
4. **Sidebar footer quota/usage card** — A: card r12 border; label 12/500 + mono value; 6px progress track `--bg-sunken`, fill accent; "Resets in 23 days" 11.5 muted. (Halcyon.) Use for agent budget/credits.
5. **User/identity row** — A: 28px avatar + name 12.5/500 + email 11.5 muted + settings/collapse icon buttons. S: hover opens user menu.
6. **Command palette (⌘K)** — A: centred dialog 560w r16, input h44 w/ icon, grouped results (Actions, Members, Agents, Projects, Tasks), each row h36 icon + title + context + shortcut kbd; right preview pane ≥ 640w. S: highlighted row, nested step (Esc backs out). M: open scale .98→1 + fade 220–280ms, close ~150ms; highlight glides 160ms; preview cross-fade 200ms.
7. **Toolbar / filter bar** — A: segmented view switch (List/Board/Timeline), filter chips with counts ("All 5 · To do 2 …"), search, "+ New" primary. h32. S: chip active = `--accent-soft` + accent text.
8. **Segmented control** — A: track `--bg-sunken` r8 p2, segments h28, active raised (`--bg-surface` + hairline + L2 shadow). M: active pill glides 200ms.
9. **Buttons** — Primary (ink inverted, h28/32, r8, 13/500), Accent (one per view), Secondary (surface + border), Ghost, Danger, Icon (28/32 square), Pill (composer send/approve). S: hover overlay, press dip 1px 120ms, loading = width morph with spinner (Aceternity stateful), success check flash 1.2s, disabled 45%.
10. **Hold-to-confirm (destructive)** — A: ghost danger button; hold 1s fills left→right; used for offboarding an agent/deleting a Space. M: fill linear 1000ms; early release drains 220ms. Alternative: type-the-name dialog for Space delete.
11. **Inputs / text field** — A: h32, r8, 1px `--border`, bg `--bg-surface` (or sunken), label above 12/500, helper/error below 12. S: hover border-strong, focus border-strong (no glow) + inner-button ring, error border danger + message with icon.
12. **Select / combobox / multi-select** — A: input + popover list r12 with 28–32px rows, check column, search at top for >8 items; member pickers show avatar + role.
13. **Switch & checkbox** — Switch 32×18 r pill, thumb stretches 2px on press, track accent when on; checkbox 16 r4, tick draws (stroke-dashoffset 160ms). Radio cards for plan/role choices.
14. **Tabs (underline + pill)** — Underline for page-level (2px accent), pill for in-card; glide indicator 200ms.
15. **Data table** — A: wrapper r12 1px border; header 36–40h `--bg-sunken` 12/500 text-2; rows 40h with 1px hairlines; first col 500; numbers right-aligned tabular; row hover overlay; selected row accent-soft + checkbox; sticky header; footer "Rows per page [10]" + pager (28px r8, active `--selected`). S: loading skeleton sheen; empty inline. M: row insert Rise 220ms; no sort animation.
16. **List row (members/agents)** — A: 56h: avatar (human circle / agent rounded-square + violet hairline) + name 14/500 + role/title 12 muted + status chip + trailing meta (cost/time) + chevron. S: hover reveals action buttons; "Needs you" chip amber.
17. **Entity card (agent profile)** — A: header avatar 40, name, model chip, status chip, probation badge; stats strip (tasks done, cost, uptime) with tabular numbers; tool tiles overlapping 16px; footer actions (Chat, Assign, ⋯).
18. **Org chart (circles/roles tree)** — A: nodes = cards r8 (title 13/500, subtitle 11 muted, avatar stack), connectors 1px `--border-strong` elbow lines with ring node, branch fold button with child count "3 ⌄", cost/headcount roll-up on collapsed branches (affectUI Agent Tree). S: selected (accent ring), vacant role = dashed border + "Hire" ghost button; agent-in-probation = violet dashed ring. M: fold 220–320ms grid/height, connectors draw 220ms.
19. **Hiring / probation / offboarding timeline** — A: vertical timeline, nodes (hollow → filled), step label + date + actor, pending dashed, current step highlighted with sheen; probation shows day counter "Day 12 / 30" progress bar; offboarding checklist (handover, revoke access) with checks. M: node pop 280ms, strike-through draw on done items 420ms (Notchset).
20. **Kanban board** — A: columns (sunken tray r12, header title + count + WIP limit), cards r8 on surface w/ hairline: title 13/500 (2-line clamp), tags, assignee avatars, due. S: drag lift (L3 shadow + 1° tilt none), drop target highlight accent-soft, WIP exceeded = column outline danger + shake 280ms; keyboard move via Tab+Enter. M: card enters column from its origin side 320–460ms.
21. **Task detail / list with subtasks** — concentric card (AI Task List): outer r16, inner r14, rows with status glyph (hollow/spinner/check/x), meta right ("6 files"), indent 16 for subtasks, progress "4/7".
22. **Goal / OKR card** — A: title, progress ring or bar, key results list with current/target tabular numbers, owner avatars, confidence chip.
23. **KPI / stat strip** — A: 3–4 cells in one bordered strip (Stat Card): label 12 muted, value 28–32/600 tabular, unit 12, sparkline 60×24 with end dot, delta chip coloured by good/bad (not up/down) + comparison text. M: count-roll 400ms on load/update.
24. **Charts** — hairline gridlines at 6% alpha, 12px axis labels `--text-3` tabular, series: accent, then violet, teal, amber (≥3:1 between adjacent), prior period dashed 1px, area fill 12% → 0 gradient, tooltip = popover. Always show legend/direct labels; never rely on colour only.
25. **Automation / signal builder** — A: vertical flow of step cards (Trigger → Condition → Action), 16px connectors with "+" insert buttons, each card has icon tile, summary sentence with inline chips (`when` `agent` `channel`), run history row with status dots; Signals list with source icon, timestamp, severity dot.
26. **Chat thread (human ↔ agent)** — A: 720 max-width column; human message = right-aligned bubble `--hover`-tint (alpha .04–.08), r16 w/ 8px tail corner, 14/22; agent message = full-width text, NO bubble, agent avatar 24 + name 12/500 muted + timestamp 10; consecutive messages collapse headers; reactions chips; delivery ticks for human. S: streaming (caret + sheen on last word), error (inline retry), selected for quote. M: new message Rise 4px/220ms; streaming words fade in; scroll-to-bottom pill.
27. **Chat composer** — A: r16 box, 1px border (ring-as-border), growing textarea (max 8 lines), bottom bar: `+` attach, mode/model select, mention `@`/slash `/`, mic, round send (ink fill when text exists, disabled grey when empty); footer strip "Enter to send · Shift+Enter newline", attachments as chips above. S: focus = border-strong; disabled while awaiting approval shows "Waiting for you above".
28. **Tool-call group (collapsed) + row** — A: header "🔧 3 tool calls ⌃" (12/500 text-2); row h28: status dot/spinner, tool name mono 12, server pill, arg summary (ellipsis), diff stats `+6 −3` green/red, duration, chevron; failed row tinted danger-soft. Expanded: ARGUMENTS / RESULT 11px caps labels over mono code blocks (sunken, r8, 12px). M: fold 320ms/220ms; running row shows Sheen on the name.
29. **Approval card (inline in chat)** — A: r12 card with amber 3px left edge or amber soft header "Needs you"; title "{Agent} wants to {action}" (action bold), target chip (repo/space/resource), quoted reason, "What will happen · N" list (files/diffs/side effects), risk chip (Low/Risky), scope segmented (Just once / 1 hour / Always), buttons: Deny (ghost, Esc) · Allow (primary ink, ↵). S: pending (amber), approved (collapses to one-line "Approved by you · 14:02" success), denied, expired, auto-approved by policy. M: resolve → fold to one-line 320ms with check Pop; countdown line 2px if timed (Notchset toast).
30. **Question/ask card (agent asks human)** — A: question title + close, radio options (tiles r8 hover), "Something else…" field, pager "‹ 1/3 ›", Skip (ghost) / Continue (accent pill) (beautifului.dev).
31. **Agent run strip / steering** — A: pinned header: title, model · "Step 2 of 5", `Running · 2m 08s` pill, pause; step list with check/spinner/dashed-circle, per-step duration; steer input "↵ next step · ⌘↵ interrupt now". M: spinner + Sheen; step body fold 380/260.
32. **Agent inbox ("Needs you" queue)** — A: groups NEEDS YOU (n) / RUNNING (n) / DONE, items = cards with agent mark, task title, one-sentence summary, state line "Waiting for you · 6m", counters, inline expand with timeline and Reject/Approve. Surfaced in sidebar with count badge and ⌘K.
33. **Toasts & notifications** — Toast r12 elevated, icon tile + title 13/500 + 1-line body + action link, 2px countdown line along the bottom, stack with 72px offset; types by glyph + soft tint. Enter Rise 20px/320–420ms, exit shrink .96 + fade 200–260ms; max 3; errors persist until dismissed; bell panel opens from top-right clip 320ms, list rows fold away 320ms after action.
34. **Dialog / drawer / popover** — Dialog r16 w 480–560, header 15/600 + close, body 24 padding, footer right-aligned actions, scrim `black/36–50` (blur ≤ 8px optional; Aceternity black/85+blur12 is too heavy); native `<dialog>`; open scale .98→1/220ms. Drawer: right sheet 420–480 for entity detail, bottom sheet with snap points (coss) on mobile. Popover r12 with L3 shadow.
35. **Empty state** — A: 36–40px icon tile (r8, border) or small composed illustration (stacked cards), title 16/600, one-line 13 muted, ≤34ch wrap, primary + secondary action, optional "Learn more" link. M: frame settles 460ms (or none). Context copy: "No agents on probation. Hire one from a role" rather than generic.
36. **Sign-in / onboarding** — Sign-in: centred card r16–24, logo tile, title 24/650, subtitle 13 muted, SSO buttons (full-width h40 r10, icon + label; or 3 squares), "or" divider, email + password (h40, r10), primary ink button, link row; steps rise 6px/300ms; OTP digits pop, wrong code shakes. Onboarding: split view — left 40% brand panel (calm gradient allowed only here) with vertical stepper (active = filled row, done = check, pending = muted), right form; progress "Step 2 of 4"; first-run checklist inside empty Space ("Create your first role", "Hire an agent", "Invite a teammate").
37. **Settings** — Frame primitive: tray r16 containing group header (title 14/600 + description 13 muted) and inset rows (r14 panel) with label/description left and control right; sticky left sub-nav; destructive zone at bottom with hold-to-confirm. S: saved indicator inline ("Saved ✓" 1.2s) instead of toast for field-level saves.
38. **Skeleton & loading** — skeletons use `--bg-sunken` with Sheen; agent-working inline mark (small 12px pulsing dot or 3×3 pixel mark); never full-screen spinners except boot.
39. **Kbd & shortcut hints** — `<kbd>` h20 r5 mono 11/500, 1px border-strong, bg surface; shown in buttons/menus/tooltips.
40. **Tooltip & hover card** — tooltip 12px on `#1B1A17`(light)/`#EDEDEC`(dark inverted) r6 px8 py4, 160ms fade, 400ms delay; hover card r12 L3 for member/agent preview (avatar, role, status, last activity).

(40 listed; the first 34 are the highest-priority adoption set.)

---

## Implementation hints for CSS Modules + custom properties
- Define tokens on `:root` and `:root[data-theme="dark"]`; also under `@media (prefers-color-scheme: dark){ :root:not([data-theme="light"]) {…} }`. Derive hover/selected from `color-mix(in srgb, var(--text-1) 5%, transparent)` so only text colour changes per theme.
- Elevation, radius, motion, density, and control-height tokens as vars; `data-density="compact|comfortable"` adjusts `--control-h` and row heights.
- Use `@starting-style` + `transition` for popover/dialog enter, `interpolate-size`/grid-rows for fold, `view-transition-name` for the shared-highlight glide where supported; fall back to simple opacity.
- CJK: set `:lang(zh)` line-height +.1, `letter-spacing:0`, `font-synthesis: none`, avoid italic in Chinese UI (Halcyon-style italic H1 is Latin-only).
