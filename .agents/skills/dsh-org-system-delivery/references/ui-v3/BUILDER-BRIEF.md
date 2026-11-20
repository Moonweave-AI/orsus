# v3 domain builder brief (common; read fully)

You build one area of the Cantilune UI v3 lab: a working prototype of every flow in your area, designed to the v3 visual language and mapped to real code. Read first: `LAB-ARCH.md`, `DESIGN-SPEC.md`, `FLOWS.md` (your rows + cross-cutting states), `research/inventory.md` (your packages, components, Remotes), `research/references.md` (the component patterns P# named in your prompt), and today's screenshots of your area in `current/` (see `current/index.md`) — v3 must be clearly better and must fix the problems listed there.

## The lab today
`lab`. Dev server for the lead runs on :8832; start YOUR OWN dev server on your port (`<repo>/apps/web/node_modules/.bin/vite --config vite.config.mjs --port <port> --strictPort`, background). Lab chrome at `/`, bare app at `/?embed=1#/<route>`. Study the reference area `src/screens/work/` (task list, composer, peek, trash; flows C4/C6) and copy its patterns: `registerScreen` meta, `Page`, `StateGate` + `useScreenState` for simulated states, `toastUndo`, i18n `defineDict` with en/zh parity, store actions via `actions.<remote>.<method>`.
Shared components: `src/ds/index.ts` (catalog at `/#/system/catalog`). Use them; never restyle them locally; if one is missing or wrong, write the component in `src/ds/` only if it is genuinely shared (and mention it), otherwise keep it in your area folder.

## Ownership (parallel agents are working)
- You own `src/screens/<your areas>/` and `src/domain/<your packages>/`.
- Store: put your new types, seed data and actions in `src/store/domains/<area>.ts`; in the shared `store/types.ts`, `seed.ts`, `actions.ts` you may only add the one-line import/spread wiring for your file (re-read the file right before each small Edit; never rewrite these files). If the existing seed already models your objects, extend rather than duplicate.
- App shell (`src/app/`), lab (`src/lab/`), `src/ds/`, theme and primitives: do not edit, except adding a genuinely shared ds component as above or a nav count/route mapping in `app/nav.ts` for your screens (one-line edits).

## What "done" means for each flow in your area
1. Every step in FLOWS.md is a reachable screen or overlay, registered with full meta (flows, package, slot, files change/add from inventory, remotes, status live/ui-gap/be-gap, i18nNs, notes on landing).
2. The full lifecycle works on the in-memory store: create → appears in list → open detail → edit/revise (with revision history and restore where the object has history) → archive/delete with undo → restore. Validation and error messages on forms.
3. All simulated states render: loading (skeleton), empty first-run, empty filtered, error+retry, offline, forbidden, conflict, optional-method-missing (control hidden/disabled with reason).
4. Each flow registered with `registerFlow` and playable step by step with captions in en/zh.
5. Visual: DESIGN-SPEC values only; no nested boxes; one primary/accent action per view; humans circle avatars, agents rounded-square violet-ringed; tabular numbers; zh/en dates via i18n formatters (no English leaks in zh).
6. Responsive: 1440, 1024, 390 (single column, sheets become bottom sheets, ≥40px touch targets). Light and dark. Compact/default/comfortable.

## Verification (required; report only what you did)
Use the built-in browser tools `mcp__Claude_Browser__*` (ToolSearch to load if deferred): open your own tab with `tabs_create`, pass `tabId` every call. Play each of your flows end to end through the flow player. Screenshot every screen at 1440 light zh, plus dark and 390 for the main ones, en for at least one per flow; zoom into details. Fix anything ugly or broken. Read the console. Run the type check (`cd lab && <repo>/node_modules/.bin/tsc -p tsconfig.json --noEmit` or the path foundation-app used; see tsconfig.json) and keep it clean for your files.

## Report
Files added/changed, screens and flows registered (with status), what you verified (width × theme × language), defects fixed, open issues, and backend gaps you designed for.
