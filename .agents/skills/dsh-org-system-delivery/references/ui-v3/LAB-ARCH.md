# Cantilune UI v3 lab — architecture and conventions (binding)

The lab is a React + Vite app at `lab` that renders the REAL `ui-primitives` source from the repo worktree with v3 styles, plus new components written exactly as they would land. It is a working prototype of the whole product over an in-memory store. Read `DESIGN-SPEC.md`, `FLOWS.md`, `research/inventory.md`, `research/references.md` first.

## Run and build
- Dev: `cd lab && <repo>/apps/web/node_modules/.bin/vite --config vite.config.mjs --port <your port> --strictPort` (run in background). Build: same binary with `build --config vite.config.mjs` → `dist/`.
- Type-check is not wired; keep TypeScript clean anyway (strict types, no `any` without reason).
- Aliases: `@prim/*` → `packages/client/ui-primitives/src/*` (real components; import single files, e.g. `@prim/Button.tsx`, `@prim/icons/index.tsx`), `@theme/*` → `packages/client/ui-theme/src/styles/*`. `react`/`react-dom` are aliased. Do not add npm dependencies; use what the aliases provide and plain React/CSS.
- CSS override: any `X.module.css` imported by a file under ui-primitives/src is replaced by `src/primitives-next/X.module.css` when that file exists. Write the override with the SAME class names the component uses (read the original .module.css and the .tsx first). Landing = copy the file over the original.
- NEVER edit files in the repo worktree.

## Directory layout (`src/`)
| Path | Owner | Lands in |
|---|---|---|
| `theme-next/tokens.css` | foundation-visual | `ui-theme/src/styles/design-platform.css` + `base.css` values (same `--dsw-*` names; new names listed in DESIGN-SPEC §3) |
| `theme-next/fonts.css`, `fonts/` (Inter woff2 already copied; OFL) | foundation-visual | `ui-theme/src/styles` |
| `primitives-next/*.module.css` | foundation-visual | `ui-primitives/src/*.module.css` |
| `ds/<Name>.tsx` + `ds/<Name>.module.css`, `ds/index.ts` | foundation-visual | new exports in `ui-primitives` |
| `ds/icons.tsx` | foundation-visual | re-exports real `@prim/icons` + missing icons in the same component style (`ui-primitives/src/icons`) |
| `store/` (in-memory domain store, seed data, Remote-named actions, failure injection) | foundation-app | (prototype only) |
| `i18n/` (`t()`, typed `{en, zh}` dictionaries per namespace, mirrors `ctx.locale.register`) | foundation-app | each package's `locales.ts` |
| `app/` shell: AppFrame, Sidebar, SpaceSwitcher, PageHeader, CommandPalette, router, Toast host | foundation-app | ui-layout, ui-sidebar, client-ui-command-palette |
| `lab/` chrome: screen/flow index, flow player, inspector, state simulator, theme/lang/accent/density/device controls | foundation-app | (prototype only) |
| `screens/<area>/<Screen>.tsx` + `.module.css` | domain builders | the owning feature package (see meta) |
| `domain/<package>/<Component>.tsx` | domain builders | that package |

## Contracts between parts
- Theme: `document.documentElement.dataset.theme = 'light'|'dark'` AND `body[data-ds-dark-theme]` present in dark (product selector). Accent: `body[data-accent]` ∈ indigo (default) | violet | teal | green | amber | rose. Density: `html[data-density]` ∈ compact|default|comfortable. Language: `html[lang]` zh-CN | en.
- Copy: no hardcoded user-visible strings in components; every string via `t('ns.key')` from `i18n/`, with both `en` and `zh`. Primitives take copy via props (as in the product).
- Styling: CSS Modules + `clsx` (alias not available → write a tiny `cx()` in `ds/cx.ts`), only `--dsw-*` tokens (+ the `--dsx-*` motion/type tokens defined in tokens.css), no literal colors in components, no Tailwind, no inline styles except component-local custom properties.
- Store API (`store/index.ts`): `useStore(selector)`, `actions.<remote>.<method>(args)` named after the real Remote methods in inventory §3 (e.g. `actions.space.createSpace`, `actions.workforcePage.createRequisition`, `actions.schedule.update`), each returning a Promise that honors the simulator (latency, error, offline, forbidden, conflict, missing optional method). Persist to localStorage key `cl-v3-store` with a "Reset demo data" action. Every mutation records an activity/revision entry so history screens work; deletes are soft with `undo()` for 8s, then permanent; archive/restore where FLOWS.md says.
- Screen registration (`app/registry.ts`): `registerScreen({ id, route, area, title: i18nKey, component, meta })` where `meta = { flows: ['C4',…], package, slot /* e.g. 'main#teams' */, files: { change: string[], add: string[] }, remotes: string[], status: 'live'|'ui-gap'|'be-gap', i18nNs, notes? }`. The inspector shows meta; be-gap screens show a visible "Needs backend" tag in the inspector and in the lab index, never in the product UI.
- Flows (`app/flows.ts`): `registerFlow({ id: 'C4', title, steps: [{ route, caption, setup?(actions) }] })`; the flow player walks steps.
- State simulator: per screen, the inspector can force `loading | empty | error | offline | forbidden | conflict | normal`; screens read it through `useScreenState()` and render the matching state using the shared components (`SkeletonRows`, `EmptyState`, `Notice`, `ConflictNotice`).

## Shared component APIs (foundation-visual implements; everyone uses)
`Button({variant:'primary'|'accent'|'secondary'|'ghost'|'danger', size:'sm'|'md'|'lg', icon?, loading?, holdToConfirm?, …button})` — wrap the real `@prim/Button.tsx` where its API allows; extend in `ds/` otherwise.
`Avatar({kind:'human'|'agent', name, src?, size:20|24|28|32|40|56, status?})`, `AvatarStack({people, max})`, `StatusChip({status:'queued'|'running'|'needs-you'|'done'|'failed'|'paused'|'probation'|'offboarding'|'draft'|'archived', label})`, `EmptyState({icon, title, body, primary?, secondary?})`, `SkeletonRows({rows, avatar?})`, `Notice({tone:'info'|'warn'|'danger'|'success', title?, children, action?})`, `ConflictNotice({onReload, onKeepMine})`, `DataTable({columns, rows, selectable?, onRowClick?, empty?, loading?})`, `ListRow({leading, title, subtitle?, trailing?, onClick?, selected?})`, `StatStrip({items:[{label, value, unit?, delta?, spark?}]})`, `Sparkline({data})`, `ProgressBar({value, tone?})`, `ProgressRing({value, size})`, `Sheet({open, onClose, title, width?, children, footer?})` (right drawer; bottom sheet on narrow), `Dialog({open, onClose, title, description?, children, footer})`, `Field({label, help?, error?, children})`, `TextInput`, `TextArea`, `Select({options})`, `Combobox/MemberPicker({options, value, onChange, multiple?})`, `FilterBar({filters, search?, views?, primary?})`, `Tabs({items, value, onChange, appearance:'underline'|'pill'})`, `Segmented`, `Switch`, `Checkbox`, `Radio/RadioCard`, `Stepper({steps, current})`, `Timeline({items})`, `BoardColumn`, `BoardCard`, `PageHeader({breadcrumb?, title, subtitle?, actions?, tabs?})`, `Kbd`, `Tooltip`, `Menu` (real `@prim/Menu.tsx`), `toast({title, body?, action?, tone?})`, `confirm({…})`.
Until a component exists, a builder may write it locally in the screen folder and tell the lead; do not create a second copy of a listed component.

## Quality bar
Light and dark, zh and en, compact/default/comfortable, 1440 / 1024 / 390 widths, keyboard focus visible, no horizontal scroll, every flow step clickable end to end with real state changes. Verify in the built-in browser (`mcp__Claude_Browser__*`, own tab via `tabs_create`, pass `tabId`). Report only what you actually checked.
