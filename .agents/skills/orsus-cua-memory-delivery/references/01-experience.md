# 01 The user experience to deliver

The Design Lab is the specification. This chapter summarizes it so that you know what to build; when this chapter and the lab disagree, the lab wins.

- Lab flow text: `design-lab-v7/FLOWS.md`, section "Computer use (v7.13)".
- Lab code: `design-lab-v7/lab/src/pages/computer/` and `lab/src/pages/settings/ComputerUse.tsx`.
- Lab entry points: `lab/src/AppShell.tsx`, `lab/src/shell/data.ts` and `lab/src/pages/session/index.tsx`.

Run the lab on your own port to look at every state (chapter 00). Each demo has a route:

- `#/computer/browser`
- `#/computer/screen`
- `#/computer/vm`

Add `/<moment>` to jump to one point of the run (`start`, `signin`, `voice`, `mouse`, `approve`, `done`).

## Contents

- [Principles](#principles)
- [Three places an agent can work](#three-places-an-agent-can-work)
- [The conversation](#the-conversation)
- [The dock and the desktop strip](#the-dock-and-the-desktop-strip)
- [Full screen on this computer](#full-screen-on-this-computer)
- [The agent's browser tab](#the-agents-browser-tab)
- [The agent's own computer](#the-agents-own-computer)
- [Sensitive steps](#sensitive-steps)
- [Keys](#keys)
- [Settings › Computer use](#settings--computer-use)
- [Copy](#copy)
- [Memory experience (to design first)](#memory-experience-to-design-first)
- [Lab file map](#lab-file-map)

## Principles

- Computer use is a capability inside an ordinary conversation, not a separate product area. There is no "Computer use" page in the product sidebar; the lab's `#/computer` route exists only to demonstrate.
- Light by default. One small bar in full screen; one strip of desktops in the dock; no boxes inside boxes.
- The person is always in control: one gesture takes over (move the mouse, or Take over), one gesture stops (Esc twice, ⌘., Stop), and a sensitive step never happens without either an Allow or Full autonomy.
- Everything the agent saw and did is in the transcript afterwards, step by step, with the frame it saw.
- No background "app use without a screen". Full computer use covers it.

## Three places an agent can work

| Place | Who sees what | Where it runs | Typical use |
|---|---|---|---|
| **The agent's browser tab** | The person sees the tab live in the dock; the agent uses a separate browser profile with no shared cookies or sign-ins | On this computer, inside Orsus | Web tasks, forms, research |
| **This computer** (full screen) | The agent works on the person's real screen, in front of them | The person's own desktop and apps | Tasks in the person's own apps (Keynote, Mail, Finder) |
| **The agent's own computer** | One agent, one virtual machine with a screen that only it uses | A Docker container desktop (default), or Apple `container` / SSH where configured | Long or background work that must not disturb the person |

## The conversation

- The agent's words come first, then one tool group per run of steps, rendered like the desktop's existing tool groups:
  - group summaries such as "Used the browser · 9 steps" or "Used this computer · 3 steps";
  - rows such as `browser · click` and `cua · getScreenshot`.
- Each row expands to the frame the step saw, with its marks, the time, "delivered; confirmed at the next look" for inputs, and "View in the side panel".
- Picking a step switches the dock to the conversation's desktop and shows the step's recorded frame until "Back to live".
- Stop (⌘., the composer's stop button, or the live view). A stop after an input says the input may have arrived and nothing is retried.
- The Session header and composer show the execution target, for example "This computer ▾". The target menu offers:
  - This computer;
  - cloud computers: Auto, or a dedicated virtual desktop;
  - Add SSH connection;
  - New container environment;
  - Open live workstation view (opens the dock).
- A screen button sits next to the profile at the bottom of the sidebar, and a "Do it on my screen" button sits in every composer.

## The dock and the desktop strip

The dock is the product's Environment panel, redesigned. Every desktop is in one place and switched in place. There is never a separate page to visit.

- **Strip** at the top: live thumbnails of the conversation's browser tab, This computer, and each agent's own computer.
  - A dot shows the conversation's run state: blue while working, amber when it needs the person, green when done.
  - A thumbnail is dimmed while that computer is asleep.
  - One click switches desktop. ⌃⌥← and ⌃⌥→ step through, and open the dock if it is collapsed.
  - "+" gives an agent without one its own computer.
- **The conversation's desktop** shows the run: the acting step's marks, the step in words, Take over and Stop.
- **Any other desktop** shows its screen and what it is doing, Open last conversation, Wake when asleep, and a ⋯ menu with Sleep, Restart, Reset to a clean computer… and Remove this computer…. Reset and Remove confirm: files, sign-ins and apps are deleted.
- **Three sizes**, the same for every desktop:
  - Collapsed: a chip in the conversation header with a live thumbnail, the desktop's name and the current step. Clicking it opens the dock.
  - Docked: the right panel.
  - Expanded: the dock takes the main area and the conversation narrows to a 400 px column; "Back to the side panel" or "Collapse" return. On This computer, Expand means full screen.

## Full screen on this computer

This is modeled closely on ChatGPT Skydive (chapter 11 lists the sources). Orsus sits on the person's own screen, voice first.

**Entry points.** Each opens the ready bar:

- ⌃⌥Space from any app (global; configurable);
- the screen button beside the profile;
- "Do it on my screen" in a composer;
- ⌘K "Use my screen";
- Expand on This computer in the dock.

The Orsus window steps aside. A menu bar item ("Orsus") shows the bar again when it is hidden.

**First use.** One sheet before the first ready bar:

- **Permissions:** Screen Recording (to see the screen), Accessibility (to click and type), and Microphone (optional; skip to type only). Each row shows Allowed, or a button that opens the right system settings.
- **Four things to know:**
  1. Just talk; it starts while you are still speaking; ⌘D types.
  2. Move the mouse to take over; it continues when the mouse stops.
  3. It stops for your review before sending or deleting.
  4. Esc twice stops; ⌃⌥Space hides or shows the bar.
- **Privacy line:** Orsus keeps the steps in the conversation, not recordings of your screen or voice.
- Not now / Start. "Show again" in Settings brings the sheet back.

**The bar.** A pill at the top center of the screen. Its grip drags it to the top left or top right; it snaps to three positions and remembers the choice.

| State | Bar shows | Below the bar |
|---|---|---|
| Ready | Avatar, input "Listening… say or type what Ledger should do", microphone with waveform (or send arrow when there is text), close | Two suggestions and "Or just talk · ⌘D to type · Esc twice to close" |
| Teaching | Same as ready | "You: …", a one-line answer, "Do it, and …" and "Got it"; numbered circles on the real targets on screen |
| Working | Avatar, what it is doing or what was heard ("You: …" for about two seconds after a request), microphone, Stop, Hide, Show in Orsus | Nothing |
| Paused for the person | A ring that fills while the mouse is still, "You have control · Ledger continues when the mouse stops", Stay paused / Continue, Stop | Nothing |
| Review | "Review before sending" | One card with the question ("Send to Yuki, cc Sam?"), one line of what goes out, Allow ⌘↵, Deny D, Details. The target on screen is marked. |
| Finished or stopped | Result or "Stopped · nothing is retried", close | Checks, Open conversation, New task |

**On the screen while working.**

- The agent's own cursor glyph, and a short label at each target ("Export To", "Keep the defaults").
- A thin edge glow around the screen: accent while working, amber while waiting for review, blue while the person has control.
- Nothing of Orsus appears in the screenshots the agent takes (chapter 03).

**Behaviour.**

- Asking: a request that asks how, where or "show me" teaches. Anything else starts the work at once. Classify with the model, not a regex; the lab's regex is a stand-in.
- Teaching circles the targets with numbers; the answer text refers to the numbers. The agent does not act until asked.
- Speaking during work steers the run (a logged steering message). Clicking the waveform stops listening. ⌘D switches between voice and typing.
- **Takeover:**
  - Any movement of the person's mouse beyond a small threshold (40 px), or any key the person types, pauses the agent within 50 ms.
  - When the mouse has been still for 2.5 s, the agent continues.
  - "Stay paused" pins control to the person until Continue.
- **Hide:** ⌃⌥Space while the bar is shown hides it to a small orb at the same place (the run continues); pressing again shows it.
- **Stop:** Esc twice within one second stops at any point. A single Esc shows "Press Esc again to stop". Esc in a non-empty text field clears the field first.
- **Review** happens before any step that sends, submits, deletes, publishes or pays (chapter 07 defines the class). The card is the same Inbox request as everywhere else; Esc never decides.
- **Finish:** "Open conversation" returns to Orsus on the conversation; "New task" returns to the ready bar. Closing the ready bar before asking returns to where the person was.

## The agent's browser tab

- The agent drives its own tab in a separate browser profile. No cookies or sign-ins are shared with the person's browser or with other agents.
- At a password field it stops and asks: "Sign in in the tab". The person gets the tab and the composer becomes the takeover bar (Hand back ↵, Stop task).
- The live view stays clear, with a "You have control" label and a blue edge, so the person signs in right there. The transcript records how long the sign-in took.
- Agents never type the person's passwords and never complete payments (owner decision D8).

## The agent's own computer

- The same live view and takeover, on the agent's machine. Taking over keeps the screen live for the person to work in.
- Only that agent uses the machine. It cannot see the person's files or accounts.
- Lifecycle in the dock: Wake, Sleep, Restart, Reset (confirm), Remove (confirm). In Settings, one switch per agent: on gives the agent a computer; off confirms and removes it.

## Sensitive steps

- A computer action that sends, submits, deletes, publishes or pays is a sensitive request.
- Under Full autonomy it runs at once and is logged. Otherwise an Inbox item is created, and the card at the end of the turn (or under the bar in full screen) decides that same item.
- The conversation card shows a zoomed crop of the target and "What goes out".
- "I'll do it" withdraws the request and hands control to the person.
- Locked for non-owners: only human members who may approve see the buttons.

## Keys

| Key | Action | Notes |
|---|---|---|
| ⌃⌥Space | Open full screen from anywhere; in full screen, hide or show the bar | Global shortcut, configurable in Settings |
| ⇧⌘\ | Open or collapse the dock | ⌘\ stays with the sidebar |
| ⌃⌥← / ⌃⌥→ | Previous or next desktop in the strip | Opens the dock if collapsed |
| ⌘. | Stop the run | In the conversation |
| Esc Esc | Stop the run | In full screen, within one second |
| ⌘D | Switch voice and typing | In full screen |
| ⌘↵ / D | Allow / Deny on a review card | Esc never decides |
| ⌘J | Ask (assistant) | Unchanged |

Check every key against `apps/desktop/src/keybindings.ts` and `keyboard.ts`, and against the client's own shortcut registry, before you bind it. On Windows and Linux, ⌘ maps to Ctrl, and ⌃⌥ maps to Ctrl+Alt. Ctrl+Alt+arrows are taken by some Linux desktops for workspaces, so fall back to Ctrl+Alt+PageUp/PageDown when registration fails.

## Settings › Computer use

Settings opens from the avatar menu.

- **Browser.** Use a separate browser profile (on); Sites it can visit (Ask for new sites / Allow all / Only listed).
- **This computer · full screen.**
  - Try it.
  - Let agents use your screen (switch).
  - Open or hide the bar: the shortcut, with Change.
  - Permissions: Screen Recording, Accessibility and Microphone, each with its status and a fix button.
  - Speed: Deliberate, Balanced or Fast.
  - How you like things done (free text).
  - How it works: Show again.
  - A privacy line: steps are kept, recordings are not; agents never operate Orsus, password managers or privacy settings, and never type passwords or pay.
- **Agents' computers.** One switch per agent (on gives one; off confirms and removes it); "See it work"; the size for new computers; sleep when idle; keep files and sign-ins.
- What asks first is fixed by the product and each agent's autonomy, not configured here.

## Copy

All product copy goes through the locale dictionaries in both English and Chinese (`verify-client-ui-i18n`). Take the exact strings from the lab source. Key ones:

| Context | English | 中文 |
|---|---|---|
| Ready placeholder | Listening… say or type what Ledger should do | 在听…说出或输入要 Ledger 做的事 |
| Ready hint | Or just talk · ⌘D to type · Esc twice to close | 直接说就行 · ⌘D 打字 · 连按两次 Esc 关闭 |
| Paused | You have control · Ledger continues when the mouse stops | 由你操作 · 鼠标停下后 Ledger 继续 |
| Esc once | Press Esc again to stop | 再按一次 Esc 停止 |
| Review | Review before sending | 发送前请你确认 |
| Stopped | Stopped · nothing is retried | 已停止 · 不会重试 |
| After hand-back | Continuing… | 继续… |
| Privacy | Orsus keeps the steps in the conversation, not recordings of your screen or voice. | Orsus 只在对话中保留操作步骤，不保存屏幕录像或语音。 |

## Memory experience (to design first)

There is no memory design in the lab yet; `#/memory` is a stub. Design it in the lab before any product UI work (waves W5–W6 in chapter 10), then get the owner's approval (Q6). The engine and its API are in chapter 04. Bind every element to an engine method.

The proposed information architecture follows. Keep it this simple unless the owner asks for more.

**One Memory page.** It has a picker for whose memory (each agent, a project, a space, or everyone), and four quiet tabs:

1. **Remembered** (default).
   - A searchable list of facts, grouped under Summaries: profile, entities, topics, timeline and environment. Summaries come from `listMentalModels`; a Refresh action calls `triggerReflect`.
   - Each row opens an overlay with:
     - the statement and why it is remembered (citations and source observations from `getBitemporalHistory`);
     - Pin or Pause;
     - Correct (`resolveConflict` with `supersede_with_statement`);
     - Forget (`forgetWithClosure`, followed by its receipt).
   - An Ask box answers from memory with evidence and shows what is missing (`searchWithEvidenceGaps`).
2. **Needs review**, with a count. One decision per item, in the lab's decision-panel style:
   - Conflicts: what was known versus what is new; Keep, Replace, Edit and replace, or Dismiss (`listConflicts`, `resolveConflict`).
   - Learned procedures: goal, steps, preconditions, what success looks like; Approve, Reject or Retire (`listProceduralSkills`, `reviewProceduralSkill`). Procedures learned from computer-use runs appear here (chapter 04).
3. **History.** "As of" a date, and optionally "what we knew then": `queryFactsAsOf` with `validAt` and `recordedAt`. Each fact shows its version timeline (`getBitemporalHistory`).
4. **Health**, as a quiet line rather than a tab when everything is fine.
   - Status Ready or Degraded comes from `getEngineStatus().doctor`. Details use `runDoctor`; the repair button uses `repairEngine`.
   - The last backup, and Restore (`createBackup`, `restoreBackup`; restore never brings back forgotten memories).

**Settings › Memory** (avatar menu), using the settings kit:

- Storage: on this computer, or PostgreSQL with a Test connection button (`updateEngineSettings`, `testPostgresConnection`).
- Models: follow Orsus, or per-role overrides.
- Better search on this computer: Off, Eco or Balanced (`downloadLocalModelPack`, `cancelLocalModelDownload`, `unloadLocalModelPack`).
- Backups.
- Token use.
- Upgrade notice: shown only while the old local memory is being moved.

**In conversations.**

- Quiet chips on turns: "Recalled 3 facts" and "Remembered: prefers Apple Mail".
- Each chip links to the fact. Chips derive from logged tool results (`memory_recall`, `memory_remember`), never from side channels.

**Words.** Use plain words in the UI:

- "Remembered", "Needs review", "Learned procedures", "Summaries", "History as of…".
- Never "bitemporal", "epistemic", "closure", "MemCell" or "Tier 0".

The product's Memory Studio is the content reference: its inspector, review queue, settings and locales already carry every engine field. The lab's layout and the owner's simplicity rule decide the shape:

- the graph and its physics sliders leave the default flow (the graph can stay as a secondary view without sliders);
- engine settings move out of the page into Settings › Memory;
- the permanent third pane becomes an overlay.

## Lab file map

| Lab file | What it holds | Product destination (chapter 05) |
|---|---|---|
| `pages/computer/model.ts` | Demo scripts, places, moments, the teach example | Test fixtures and copy reference only |
| `pages/computer/player.ts` | Run state machine: idle, run, ask, you, stopped, done | The full-screen session controller and the dock's run state |
| `pages/computer/desks.ts` | Desktops store: tab, this computer, one per agent; wake, sleep, restart, reset, remove, add | The dock's desk list over `ctx.environments` and bindings |
| `pages/computer/Live.tsx` | Chip, strip, sizes, live view, desk view, remove dialog, dock | `client-ui-environment-view` (dock) |
| `pages/computer/Screen.tsx` | Full-screen bar, sheet, orb, intro, teach marks, takeover ring | The overlay renderer in the desktop shell |
| `pages/computer/Asks.tsx` | Sign-in ask, approval card, quick approve, takeover bar | `client/ui-approval` and the dock |
| `pages/computer/AppShot.tsx`, `appshot.css` | Drawn app screenshots for the demos | Not shipped; test imagery only |
| `pages/computer/Computer.tsx`, `computer.css` | Demo conversation and its layout | Session view integration |
| `pages/settings/ComputerUse.tsx` | Settings groups | Settings › Computer use |
| `AppShell.tsx`, `shell/data.ts`, `pages/session/index.tsx` | Sidebar screen button, global ⌃⌥Space, ⌘K entry, composer button | Shell, palette and composer packages |
