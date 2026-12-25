# Final cleanup round: leftovers from the v5 verification pass

Follow `VERIFY-BRIEF.md` (method, evidence table, fixing rules) and `V5-SPEC.md`. Below is everything the four verifiers reported as not viewed, not exercised, or flagged but unfixed. Each item must end as fixed or verified, with evidence; otherwise state why it is impossible.

## Cross-cutting bugs (assigned to C1)
1. The shared Sheet does not restore focus to its trigger on close (focus lands on body). Fix in `src/ds` with a route-driven-safe approach: remember the trigger element or a `data-return-focus` id, and focus it after close or remount.
2. `hasMethod` is not reactive to the simulator: marking `pluginMarket.search` as missing does not show the "search unavailable" notice. Make the method-missing state reactive (subscribe to the sim store), then verify on plugins, inbox and org createCircle.
3. Toasts overlap the Inbox action bar for about 8s. Offset toasts above bottom action bars, or move the stack to the top-right on desktop.
4. Goal check-in accepts out-of-range values (19 against a target of 4). Validate with a localized error.
5. Dashboard: hide "Arrange" on an empty dashboard. A lone donut card in a full-width row looks sparse; let a single chart card span sensibly. The funnel's categorical color resolves to rose; use the accent/indigo ramp.
6. Resident Autonomy tab: the 3-way segmented control repeats on every row. Change it to a calm per-row select or a menu shown on hover, keeping it visible on touch. Duty rows: show Delete on hover or focus only.
7. `GoalBar` was changed to pause/resume plus a "…" menu. Check it in the conversation screen (s-demo) at 1440 and 390.
8. ApprovalLine wrap fix at 390 (approval.module.css) was never re-viewed. Verify it.
9. zh hire role-name fallback (creator.ts guessRole): verify a zh need text yields a sensible zh role name.
10. Prove the console is clean: clear the buffer, reload each area's main route, and read errors.

## Matrix cells never viewed (split by area: C2 = personal/entry/settings/plugins/shell, C3 = work/automation/insight/org/resident/space/conversation)
For every screen in your half, view and fix: 1440 dark en, 1024 light en, 390 dark zh, 390 light en (skip cells the table below marks done). Also once per area: compact, comfortable, every simulated state including loading, conflict and missing method (visually, not text only), reduced-motion injection, and one keyboard-only flow.
Already done (skip): conversation s-demo in all five; work/automation list 1440 dark en, 1024, 390 dark; org/space cells listed in the org verifier report (workforce tabs dark, members dark compact, hiring comfortable, 390 dark on workforce/org list/resident autonomy/Space members, 390 light en Space DB); personal Inbox/Planner/Home/Ask/channel list/palette/catalog 1440 dark en; plugins 1440 light zh, dark en, 1024, 390 dark.
Never viewed at all: entry at 1440 and 390 light; Settings Privacy, Built-in plugins and Agent presets; Onboarding process and done steps.

## Interactions never exercised (C2 or C3 by area)
- C2: PresetSheet; sign-out; first-run checklist actions; Inbox reply and the all-clear state; channel message → task; reassign/escalate/freeze dialogs; create-channel validation; Planner tray Schedule and block drag.
- C3: task request changes, reopen and cancel; project archive; automation revision conflict; signal story save; goal create and delete; dashboard delete with undo; hold-to-approve (real 1000ms hold using a mouse-down/wait/mouse-up sequence through the computer tool, e.g. left_click_drag on the same point is not enough — try computer `left_click` with duration if available, else document); circle create, edit and archive with undo; role hand-off submit; charter proposal approve/reject from the profile; Space home, join, role change, reset password, invite, folder attach/sync/detach; conversation sidebar fullscreen and fork.

Test data: other verifiers left records in `localStorage['cl-v3-store']`. Use "Reset demo data" at the start, and again at the end so the published demo starts clean.
