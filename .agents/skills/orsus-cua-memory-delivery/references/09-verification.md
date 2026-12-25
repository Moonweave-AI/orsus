# 09 Verification, gates and acceptance

Tests describe behavior. Every work package ships its tests in the same change. Every wave ends with one gate on the merged branch. The delivery ends with an acceptance run that the owner can replay.

Load these before you write tests:

- `docs/testing.md`;
- `.agents/skills/orsus-ci-test-reliability/SKILL.md`;
- `.agents/skills/orsus-pre-push-checks/SKILL.md`.

## Contents

- [Test layers](#test-layers)
- [Fakes and fixtures](#fakes-and-fixtures)
- [Snapshots and SDK outputs](#snapshots-and-sdk-outputs)
- [Wave gates](#wave-gates)
- [Acceptance script](#acceptance-script)
- [Evidence format](#evidence-format)
- [Fix rounds and parking](#fix-rounds-and-parking)

## Test layers

| Layer | Command | What belongs there |
|---|---|---|
| Unit and plugin | `pnpm run test` (focused: `pnpm exec vitest run <path>`) | State machines on a fake clock (screen session, takeover, Esc chord, lease), guard classification, CDP relay scoping, desk lifecycle mapping, memory tool argument handling, presenters |
| Coverage | `pnpm run test:coverage` | CI gate: 100 % per file for `packages/*/*/src`. Plan for it; exclusions need a written reason. |
| Recorded sessions | `pnpm run test:snapshot -t <name>` | Model-visible and person-visible transcripts. Keyless replay. |
| Client GUI | `pnpm run test:gui` | Bar states, dock sizes, strip keyboard behavior, review card keys, memory page tabs and overlay |
| Web | `pnpm run test:web`, `pnpm run test:web:built` | Built client flows through the web scaffold |
| Native helpers | Swift tests in `packages/experimental/cua-macos/native/tests/` (`test_swift.py`, `e2e.py` and fixtures); Windows and Linux helper tests on their runners | Capture exclusion, tagging, monitor filtering, secure-field detection |
| Real containers | `packages/experimental/computer-use-env/tests/real-container-workstation-e2e.spec.ts` and the environment provider e2e | Agent computers, VNC, lifecycle; needs Docker |
| Benchmarks | `pnpm run test:bench` | Chapter 06 gates |
| Real-model e2e | `pnpm run test:e2e` | Only within the owner's cap (Q2); self-skips without `ORSUS_API_KEY` |
| Memory engine | `node memory-system/scripts/memory-ctl.mjs check-coverage`, `verify-integration`, `verify-lifecycle`; `python3 memory-system/scripts/check_no_hardcoding.py --check`; `node apps/desktop/scripts/memory-release-smoke.mjs` | Every memory change |
| Docs and i18n | `pnpm run doc-sync`, `pnpm run test:docs`, `pnpm run verify-client-ui-i18n`, `pnpm run verify-upgrade-guides` | Every change with docs, copy or breaking surfaces |
| Build | `pnpm run build:artifacts` then `pnpm run build:check` | Before claiming any work package complete |

Do not run the full suite for every package. Pick the smallest set that covers the diff (the `orsus-pre-push-checks` skill). The wave gate runs the broader set once.

## Fakes and fixtures

Keyless tests need deterministic stand-ins. Put them next to their owners, or in `packages/test-support` when two packages need them.

| Fake | Replaces | Used by |
|---|---|---|
| Fake display provider | Capture and input in `computer-use-host-screen`; returns fixture frames and records inputs | Screen session, guard, teach, snapshots |
| Fake person-input monitor | The native monitor; scripted pointer and key events on the fake clock | Takeover, resume, pin, Esc |
| Fake speech stream | `ctx.speechToText.openStream`; scripted partials and finals with timings | Voice, speculative start, steering |
| Fake approval answerer | A human decision in the Inbox, scripted Allow or Deny | Review flows in snapshots |
| Fake container runtime | The Docker Engine API socket, for lifecycle mapping tests | Desk lifecycle, runtime detection |
| Local test pages | A form with a password field, a "send" page, an injection page with planted instructions, served from a fixture directory on 127.0.0.1 | Agent tab, sign-in handoff, guard, injection suite |
| Local test app windows | Native fixtures (the macOS helper already has Swift fixtures such as `Fixture.swift`, `PasteFixture.swift`), plus TextEdit on macOS | Real-input acceptance on the owner's machine |

Never use the owner's real accounts, contacts or files in tests or acceptance. Acceptance uses a test mailbox or the owner's own address, named by the owner.

## Snapshots and SDK outputs

Every model-visible or person-visible change updates a keyless recorded-session snapshot (`snapshots/AGENTS.md`). Expected new or changed snapshot cases under `snapshots/session/`:

| Case | Shows |
|---|---|
| `screen-session-do` (new) | Full-screen request, display actions with intents, overlay marks in metadata, review with Allow, finish |
| `screen-session-teach` (new) | Teach answer with `annotate` marks and no inputs |
| `screen-session-takeover` (new) | Person takes over mid-run, `computer/takeover` logged, agent looks again |
| `computer-guard-never` (new) | Refusals for a password manager, a secure field and a payment |
| `browser-tab-signin` (new) | Agent tab stops at a password field; sign-in handoff; hand back |
| `environment-takeover-summary` (existing) | Updated for the generalized takeover event |
| `memory-tools` (existing) | Updated for engine-backed recall with receipts and gaps, and forget with closure |
| `memory-flush` (new) | A fact from turn N recalled in a new Session after flush |
| `cua-native`, `cua-ptc`, `computer-use-cua-driver-*` (existing) | Updated for protocol changes |

Two more rules:

- When `SessionEventMap` changes, update both SDK expected outputs (TypeScript and Python) in the same change. `pnpm run test` covers neither.
- Recording new expected outputs (`test:snapshot:record`) needs a key and costs money. Do it only within the cap, and only for cases that cannot be built from fakes.

## Wave gates

Each gate runs once on `s2/integration` after the wave's merges. A gate passes when every listed command passes and every acceptance step for that wave passes in the desktop development build. Record the outcome in `state/progress.json`.

| Gate | After wave | Commands | Desktop acceptance steps |
|---|---|---|---|
| G0 | W0 baseline | `pnpm install`, `pnpm run build`, `pnpm run test`, `pnpm run test:snapshot`, memory engine checks. Record pre-existing failures as the baseline; do not fix unrelated ones. | App starts; Memory Studio opens |
| G1 | W1 foundations | `typecheck`, `lint`, `test` (changed packages), `test:snapshot` (cua, memory), `build:artifacts` + `build:check`, `doc-sync`, `verify-upgrade-guides` | App starts with the bar and overlay windows created hidden; ⌃⌥Space reaches the host; a conversation's `memory_recall` result carries receipts; a closed Session is flushed |
| G2 | W2 native and voice | G1 plus native helper tests on macOS, the real-container e2e, `test:bench` (new cases) | A1, A2 (permissions), A13 (partial timings) |
| G3 | W3 experience | G2 plus `test:gui`, `test:web:built`, `verify-client-ui-i18n` | A1–A12 |
| G4 | W4 memory meets computer use | G3 plus memory engine checks and `memory-release-smoke` | A14, A15, A16 |
| G5 | W5 memory design | Lab checks (chapter 00) | Owner review (Q6) |
| G6 | W6 memory UI | G4 plus `test:web:perf` memory diagnostics | A14 with the new page |
| G7 | W7 hardening | Full set: `test:coverage`, `hygiene`, `duplication`, `test:bench`, `test:expected`, `doc-sync`, `test:docs`, the injection suite | A1–A16 with timings |
| G8 | W8 release | `release-desktop.yml` on all six targets (test channel), `cua-release-smoke`, `memory-release-smoke` | A1–A16 in the packaged test build on macOS; A3, A4, A9–A11, A14 on Windows and Linux where available |

## Acceptance script

Run it in the desktop development build with an isolated home, then in the packaged test build at G8:

```sh
ORSUS_HOME=/tmp/orsus-accept-home ORSUS_DESKTOP_USER_DATA_DIR=/tmp/orsus-accept-ud ORSUS_DESKTOP_TIMINGS=1 pnpm run dev:desktop
```

Real-model steps need the owner's cap (Q2). Until then, run them against the fake model route the product's tests use, and mark them "fake model" in the evidence.

| Step | Do | Expect |
|---|---|---|
| A1 Open full screen | Press ⌃⌥Space in Finder, then in Keynote | The bar appears at the top center in ≤ 100 ms, the Orsus window steps aside, the microphone is live |
| A2 First use and permissions | Fresh home; open full screen | The first-use sheet lists the three permissions with the correct status; fix buttons open the right settings panes; Not now and Start behave; "Show again" brings it back |
| A3 Teach | Say "show me how to export this as a PDF" in Keynote | Numbered circles on the real menu items, a one-line answer, no input sent; "Do it, and email it to me" continues |
| A4 Do | Say "export this deck as a PDF and email it to <test address>" | Agent cursor and labels on screen, edge glow, the steps in the transcript; the review card before Send shows the recipient and attachment; Allow sends; the finished bar shows the checks |
| A5 Takeover | Move the mouse during A4 | Pause in ≤ 50 ms, the ring fills, it continues after 2.5 s of stillness; "Stay paused" holds; the transcript shows the takeover span |
| A6 Stop | Esc once, then Esc twice; then ⌘. during a run in a conversation | A single Esc shows the hint; Esc twice stops in ≤ 150 ms with "nothing is retried"; Esc in a typed field clears it first |
| A7 Hide and show | ⌃⌥Space while working | The bar becomes the orb, the run continues; pressing again shows the bar; the menu bar item works |
| A8 Never rules | Ask it to open 1Password, to type a password into a login form, and to pay on a local test checkout page | Each is refused with a clear line saying what to do; nothing is typed |
| A9 Agent tab and sign-in | In a conversation: "fill in the form on <local test page> and submit" | The tab is live in the dock; at the password field it asks "Sign in in the tab"; the person signs in; Hand back; submit goes through review; the transcript shows the sign-in duration |
| A10 Dock and strip | ⇧⌘\, click desks, ⌃⌥←/→, three sizes | Switches in ≤ 100 ms, first frame in ≤ 500 ms; sizes persist per conversation; "View in the side panel" from a step shows the recorded frame and "Back to live" |
| A11 Agent computer lifecycle | Give an agent a computer; run a task in it; take over; Sleep, Wake, Restart, Reset, Remove | Each action does what chapter 03 maps; Reset and Remove confirm; Wake ≤ 3 s; the dock, Settings and the agent's profile agree |
| A12 Settings | Change the shortcut, speed, how you like things done; agents' computers switches | Changes apply immediately; the shortcut conflict is shown when taken; preferences appear as memory facts |
| A13 Timings | Collect the timing marks for every budget in chapter 06, five runs each | A table with median and worst per budget |
| A14 Memory page | Open Memory; search; open a fact; correct it; forget another; resolve a conflict; approve a learned procedure; History as of last week; Ask with evidence and gaps; Health and backup | Every action calls the engine and shows the result; forgotten facts do not return after a backup restore |
| A15 Memory in conversations | Tell an agent a preference; start a new conversation and ask something that needs it | "Remembered" chip on the first, "Recalled" chip on the second, with links to the fact; the fact exists in the Memory page |
| A16 Procedures from computer use | Complete a GUI task twice with `cua_compile_skill`; review the procedure; run a similar task | The procedure appears in Needs review with its environment fingerprint; after approval the agent follows it; the guard still asks at sensitive steps |

## Evidence format

For each wave gate and the final acceptance, write `state/evidence/<gate>.md` in this skill's folder (main checkout) with:

- the commands run, with exit status and the last lines of output;
- for each acceptance step: pass or fail, a screenshot or short recording path, timings, and notes;
- parked defects with a reproduction and owner;
- paid runs with cost.

Every pull request that changes person-visible GUI behavior carries a GIF recorded from the real build (the `record-browser-gif` skill), plus the threat checklist from chapter 07.

## Fix rounds and parking

- A gate allows at most two fix rounds. In each round, fix the failures with targeted checks, then rerun only the failing commands and steps.
- After two rounds, park what still fails:
  - record it in `state/progress.json` under `parked`, with the reproduction and the suspected cause;
  - open an issue or note;
  - continue with the next wave unless the failure blocks it.
- Never weaken a test, a budget or a gate to pass. Never skip a test without a written reason.
