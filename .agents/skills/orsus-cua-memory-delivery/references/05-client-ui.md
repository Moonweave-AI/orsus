# 05 Client UI: porting the lab into the product

This chapter covers how to turn the lab designs into product client packages. It also covers the design-first step for memory.

Load the repository's UI skills before the first client change:

- `.agents/skills/orsus-client-ui-ux/SKILL.md`
- `.agents/skills/orsus-responsive-ui/SKILL.md`
- `.agents/skills/record-browser-gif/SKILL.md` (every pull request that changes visible GUI behavior carries a GIF from the real build)

## Contents

- [Rules](#rules)
- [Where things go](#where-things-go)
- [The dock (DK-1)](#the-dock-dk-1)
- [Conversation integration (DK-5, DK-6)](#conversation-integration-dk-5-dk-6)
- [The bar window UI (CU-8, CU-9)](#the-bar-window-ui-cu-8-cu-9)
- [Settings (CU-11, BT-3, DK-7, MM-7, MM-8)](#settings-cu-11-bt-3-dk-7-mm-7-mm-8)
- [Memory design in the lab (MU-1)](#memory-design-in-the-lab-mu-1)
- [Memory page in the product (MU-2, MU-3)](#memory-page-in-the-product-mu-2-mu-3)
- [Keys and conflicts](#keys-and-conflicts)
- [Accessibility and motion](#accessibility-and-motion)
- [Locales](#locales)

## Rules

- **Native look.** Use the product's own primitives (`packages/client/ui-primitives`), dock kit (`packages/client/ui-dockkit`), tool rows (`packages/client/ui-tool`), approval cards (`packages/client/ui-approval`) and theme tokens (`packages/client/ui-theme`).
  - The lab already copies the product's tokens (`lab/src/tokens.css`), so lab CSS maps to product tokens one for one.
  - Do not paste lab CSS that defines its own colors.
- **Light.** No boxes inside boxes. Settings use the settings kit's groups and rows. The conversation shows steps as tool rows, not cards.
- **Client state, not new storage.** Dock size, strip visibility and the bar position are client preferences. Desks, approvals, memory and settings come from host remotes.
- **Pure presenters.** Tool rows and chips derive from raw events and persisted result metadata (`docs/cookbook/adding-a-tool.md`).
- **One home per action.** Each action has exactly one place where it is defined. Other places link to it.

## Where things go

| UI | Package | Source in the lab |
|---|---|---|
| Dock: chip, docked panel, expanded view, desktop strip, desk menu, remove dialog | `packages/experimental/client-ui-environment-view` (existing; extend `src/client/`) | `pages/computer/Live.tsx`, `desks.ts`, `computer.css` (`.cu-dock`, `.cu-strip`, `.cu-chip`, `.cu-desk*`) |
| Takeover bar in the composer, sign-in ask, approval card with target crop | `packages/client/ui-approval`, composer slot in `packages/client/ui-chat` | `pages/computer/Asks.tsx` |
| Tool group summaries and step frames | `packages/client/ui-tool` presenters plus the `cua` and browser tool renderers | `pages/computer/Computer.tsx` (step rows), `AppShot.tsx` for test imagery |
| Execution target pill and menu | `client-ui-environment-view` (`EnvironmentTargetPill`) | Session header in `pages/computer/Computer.tsx` |
| Screen button beside the profile | `packages/client/ui-sidebar` footer | `AppShell.tsx` (`.sb-footrow`) |
| "Do it on my screen" composer button | `packages/client/ui-chat` composer actions | `pages/session/index.tsx` |
| ⌘K "Use my screen" | `experimental/client-ui-command-palette` | `shell/data.ts` (`use-screen`) |
| Bar, review card, first-use sheet, orb | New `experimental/client-ui-screen-bar` | `pages/computer/Screen.tsx`, `computer.css` (`.cu-fs-*`) |
| Overlay drawing (cursor, labels, circles, glow) | `apps/desktop/src/screen-overlay-window.ts` (canvas, no React) | `Screen.tsx` (`.cu-teach`, `.cu-mark`, glow classes) |
| Settings › Computer use | Settings section from `client-ui-environment-view` or a new settings slice, using `packages/client/ui-settings` | `pages/settings/ComputerUse.tsx` |
| Settings › Memory | `experimental/client-ui-knowledge` settings slice | To be designed (MU-1) |
| Memory page | `experimental/client-ui-knowledge` | To be designed (MU-1) |
| Memory chips | `packages/client/ui-tool` presenters for `memory_recall` and `memory_remember` | To be designed (MU-1) |

Settings open from the avatar menu (`packages/client/ui-settings-account/src/client/AccountMenu.tsx`). Add Computer use and Memory sections there; do not add separate sidebar pages.

## The dock (DK-1)

- Port the lab's three sizes exactly: collapsed chip in the conversation header, docked right panel, expanded main area with the conversation narrowed to 400 px.
  - Keep the size per Session in client state.
  - ⇧⌘\ toggles collapsed and docked.
- The strip renders the desk list from the host (DK-2):
  - thumbnails as `<img>` from object URLs, updated only while visible;
  - state dots;
  - the dimmed asleep look;
  - "+" with an explanation when no container runtime is available.
- Switching desks changes only the view. It never moves a run to another computer.
- Live surfaces:
  - `VncSurface` for agent computers;
  - `ScreencastSurface` for the agent tab;
  - a "This computer" view with the latest capture while a screen session runs, otherwise a "Use your screen" empty state.
- Takeover uses the existing input lease UI; the composer becomes the takeover bar (Hand back ↵, Stop task).
- The desk menu and the confirm dialogs use the product's `Dialog` and menu primitives. Destructive confirmation copy comes from the lab.

## Conversation integration (DK-5, DK-6)

- **Tool groups.** Adopt the desktop's native tool-group summaries ("Used the browser · 9 steps"). The recent commit "feat(chat): summarize recorded activity in native tool groups" in the main line shows the pattern; find it in `packages/client/ui-tool` or `ui-chat`.
- **Step rows.** Expanding a row shows the frame with marks from result metadata, then "View in the side panel". That action selects the desk and shows the recorded frame until "Back to live".
- **Stop.** ⌘. and the composer stop button are already product behavior. Add the "input may have arrived" line from the result when the last input was unverified.
- **Review card.** At the end of the turn:
  - a zoomed crop of the target;
  - "What goes out";
  - Allow ⌘↵, Deny D, and "I'll do it".
  The card decides the Inbox item.

## The bar window UI (CU-8, CU-9)

- `client-ui-screen-bar` renders into the bar window. It subscribes to `screen/state` through the bar preload, never to the whole client store. Keep its bundle small: no settings, no chat transcript.
- States as in chapter 01:
  - ready, with suggestions and hint;
  - teaching, with the answer and actions;
  - working, with the step caption, "You: …" echo, Stop, Hide and Show in Orsus;
  - paused, with the ring, Stay paused / Continue and Stop;
  - review, with the card;
  - finished, with the result, Open conversation and New task;
  - the first-use sheet, with permission rows that read live status from `screen-permissions.ts`;
  - the orb.
- **Grip drag.** Drag the bar with pointer capture and snap to left, center or right on release. Report the position to the main process, which moves the window. Use a CSS transform during the drag; move the window only at the end.
- **Waveform.** Draw from audio levels sent at 30 Hz, not from raw audio.
- **Focus.** The text field takes focus only in ready and teaching. The review card takes focus for ⌘↵ and D. In all other states the bar must not take focus away from the app being operated.

## Settings (CU-11, BT-3, DK-7, MM-7, MM-8)

- **Browser.** The separate profile switch and site policy.
- **This computer · full screen.**
  - Try it.
  - Let agents use your screen.
  - Shortcut with Change: record a chord; registration failures are shown inline.
  - Permissions, with live status.
  - Speed.
  - How you like things done: saved as memory preferences (MM-4), with a "Saved to memory" confirmation and a link to the facts.
  - How it works: Show again.
  - The privacy line.
- **Agents' computers.**
  - One switch per agent; switching off confirms and removes the computer.
  - See it work.
  - Size for new computers.
  - Sleep when idle.
  - Keep files and sign-ins.
  - Runtime status, with install guidance when missing.
- **Memory.**
  - Storage: on this computer, or PostgreSQL with Test connection.
  - Models: follow Orsus or per role.
  - Better search on this computer: Off, Eco or Balanced, with download progress and Cancel.
  - Backups: Back up now and Restore….
  - Token use.
  - Health: status and Repair.
  - These replace the Studio's settings dialog.

## Memory design in the lab (MU-1)

Do this before any product memory UI.

1. Back up first: copy the files you will change into `design-lab-v7/lab/.backups/<date>-memory/` (the lab is not a git repository).
2. Build the Memory page in `lab/src/pages/memory/` and register the route in place of the stub:
   - `lab/src/router.ts`;
   - the `memory` entry in `lab/src/pages/Stub.tsx` usage;
   - the sidebar order in `lab/src/shell/data.ts`.
3. Use the IA in chapter 01:
   - the scope picker;
   - the Remembered, Needs review and History tabs;
   - the Health line;
   - the fact overlay;
   - the Ask box with evidence and gaps;
   - conflict and procedure decisions;
   - as-of history;
   - the forget receipt.
4. Mock data must come from the real engine types: build the mocks from `engine-types.ts` field names. Show at least:
   - one conflict;
   - one procedure learned from a computer-use run (environment fingerprint visible);
   - one superseded fact with history;
   - one forgotten item with its receipt;
   - one degraded health state.
5. Add memory chips to a lab conversation (`pages/session/index.tsx` or the computer demo) and Settings › Memory under the lab's settings.
6. Write the flows into `design-lab-v7/FLOWS.md` under a new "Memory" section. Map every action to its engine method.
7. Run the lab checks (chapter 00), look at every state at 1280×800 and 390×844 in light and dark, and present it to the owner (Q6). Product work waits for approval.

## Memory page in the product (MU-2, MU-3)

- Rework `experimental/client-ui-knowledge` to the approved design. Keep the controller and engine calls; change the client:

  | Today | After |
  |---|---|
  | Three-pane workspace (`MemoryWorkspace`) | One column with tabs |
  | Permanent `MemoryInspector` | An overlay |
  | `MemorySettingsDialog` | Settings › Memory |
  | `MemoryGraphView` in the default flow | A secondary view, without physics sliders |
  | `MemoryMentalModelsView` | Summaries in Remembered, with all five kinds |
  | Review queue | Needs review |

- Remove UI that has no home in the approved design, together with its tests and locale keys. Keep what the design keeps, even if it is rarely used.
- The client port (`src/client/port.ts`) must expose every engine method the page calls. Remove the optional markers for methods the design depends on, and fail loudly when the host lacks them.
- Performance: keep within chapter 06. Use the diagnostics in `apps/web/tests/memory-studio.perf.ts`, and update them for the new page.

## Keys and conflicts

- Desktop key handling is in `apps/desktop/src/keyboard.ts` and `keybindings.ts`. Client shortcuts are in `packages/client/shortcuts` (registry, desktop chords, native bindings, tests).
- Register new shortcuts through that registry with tests:
  - ⇧⌘\ dock;
  - ⌃⌥← and ⌃⌥→ desks;
  - ⌘. stop (check it exists);
  - ⌘↵ and D on review cards.
- ⌃⌥Space is global and lives in the main process (`global-shortcuts.ts`). The client only shows and changes the preference.
- Test conflicts with existing chords: ⌘\ sidebar, ⌘K palette, ⌘J ask, the composer's own keys and IME composition. Arrow chords must not fire while a text field or IME is composing.

## Accessibility and motion

- Target WCAG 2.2 AA.
- The bar:
  - is a `role="dialog"` only while it holds focus; otherwise a `role="status"` region announces step captions politely and the paused state assertively;
  - every control has an accessible name;
  - the ring has a text equivalent ("Continues in 2 seconds").
- The strip is a `tablist` with arrow keys. Desks have names and states in their accessible labels.
- Respect `prefers-reduced-motion`:
  - no glow pulsing;
  - no cursor glide (jump instead);
  - no ring animation (show a countdown in text).
- Contrast: the edge glow and labels on arbitrary screen content need a dark outline or backdrop to stay legible.
- Text scales with system font size; the bar grows in height, not in width.

## Locales

- All copy goes into typed dictionaries per package with English and Chinese, under `t` or localized primitive props. `pnpm run verify-client-ui-i18n` rejects hardcoded copy.
- Chapter 01 lists the key strings; the lab source has the rest.
- Remove the hardcoded Chinese fallback from `client-ui-environment-view/src/host-desktop.ts`.
