# v4 area re-skin and gap closure — common brief (binding)

Read first: `V4-VISUAL-SPEC.md` (why v3 was rejected and the target look), `LAB-ARCH.md`, `GAPS.md`, then the catalogs in the running lab: `/#/system/catalog` (v4 components: Button variants incl. danger-soft/link/round, Card + CardHeader/CardBody/CardFooter, BentoGrid/BentoCell, KpiCard, Stat count-up, Illustration with 12 variants, Avatar hue gradients, StatusChip, DataTable, ListRow, Sheet, Dialog…) and `/#/system/charts` (chart kit in `src/ds/charts`: AreaChart, LineChart, BarChart, BarList, DonutChart, RadialProgress, Gauge, Sparkline, Heatmap, Tracker, Funnel, RadarChart, ProgressBar, Legend; README in `src/ds/charts/README.md`). Lab: `lab`. Start your own dev server on your port: `<repo>/apps/web/node_modules/.bin/vite --config vite.config.mjs --port <port> --strictPort` (background); bare app at `/?embed=1#/route`. Type check: `<repo>/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` must stay at 0.

## The bar
The owner still finds the UI "ugly, primitive, not modern": buttons, boxes and layouts look default and there are no attractive charts. Inheriting the new tokens is NOT enough. Re-design each screen's layout and composition to the level of Linear, Vercel, Attio, Stripe dashboard and Notion Calendar:
- Compose with Cards, BentoGrid and KpiCard; give every overview screen a visual summary (KPIs with sparklines, a primary chart, a distribution chart) before the detailed list.
- Lists: one card per list containing a DataTable or ListRows with rich cells (avatars, status chips, progress bars, sparklines, relative times), grouped sections with sticky headers. Never one bordered box per row.
- Detail pages: page header + two columns (main 2/3 with sections in cards; side 1/3 properties card with avatars, chips, dates, quick actions).
- Use charts where data exists (cost, throughput, success rates, progress, pipelines, scorecards, activity heatmaps, uptime trackers). Every chart from the kit, with tooltips.
- Empty states use `Illustration` + `EmptyState`. Loading uses layout-matching skeletons.
- Typography hierarchy per spec §2 (display/page/section/card titles, KPI numbers). Use categorical colors for projects, Spaces and tags; status chips with dots.
- Micro-interactions: hover lift on interactive cards, transitions per spec §7.
Do not edit `src/ds`, `src/ds/charts`, `src/theme-next`, `src/primitives-next` or `src/app` except a one-line fix you clearly need (tell the lead). If a shared component is missing a variant, build it locally in your area and report it.

## Gaps and verification
Close every item in `GAPS.md` that belongs to your area (defects + interactions never clicked through), and run the verification matrix in `GAPS.md` for every screen in your area: 1440 light zh · 1440 dark en · 1024 light en · 390 dark zh · 390 light en · compact and comfortable once · simulated states once per screen family · reduced motion once (emulate with `matchMedia` override or devtools) · one keyboard-only flow per area · console clean · tsc 0. Use the built-in browser tools (`mcp__Claude_Browser__*`, ToolSearch to load if deferred), your own tab via `tabs_create`, and pass `tabId` on EVERY call. Zoom in on details. Fix what you find. Play every flow of your area through the flow player.

## Report
Screens re-designed (before → after in one line each), charts used where, GAPS items closed with how you verified them, the matrix cells you actually viewed, and anything left with the reason. Never claim a check you did not run.
