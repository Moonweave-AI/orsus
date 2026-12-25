# Open gaps to close in the v4 pass (every item must end fixed or verified, with evidence)

## Known defects
1. Conversation: the seeded session goal text is English-only in zh (plain string in `store/domains/conversation.ts`); make it bilingual (`Text` type).
2. Mobile (≤760): navigating from `/session/x/side/<tab>` back to `/session/x` leaves the side sheet open; close it when the route has no side segment.
3. Dashboards: a single chart card leaves an empty half-row; seeded sparklines look like step functions. Solved by the v4 bento grid and chart kit; re-seed data with smooth series.
4. Space database at 390: sort/filter selects take too much vertical space; collapse into one "View options" button + sheet.
5. Settings account and models: no distinct empty states; design them (signed out; no providers).
6. DataTable `hideBelow` ignores its numeric breakpoint; implement it (container width).
7. Lint: unused `eslint-disable` directives in Inbox.tsx, Pages.tsx, SpaceSettings.tsx, ui-tool/labels.ts, SpaceChat.tsx, Databases.tsx, SpaceDocumentBlocks.tsx; remove them. No new `as unknown`.
8. Lab: two duplicate imports from `../shared.ts` in lab/Stage.tsx and lab/LabRoot.tsx; merge.

## Interactions never clicked through (must be exercised end to end)
- Entry/system: ProviderSheet and PresetSheet, shortcut recording + conflict, sign-out, mandatory update, quit, offline, forgot-password flow, first-run checklist actions, plugin install error paths (notfound, fail), plugin remove + undo.
- Personal: Home capture with Enter, inbox Later presets, reply, bulk select, done/reopen, all-clear state, optional-method-missing; chat message → task, reassign/escalate/freeze dialogs, create-channel validation; planner accept/dismiss proposal, tray Schedule, block sheet, conflict resolve; ⌘K "Capture as task".
- Work: board drag between statuses with WIP limit, timeline, workload, calendar interactions, C6 review accept / request changes, reopen, cancel.
- Automation/goals/insight: automation builder edit + revision conflict + delete undo, goals check-in and edit, signal story sheet save / make task, dashboard arrange + share + rewrite summary.
- Org: role assign and hand-off dialogs, hold-to-approve, offboarding failed-step resume after a fresh approval, resident fact correction and undo paths.
- Space: comments add/resolve, share panel, form view submit, create database, archive/delete Space, folder attach/sync/detach.
- Conversation: approve/deny/scope on s-2, plan approve/reject on s-plan, fork, archive + undo, delete (be-gap) hold-to-confirm, right sidebar tabs in fullscreen.

## Verification matrix (every screen)
1440 light zh · 1440 dark en · 1024 light en · 390 dark zh · 390 light en · compact and comfortable density once per area · simulated states (loading, empty, error, offline, forbidden, conflict, missing) once per screen family · reduced motion (emulate via CSS media in devtools or by toggling `matchMedia` override in the lab) once per area · keyboard-only pass of one flow per area (Tab order, focus ring visible, Esc closes overlays) · console clean · tsc 0.
