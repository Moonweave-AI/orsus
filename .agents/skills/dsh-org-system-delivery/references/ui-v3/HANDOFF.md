# Handoff: Cantilune UI redesign (design lab v5)

For the implemented product, screenshot coverage and open acceptance work, see the [UI v5 product handoff](PRODUCT-HANDOFF.zh.md).

## State
- Repository worktree `<repo>` = `cantilune-org-worktrees/integration`, branch `org/integration` (pushed). Never touch the owner checkout or `main`.
- Design lab (working React + Vite prototype of the whole product): `.agents/skills/dsh-org-system-delivery/references/ui-v3/lab`. Run and type-check instructions are in `README.md` next to this file. Published preview (private): https://claude.ai/artifact/PHtgbYAHbsdMk8ukYnrYfu
- The real product has NOT been refactored to the lab yet. That is the next job.

## Read first
1. `V5-SPEC.md` — binding rules: follow native DSH patterns (Settings from the avatar account menu; native sidebar work tree), render all agent work with conversation components (channels, Creator-mode agent creation, offboarding, charter, automation creation), declutter (no frames around sections/KPIs/charts/rows, one filled button per view).
2. `V4-VISUAL-SPEC.md` — palette, type, elevation, chart kit.
3. `LAB-ARCH.md` — how each lab part maps to repo packages; `FLOWS.md` — ~50 flows with status live / ui-gap / be-gap.
4. Owner preferences (must keep): read the native code before designing; no invented patterns; minimal boxes and buttons; zh + en copy for everything.

## How to land it (suggested order)
1. Tokens: `lab/src/theme-next/tokens.css` values → `packages/client/ui-theme/src/styles` (same `--dsw-*` names).
2. Primitive styles: `lab/src/primitives-next/*.module.css` → `packages/client/ui-primitives/src/` (class names unchanged).
3. New shared components: `lab/src/ds/*` (incl. `ds/charts`) → new `ui-primitives` exports.
4. Feature screens: `lab/src/screens/<area>` and `lab/src/domain/<package>` → the owning packages (each screen's `meta` in its `index.ts` names package, slot, files, Remotes).
5. Backend gaps marked `be-gap` / `ui-gap` in `FLOWS.md` need Remotes before their screens can ship.
Follow root `AGENTS.md`: locale-owned copy, CSS Modules only, snapshots and tests for user-visible changes, upgrade guides for breaking changes.

## Known limits
A real 1 s mouse hold on hold-to-confirm was only tested with synthetic events. Resident activity series and plugin ratings are demo data with no Remote.
