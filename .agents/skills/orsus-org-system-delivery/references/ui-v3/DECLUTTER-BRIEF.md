# v5 per-area declutter (binding)

Read `V5-SPEC.md` (§C rules are the core of this task), then look at your area in the running lab. The shared layer is already decluttered: `Card` defaults to plain, `KpiCard` is a plain stat, tables/lists have no row borders, `secondary` buttons are ghost-with-fill, inputs are borderless, tabs are underline. Your area still adds its own chrome in local CSS/TSX — remove it.

Lab: `lab`. Own dev server on your port (`<repo>/apps/web/node_modules/.bin/vite --config vite.config.mjs --port <port> --strictPort`, background). Type check must end at 0: `<repo>/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`. Browser: `mcp__Claude_Browser__*` (ToolSearch to load if deferred), your own tab via `tabs_create`, pass `tabId` on every call; if `navigate` is denied, close stale tabs you own and retry; programmatic hash changes may not re-render — reload or click instead.

For every screen in your area:
1. Remove local borders, rings, backgrounds and shadows that frame sections, KPIs, charts, list rows, filter bars and inputs. Replace frames with spacing (24–40px between sections) and plain section titles.
2. Buttons: keep at most one filled (primary) button per view. Turn repeated per-row buttons (e.g. "Approve" on every row) into a hover/focus-revealed ghost icon/text action or a single bulk action; move rare actions into a "…" menu. No visible button rows of 3+.
3. Icon tiles: remove decorative colored tile backgrounds behind icons in lists; keep plain icons or avatars. Keep categorical color only where it carries meaning (a small dot/stripe).
4. Grid objects (plugins, projects gallery, board cards, dashboards gallery) use `Card variant="tile"` (borderless, hover fill), not bordered boxes.
5. Floating layers (menus, dialogs, sheets, composer, toasts) keep elevation.
6. Keep information and functionality; this is a chrome reduction, not a content cut. Keep all flows working.
Check each changed screen at 1440 light zh and 390 dark zh, with no console errors. Report per screen: what chrome you removed, the buttons you consolidated, and anything you could not simplify and why.
