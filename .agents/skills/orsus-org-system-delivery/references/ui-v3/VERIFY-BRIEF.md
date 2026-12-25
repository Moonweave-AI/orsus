# v4 verification pass (binding)

You are a verifier-fixer. Building is finished; your job is to SEE and USE every screen and flow of your area, record evidence, and fix what is broken or ugly. Read `V5-SPEC.md` (binding: native Orsus patterns, agent work as conversation turns, declutter rules §C), `V4-VISUAL-SPEC.md` (palette, type, charts), `GAPS.md` first. Lab: `lab`. Start your own dev server: `<repo>/apps/web/node_modules/.bin/vite --config vite.config.mjs --port <port> --strictPort` (background). Bare app: `/?embed=1#/route`; lab with flow player and simulator: `/` (the app is in an iframe; drive it via `document.querySelector('iframe').contentWindow`). Type check (must end at 0): `<repo>/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`.

Browser: built-in tools `mcp__Claude_Browser__*` (ToolSearch to load if deferred). Open your own tab with `tabs_create` and pass `tabId` on EVERY call. Never touch another agent's tab. Screenshots lag a frame after navigation/animation: wait ~1s and capture again before judging. Use `zoom` on regions to inspect detail.

Theme/lang/density without the lab chrome: set `localStorage['cl-v3-prefs'] = JSON.stringify({theme:'dark'|'light', lang:'zh'|'en', density:'compact'|'default'|'comfortable', accent:'indigo'})` then reload. Reduced motion: you cannot emulate the media query; instead verify that every `@keyframes`/`transition` in your area's CSS is guarded by `@media (prefers-reduced-motion: reduce)` or duration tokens, and inject `*{animation-duration:0s!important;transition-duration:0s!important}` to confirm layouts settle correctly. Simulated states: use the lab inspector (Simulator tab) or `window.__CL__` helpers if present.

## Required evidence per screen (record in your report as a table)
1440 light zh · 1440 dark en · 1024 light en · 390 dark zh · 390 light en · compact once and comfortable once per area · each simulated state once per screen family (loading, empty, error, offline, forbidden, conflict, missing method) · reduced-motion check per area · one keyboard-only flow per area (real key events through the browser tool's `key` action, not synthetic JS): Tab order sensible, focus ring visible, Enter/Space activate, Esc closes overlays · console clean · no horizontal overflow at 390.
Every GAPS.md interaction for your area must be clicked through with real clicks/keys, and the resulting state observed.

## Fixing
Fix defects in place in your area's files. Shared files (`src/ds`, `src/ds/charts`, `src/theme-next`, `src/primitives-next`, `src/app`, `src/store/*.ts`, `src/lab`) only for clear bugs, with small targeted edits, re-reading the file right before each edit; mention each shared edit in your report. Never rewrite another area's files.
Also judge against V5: any remaining frame around a section/KPI/chart/row, any visible row of 3+ buttons, more than one filled button per view, decorative icon tiles, a settings entry outside the avatar menu, or agent output not rendered as a conversation turn is a defect to fix. Anything cramped, misaligned or low-contrast is a defect too. The emulated dark color scheme is ignored by the app: set dark via localStorage prefs as described above.

## Report
A per-screen matrix table with ✓ only for cells you actually viewed, the GAPS interactions you exercised with the observed outcome, defects fixed (file + one line), shared-file edits, and anything left with the reason.
