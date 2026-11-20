# UI design lab (v5)

A working prototype of the whole organization-system product: every flow from first launch and sign-in to creating, using, revising, archiving and restoring each object, built on the real `ui-primitives` source with restyled CSS. It is a design reference for the refactor, not product code; the product has not been changed to match it yet.

The current design is v5: native DSH interaction patterns (Settings from the avatar account menu, the native sidebar work tree), agent work rendered as conversation turns (channels, Creator-mode agent creation, offboarding, charter edits, automation creation), and a decluttered layout (no frames around sections, KPIs, charts or rows; one filled button per view). It keeps the v4 palette, type scale, avatars, illustrations and chart kit.

## Documents, newest first
- `V5-SPEC.md`: binding rules for native DSH patterns, agent-mode alignment and declutter. Read this first.
- `V4-VISUAL-SPEC.md`: palette, type scale, elevation, components and the chart kit (`lab/src/ds/charts`).
- `DESIGN-SPEC.md`: the v3 baseline that v4 and v5 override where they differ.
- `FLOWS.md`: the flow catalog (about 50 flows in 8 areas) with each step's status: live (Remote and UI exist), ui-gap (Remote or service exists, no UI), be-gap (needs backend).
- `LAB-ARCH.md`: how the lab is built and how each part lands in the repository. Token values go to `ui-theme`, `src/primitives-next/*.module.css` to `ui-primitives`, `src/ds` to new `ui-primitives` exports, and `src/screens` and `src/domain` to the owning feature packages.
- `research/inventory.md`: code-grounded inventory of today's surfaces, slots, Remotes and gaps. `research/references.md`: the reference-site study (21st.dev, Aceternity UI, affectUI, beautiful-ui.dev, Origin UI / coss, Uiverse, motionsites.ai).
- `GAPS.md`, `LEFTOVERS.md`: the gap lists that the verification rounds closed.
- `BUILDER-BRIEF.md`, `QA-BRIEF.md`, `RESKIN-BRIEF.md`, `DECLUTTER-BRIEF.md`, `VERIFY-BRIEF.md`: the instructions each build and verification round followed.

## Run the lab
From this directory, with the repository dependencies installed (`pnpm install` at the root):

```bash
cd lab && ../../../../../../apps/web/node_modules/.bin/vite --config vite.config.mjs --port 8832
```

Open `http://localhost:8832/` for the lab (screen and flow index, flow player, inspector with landing information, state simulator, theme, language, accent, density and device controls), or `http://localhost:8832/?embed=1#/home` for the bare app. `lab/vf.html` renders the app in a scaled iframe at a real width for screenshots (`?w=&h=&z=&r=<route>&t=light|dark&l=zh|en&d=comfortable`). `vite build --config vite.config.mjs` writes a static `dist/`; the lab page loads the app from the sibling `app.html` in a build, so copy `dist/index.html` to `dist/app.html` before serving it. Demo data lives in browser storage; use "Reset demo data" in the lab to start over.

Type check: `cd lab && ../../../../../../node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` (the lab is outside the repository TypeScript programs and gates).

## Known limits
Every flow step is reachable. The create, edit, undo, restore and Creator-conversation paths were clicked through, and almost every screen was viewed at 1440 light zh, 1440 dark en, 1024 light en, 390 dark zh and 390 light en. A few cells and interactions remain unchecked: trash with items in Space, a real-mouse hold on hold-to-confirm (only synthetic pointer events were used), and compact density on org and Space screens. Small known defects:
- Focus falls to the page body after a route-driven task sheet or the folder-unlink confirmation closes.
- Radar axis labels are truncated on narrow probation cards.
- The org KPI row is cramped at 390.
- Archived rows show two text actions.

The Inter font files are redistributed under the SIL Open Font License (`lab/src/fonts/Inter-OFL.txt`).
