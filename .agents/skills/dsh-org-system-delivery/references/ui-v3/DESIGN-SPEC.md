# Cantilune UI v3 — design spec ("Paper & Ink")

Binding for every lab screen. Inputs: `research/references.md` (component patterns #1–#40 referenced as P1…P40), `research/inventory.md` (real code), `FLOWS.md` (journeys), `current/` (today's screenshots). Where this file and references.md differ, this file wins.

## 1. Why v3 differs from v2
v2 kept the old DSH values (cream canvas, violet everywhere, 36px controls, 20–28px radii) and only flattened layouts; the owner still found it ugly and it did not map to code. v3 changes the **values** of the existing `--dsw-*` tokens and the **CSS of the existing ui-primitives**, adds the **missing shared primitives**, and designs **every flow** with real states. Token names, component names, slots and Remote methods stay the product's, so landing is: replace token values in `ui-theme`, replace `*.module.css` in `ui-primitives`, add new primitives, then re-lay-out feature packages.

## 2. Principles
1. Quiet by default, loud only for "Needs you". Neutral ink on paper; color is rationed to status, selection and agent identity.
2. One inset content panel on a paper canvas (P1). Inside it, separate with whitespace, hairlines and one fill step. Shadows only on floating layers.
3. Humans are ink, agents carry Cantilune violet: human avatar = circle; agent avatar = rounded square (r6) with a 1px violet ring; never color alone — always shape + label.
4. Calm density: 13px UI text, 14px reading text, 28px default controls.
5. Motion explains change: rise, glide, fold, pop. Exits are faster than entrances. Reduced motion = 80ms fades.
6. Every list/detail/form shows loading, empty, error, offline, forbidden, conflict, undo (FLOWS.md cross-cutting states).

## 3. Color (exact values; light / dark)
Neutrals are warm-gray ("paper"); hover/selected/pressed are alpha overlays of the ink color so both themes derive from one rule.

| Role | Light | Dark | Maps to existing token |
|---|---|---|---|
| canvas (shell, sidebar) | `#F6F5F1` | `#0F0F10` | `--dsw-alias-bg-base`, `--dsw-specific-sidebar-fill` |
| surface (inset panel, cards, popovers) | `#FFFFFF` | `#171718` | `--dsw-alias-bg-layer-1/2` |
| sunken (inputs wells, table header, segmented track, code) | `#EFEEE9` | `#121213` | `--dsw-alias-bg-module-platform`, markdown code block |
| elevated (menus, dialogs, toasts) | `#FFFFFF` | `#202022` | `--dsw-alias-bg-layer-3`, `--dsw-specific-menu` |
| hover / selected / pressed | ink 4.5% / 7% / 10% | white 5% / 8% / 11% | `--dsw-alias-interactive-bg-*` |
| hairline / strong | ink 9% / 16% | white 8% / 16% | `--dsw-alias-border-l2` / `l4` |
| text 1 / 2 / 3 | `#1B1A17` / `#57554E` / `#6F6C64` | `#EDEDEC` / `#A5A5A3` / `#8F8F8D` | `--dsw-alias-label-primary/secondary/tertiary` |
| placeholder/disabled only | `#9A978E` | `#6B6B69` | `--dsw-alias-label-caption` |
| primary button (ink) | `#1B1A17` on, white text | `#EDEDEC`, `#0F0F10` text | `--dsw-alias-button-primary-fill` |
| accent (selection, links, focus, the one "go" action) | `#3F44D1` / soft `#ECEDFB` | text `#9DA1FF`, fill `#5B60F0` / soft 16% | `--dsw-alias-brand-accent`, `--dsw-alias-link`, `--dsw-alias-state-business-*` |
| agent identity (Cantilune violet) | `#6A3FC4` / soft `#F0EAFB` / ring `#8B5CF6` | `#BE9CFF` / soft 16% | new `--dsw-alias-agent`, `--dsw-alias-agent-soft`, `--dsw-alias-agent-ring` |
| success | `#17754A` / `#E3F5EA` | `#5FC88A` | `--dsw-alias-state-success-*` |
| needs-you / warning | `#8A5A0B` / `#FFF1D6`, dot `#DF911A` | `#F2B24C` | `--dsw-alias-state-warn-*` |
| danger | `#C42B2F` / `#FDECEA` | `#FF7B70` | `--dsw-alias-state-error-*` |
| info / running | `#1F63B5` / `#E6F0FB` | `#6AB6FF` | new `--dsw-alias-state-info-*` |
| scrim | ink 36% | black 55% | `--dsw-alias-bg-mask-1` |
Per-Space accent presets (indigo default, violet, teal, green, amber, rose) only rebind the accent row; agent violet is fixed. Status map (all surfaces): queued = text-3 hollow dot · running = info + sheen · needs you = amber + count · done = success · failed = danger · paused = text-3 · probation = agent dashed ring · offboarding = text-2 hatch. Status chips always carry a glyph.

## 4. Typography
- UI family: **Inter** (variable, shipped as woff2 in ui-theme like Cantilune Display) then `"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei UI",system-ui`. Mono: `"JetBrains Mono","SF Mono",ui-monospace`. Cantilune Display only for the wordmark.
- Inter features: `"cv11","ss03"`; `tabular-nums` on every aligned/updating number.
- Scale: page title 24/32 600 (−0.02em Latin) · section 16/24 600 · card/dialog title 15/22 600 · reading body 14/22 (CJK 14/24) · UI default 13/20 500 for nav/buttons, 400 for text · meta 12/16 · micro 11/14 500 (Latin badges/timestamps only; CJK minimum 12px) · KPI 28/32 600 tabular.
- CJK: letter-spacing 0 (negative tracking only via `:lang(en)`), `text-autospace: normal`, no italics, no caps eyebrows (use 12px 600).

## 5. Shape, elevation, density
- Radii: `--dsw-radius-xs 4` (kbd, chips) · `sm 6` (badges, small inputs, agent avatar) · `md 8` (buttons, inputs, nav rows, cards inside panels) · `lg 12` (cards, popovers, table wrapper, toasts) · `xl 16` (dialogs, composer, inset panel, sheets) · `panel 16`. Concentric rule: inner = outer − inset. Keep superellipse corner-shape.
- Elevation: L0 canvas; L1 surface + hairline; L2 hover-raised card `0 1px 2px ink/6%`; L3 popover/menu `0 0 0 1px hairline, 0 8px 24px -6px ink/18%`; L4 dialog `0 0 0 1px hairline, 0 24px 64px -12px ink/28%` + scrim. Never border + soft shadow on the same in-panel element.
- Controls: 24 compact · 28 default · 32 large; inputs 32; list rows 36; table rows 40; nav rows 32. Spacing 4/8/12/16/24/32. Sidebar 248, rail 56. Content max width 720 (chat, docs), 1120 (boards, dashboards). Touch (`pointer:coarse`): 40px min, 16px inputs.
- Icons: one stroke set (Lucide geometry), 1.5px, 16px in controls, 14 in dense rows, 20 in empty states. Tool/agent glyph tiles: 20px r6 sunken.

## 6. Motion tokens
`--ease-out cubic-bezier(.22,1,.36,1)` default · `--ease-standard cubic-bezier(.4,0,.2,1)` · `--ease-pop cubic-bezier(.34,1.56,.64,1)` small settles only · durations 120 / 160 / 220 / 320 / 420ms · exit = enter × 0.65. Patterns: Rise (4px + fade, 220) · Glide (shared highlight between rows/tabs, 160–220) · Fold (grid-rows 0fr→1fr, 320/220) · Pop (.86→1, 200) · Sheen (running/skeleton, 1.4s) · Count roll (200). Use `@starting-style`, `popover`, `<dialog>`, `interpolate-size` where supported. Never animate chat history re-render, scroll position, or sorts > 8 rows.

## 7. Focus, hover, press
Focus-visible: 2px accent ring at 55% alpha, offset 2 (−2 inside scroll containers); text fields change border to strong instead. Hover = overlay 120ms. Press = pressed overlay + 1px dip on filled buttons. Disabled 45%. Selected nav = surface fill + 2px accent edge bar.

## 8. Do not copy
Glow/aurora/beam/spotlight/shader backgrounds, gradient text, glass for primary surfaces, neumorphism, neon, 3D heroes, mono-caps everywhere, sub-4.5:1 text, 11px CJK, infinite decorative loops on persistent screens. The only gradient allowed is a calm brand panel on the sign-in/onboarding left column.

## 9. Component set (lab `src/ds/`)
Restyled real primitives (CSS override in `src/primitives-next/`): Button (primary/accent/secondary/ghost/danger/icon; 24/28/32; loading; hold-to-confirm P10), Input, InlineEditor, Checkbox, Switch, SegmentedControl, SegmentedTabs (underline P14), Pill, Tag (status chip with glyph), Menu/MenuSurface, Modal (P34), Toast (P33), Tooltip/HoverCard (P40), StateDot, DisclosureRow, ShortcutKeys (P39), RiskConfirmation.
New shared primitives (to land in ui-primitives): Avatar + AvatarStack (human/agent), StatusChip, EmptyState (P35), Skeleton + SkeletonRows (P38), DataTable (P15), ListRow (P16), StatStrip + Sparkline (P23), ProgressBar + ProgressRing, Drawer/Sheet (P34), Combobox/MemberPicker (P12), Field (label/help/error), FilterBar (P7), Stepper/Timeline (P19), BoardColumn + BoardCard (P20), Banner/Notice, ConflictNotice, Breadcrumb + PageHeader, KbdHint.
Domain components (land in their feature packages): Sidebar + SpaceSwitcher + UsageCard (P2–P5, ui-sidebar), CommandPalette (P6), OrgTree (P18, client-ui-org), AgentCard (P17, client-ui-resident), ChatThread/Composer/ToolCallGroup/ApprovalCard/QuestionCard/RunStrip (P26–P31; ui-chat, ui-conversation, ui-tool, ui-approval, ui-user-questions), NeedsYouInbox (P32, client-ui-home-inbox), AutomationBuilder (P25, ui-schedule + goals-dashboards), GoalCard (P22), Charts (P24), SettingsFrame (P37, ui-settings-general), AuthCard + OnboardingSplit (P36, ui-settings-account, apps/desktop).
