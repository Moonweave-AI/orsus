# UI v3 design lab

A working prototype of the whole organization-system product: every flow from first launch and sign-in to creating, using, revising, archiving and restoring each object, built on the real `ui-primitives` source with v3 styles. It is a design reference for the refactor, not product code; the product has not been changed to match it yet.

- `FLOWS.md`: the flow catalog (about 50 flows in 8 areas) with each step's status: live (Remote and UI exist), ui-gap (Remote or service exists, no UI), be-gap (needs backend).
- `DESIGN-SPEC.md`: the visual language ("Paper & Ink"): color values for light and dark, type scale, radii, elevation, motion, and the component set.
- `LAB-ARCH.md`: how the lab is built and how each part lands in the repository (token values → `ui-theme`, `src/primitives-next/*.module.css` → `ui-primitives`, `src/ds` → new `ui-primitives` exports, `src/screens` and `src/domain` → the owning feature packages).
- `research/inventory.md`: code-grounded inventory of today's surfaces, slots, Remotes and gaps. `research/references.md`: the reference-site study (21st.dev, Aceternity UI, affectUI, beautiful-ui.dev, Origin UI / coss, Uiverse, motionsites.ai).
- `BUILDER-BRIEF.md`, `QA-BRIEF.md`: the instructions the lab was built and checked against.

## Run the lab
From this directory, with the repository dependencies installed (`pnpm install` at the root):

```bash
cd lab && ../../../../../../apps/web/node_modules/.bin/vite --config vite.config.mjs --port 8832
```

Open `http://localhost:8832/` for the lab (screen and flow index, flow player, inspector with landing information, state simulator, theme, language, accent, density and device controls), or `http://localhost:8832/?embed=1#/home` for the bare app. `vite build --config vite.config.mjs` writes a static `dist/`; the lab page loads the app from the sibling `app.html` in a build, so copy `dist/index.html` to `dist/app.html` before serving it. Demo data lives in browser storage; use "Reset demo data" in the lab to start over.

Type check: `cd lab && ../../../../../../node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` (the lab is outside the repository TypeScript programs and gates).

## Known limits
Builders and QA verified each area only in part: every flow step is reachable and the main create, edit, undo and restore paths were clicked through, but not every screen was viewed in every theme, language, width and density. Simulated states are implemented everywhere and were exercised on most screen families. The Inter font files are redistributed under the SIL Open Font License (`lab/src/fonts/Inter-OFL.txt`).
