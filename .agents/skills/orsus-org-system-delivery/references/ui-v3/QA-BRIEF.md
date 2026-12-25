# v3 lab — unified QA and fix pass

Read `LAB-ARCH.md`, `DESIGN-SPEC.md`, `BUILDER-BRIEF.md` (the "done" definition) first. All areas are built; builders verified only parts. Your job: play every flow in your half end to end, look at every screen critically, and FIX defects in place. You may edit any file in the lab, but keep edits small and re-read a file right before each edit (another QA agent works in parallel on the other half; shared files `src/ds`, `src/app`, `src/theme-next`, `src/store/*.ts` belong to QA-A — QA-B asks the lead instead of editing them unless the fix is a one-liner).

Browser: built-in tools `mcp__Claude_Browser__*`, own tab via `tabs_create`, pass `tabId` on EVERY call (a previous agent reset another tab by omitting it). The app renders inside an iframe (`?embed=1`) with its own hash: drive it with `document.querySelector('iframe').contentWindow.location.hash` or open `/?embed=1#/route` directly. Dark mode = lab theme control (sets `html[data-theme]` and `body[data-ds-dark-theme]`). Use the flow player for every flow.

## Matrix per screen
1440 light zh · 1440 dark en · 390 dark zh · 1024 light en (spot) · compact density (spot) · simulated states loading/empty/error/offline/forbidden/conflict/missing via the inspector (at least once per screen family). Zoom in on details. Read the console.

## Known defects to fix (assigned)
QA-A (shared/system):
1. Dark mode: the active sidebar nav item is a light-gray fill with gray text (unreadable); secondary buttons ("回收站") render as light-gray blobs; segmented/view-switch selected state barely visible. Fix in tokens/primitives-next/ds, then sweep all screens in dark.
2. Type check: `src/ds` has 5 errors (Controls, Overlay ×2, Stats, Tabs). Make `tsc -p tsconfig.json --noEmit` report 0 across the whole lab (include list now covers `src/screens`; add `src/domain` if missing).
3. Sidebar: add the Space tree (pages, databases) under the Space switcher area per ui-sidebar `sidebar.workspaces`, without squeezing the nav; recent sessions section stays collapsible.
4. Literal hex colors in `SpaceTile`, accent swatches, system-settings: replace with tokens (accent preset swatches may read the preset token values).
5. Register flow A5 (session expiry re-auth sheet keeps work; sign out → welcome) in the entry area.
6. Command palette "New task" should default to the Inbox project (p-inbox).
QA-B (domain):
7. Flow task ids: C4/C6/C5 steps reference ids that may not exist (t-5, t-7, t-17); make every flow step land on real seeded data.
8. Dashboard donut labels: use metric-appropriate labels.
9. Org: archived receipt copy "已于现在归档" → "刚刚归档"; 390 tab strip clipping; resident profile should highlight "Members & agents" nav, not Workforce.
10. Space: history diff for retyped blocks shows only "~" — show "converted to table"; seeded revisions should be chronological.

## Split
QA-A: shared items 1–6, then flows A1–A7, H1–H5, D6, C3, D5, D7, Home, Planner, system catalog/foundations.
QA-B: items 7–10, then flows B1–B6, C1–C7, E1–E8, F1–F4, G1–G2, and the conversation flows D1–D4/H4 once the conversation builder has finished (check that `src/screens/conversation` has registered screens before starting those).

## Report
Per flow: played yes/no; per screen: matrix cells actually viewed; defects fixed; defects remaining with reason. Never claim a check you did not do.
