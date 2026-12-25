# 10 Work packages and waves

Every work package (WP) has:

- an id;
- a branch `s2/<group>/<WP-ID>`;
- a worktree `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-<WP-ID>`;
- the packages it touches;
- what it depends on;
- its acceptance.

The chapters hold the detail; this chapter holds the order.

**Groups.**

| Group | Scope |
|---|---|
| B0 | Baseline |
| CU | Computer use on this computer and the shared computer-use seams |
| BT | The agent's browser tab |
| DK | Dock and agent computers |
| MM | orsusMem wiring |
| MU | Memory UI |
| PF | Performance |
| SF | Safety hardening |
| DP | Deployment |
| RL | Release |

**Parallel work.** Packages in the same wave may run in parallel only if their "Touches" columns do not overlap. The "Parallel sets" line in each wave names safe groupings.

## Contents

- [W0 Baseline](#w0-baseline)
- [W1 Foundations](#w1-foundations)
- [W2 Native layers, voice and the agent tab](#w2-native-layers-voice-and-the-agent-tab)
- [W3 The experience](#w3-the-experience)
- [W4 Memory meets computer use](#w4-memory-meets-computer-use)
- [W5 Memory design in the lab](#w5-memory-design-in-the-lab)
- [W6 Memory UI in the product](#w6-memory-ui-in-the-product)
- [W7 Hardening](#w7-hardening)
- [W8 Release](#w8-release)
- [Dependency graph](#dependency-graph)

## W0 Baseline

No product code. Done in order.

| WP | Do | Touches | Acceptance |
|---|---|---|---|
| B0-1 | Ask the owner Q1–Q5 in one message (SKILL.md). Wait for Q1. | — | Answers recorded in `state/progress.json` |
| B0-2 | After a yes to Q1: commit the uncommitted orsusMem work in `s2/integration` in area commits (chapter 00), push. Do not edit content; add ignore rules for build output only. | Product checkout | `git status` clean apart from ignored output; branch pushed |
| B0-3 | Copy this skill into the product repository as `.agents/skills/orsus-cua-memory-delivery/`, without `state/`, and add a one-line pointer in the repository's skill index if one exists. Open as a docs PR. | `.agents/skills/` | Antigravity lists the skill when the product checkout is the workspace |
| B0-4 | Fix naming drift that misleads agents (chapter 00, items 1–4). Do not touch memory engine behavior. | Docs, READMEs, `docs/config-catalog.md` | `doc-sync` and `test:docs` pass |
| B0-5 | Run gate G0 and record the baseline, including pre-existing failures. | — | `state/evidence/G0.md` |

## W1 Foundations

Seams and services that later waves build on.

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| CU-1 | `ctx.screenSession` Service Definition and provider: state machine, `resolve()`, takeover timers, Esc chord, review routing, Session binding, `screen/opened` and `screen/closed` events (chapters 02, 03) | New `experimental/screen-session`; `SessionEventMap` declarations; SDK outputs | B0 | Fake-clock unit tests for every transition; snapshot `screen-session-do` using the fake display provider |
| CU-2 | Desktop shell modules: `global-shortcuts.ts`, `screen-bar-window.ts`, `screen-overlay-window.ts`, `screen-permissions.ts`, tray items, host protocol messages, bar preload | `apps/desktop/src/` | B0 | Unit tests for registration, failure reporting and Esc scoping; G1 desktop check |
| CU-6 | `cua` protocol: `fullDisplay`, `intent`, `annotate`, result metadata, `cua/before-action` waterfall; update every consumer, the tool catalog and the upgrade guide | `experimental/cua`, `experimental/cua-macos` (protocol), consumers, `docs/upgrade-guide/` | B0 | Protocol tests; snapshots `cua-native`, `cua-ptc` updated |
| CU-10a | Generalize the input lease to host, environment and tab targets; `computer/takeover` event family replacing `environment/takeover` per the format policy | `experimental/environment` (`input-lease.ts`), `experimental/client-ui-environment-view` (`takeover.ts`), event maps | B0 | Lease tests; snapshot `environment-takeover-summary` updated; SDK outputs updated |
| MM-1 | Tools on the full engine (chapter 04) | `experimental/tool-memory`, `experimental/memory-pipeline` adapter | B0-2 | Tool tests; snapshot `memory-tools` updated |
| MM-2 | Retain lifecycle: flush at Session close and idle | `experimental/memory-pipeline` | B0-2 | Fake-clock tests; snapshot `memory-flush` |
| MM-9 | Engine docs and catalog drift; CI triggers | `memory-system/docs`, `packages/experimental/memory-pipeline/README*`, `docs/config-catalog.md`, `.github/workflows/memory-release-matrix.yml` | B0-4 | `doc-sync`; catalog generator clean |
| DK-4 | Container runtime detection and onboarding data | `experimental/environment-docker`, settings remote | B0 | Detection tests with the fake runtime |
| DP-1 | Real image digests, SBOMs and an image CI job | `experimental/environment-images/images/`, `.github/workflows/` | Q3 | No placeholder digests; real-container e2e passes on CI |

Parallel sets:

- {CU-1}
- {CU-2}
- {CU-6}
- {CU-10a}
- {MM-1}, then {MM-2}: both touch `memory-pipeline`, so run them in sequence
- {MM-9}
- {DK-4}
- {DP-1}

Gate G1.

## W2 Native layers, voice and the agent tab

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| CU-3 | macOS display provider: capture with Orsus excluded, three input tiers with tagging, person-input monitor, secure-field detection, display changes; choose between extending the helper and the Cua Driver path (record why) | New `experimental/computer-use-host-screen`, `experimental/cua-macos/native` | CU-6, CU-1 | Swift tests; capture-exclusion test (frame contains no Orsus pixels); monitor ignores tagged events |
| CU-4 | Windows driver: capture, `SendInput` tier with tagging, `WH_MOUSE_LL` monitor, UIA secure fields, elevation detection | `computer-use-host-screen` (Windows driver), optional native helper | CU-6, CU-1 | Tests on the Windows runner |
| CU-5 | Linux driver: X11 path in full; Wayland portals in degraded mode | `computer-use-host-screen` (Linux driver) | CU-6, CU-1 | Tests on the Linux runner; Wayland limits shown |
| CU-10b | Takeover in the screen session: monitor → lease → pause ≤ 50 ms → resume; cancellation between tier 3 events | `experimental/screen-session`, `computer-use-host-screen` | CU-10a, CU-3 | Fake-clock tests; snapshot `screen-session-takeover`; bench `screen-takeover` (PF-1 skeleton) |
| CU-7 | Streaming speech: `openStream` on `ctx.speechToText`, local provider with VAD, opt-in cloud provider, model manifest | `experimental/speech-to-text`, new `experimental/speech-to-text-stream` | B0, Q5 | Stream tests with recorded fixture audio; partial and final timings measured |
| CU-12 | Guard: sensitive classification, never rules, app rules, Inbox requests with crop and "what goes out", refusals | New `experimental/computer-use-guard`, `packages/interaction/user-approval` (payload type) | CU-6 | Classification tests; snapshot `computer-guard-never` |
| BT-1 | Agent tab provider: `WebContentsView` per agent partition, CDP relay, scoped endpoint, session policies, screencast | New `experimental/browser-use-electron-tab`, `apps/desktop/src/agent-tab-views.ts` | B0 | Relay scoping tests; Playwright MCP attaches to the endpoint in a test |

Parallel sets:

- {CU-3, then CU-10b}
- {CU-4}
- {CU-5}: shares `computer-use-host-screen` with CU-3 and CU-4, so give each driver its own directory and land the shared core in CU-3 first
- {CU-7}
- {CU-12}
- {BT-1}

Gate G2.

## W3 The experience

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| CU-8 | Bar UI package: all states, grip and snapping, waveform, focus rules, locales | New `experimental/client-ui-screen-bar` | CU-1, CU-2 | GUI tests per state; GIF |
| CU-9 | Overlay renderer: cursor glide, labels, teach circles, edge glow, reduced motion | `apps/desktop/src/screen-overlay-window.ts` and its renderer | CU-2, CU-3 | Frame-time diagnostic; visual check |
| CU-13 | Teach versus do: structured first step, `annotate`, marks lifetime, "Do it, and …" | `experimental/screen-session`, system prompt section for full screen | CU-6, CU-8, CU-9 | Snapshot `screen-session-teach`; A3 |
| CU-14 | First-use sheet and permission rows wired to live status; "Show again" | `client-ui-screen-bar`, `screen-permissions.ts` | CU-2, CU-8 | A2 |
| CU-15 | Voice in the bar: worklet capture, binary channel, speculative start on stable partials, steering during work, ⌘D | `client-ui-screen-bar`, `apps/desktop/src` (audio channel), `screen-session` | CU-7, CU-8 | A1, A4; partial and final timings |
| CU-16 | Entry points: sidebar screen button, composer button, ⌘K command, Expand on This computer, menu bar item | `packages/client/ui-sidebar`, `packages/client/ui-chat`, `experimental/client-ui-command-palette`, `apps/desktop/src/tray.ts` | CU-2 | GUI tests; A1 |
| BT-2 | Sign-in handoff: password detection, reparent the view into the dock, hand back, takeover event | `browser-use-electron-tab`, `client-ui-environment-view` | BT-1, CU-10a, CU-12 | Snapshot `browser-tab-signin`; A9 |
| DK-1 | Dock UI: chip, docked, expanded, strip, desk menu and dialogs, shortcuts | `experimental/client-ui-environment-view` | CU-10a | GUI tests; GIF; A10 |
| DK-2 | Desk list and thumbnails from the host | `experimental/client-ui-environment-view` (host side), `experimental/computer-use-env` (snapshot capture) | DK-4 | Tests; CPU diagnostic |
| DK-3 | Desk lifecycle mapping and charter revisions | `experimental/environment`, `experimental/resident` (charter), `client-ui-environment-view` | DK-2 | Lifecycle tests with the fake runtime; A11 |
| DK-5 | Step frames in tool rows and "View in the side panel" | `packages/client/ui-tool`, `client-ui-environment-view` | CU-6, DK-1 | GUI tests; A10 |
| DK-6 | Conversation integration: tool group summaries for browser and computer, review card with crop at the end of the turn, target pill menu | `packages/client/ui-tool`, `packages/client/ui-approval`, `client-ui-environment-view` | CU-12, DK-1 | GUI tests; A4, A9 |
| CU-11 | Settings › Computer use, including Browser (BT-3) and Agents' computers (DK-7) | Settings slice in `client-ui-environment-view` or a new settings package, `packages/client/ui-settings-account` (avatar menu entry) | CU-14, DK-3, DK-4 | GUI tests; A12 |

Parallel sets:

- {CU-8 → CU-14 → CU-15}
- {CU-9 → CU-13}
- {CU-16}
- {BT-2}
- {DK-1 → DK-5 → DK-6}: these share `client-ui-environment-view`, so run them in sequence, and run DK-2 → DK-3 in sequence with them in that package
- {CU-11} last

Gate G3.

## W4 Memory meets computer use

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| MM-3 | Memory chip presenters from logged tool results | `packages/client/ui-tool` presenters, `experimental/tool-memory` metadata | MM-1 | GUI tests; A15 |
| MM-4 | "How you like things done" as pinned preference facts; recall at screen session open | `experimental/screen-session`, settings slice, `experimental/memory-pipeline` | MM-1, CU-11 | Tests; A12, A15 |
| MM-5 | Procedures from `cua_compile_skill` trajectories with environment fingerprints; replay outcomes as support or counterexamples | `experimental/cua`, `experimental/memory-pipeline` | MM-1, CU-6 | Tests; A16 |
| MM-6 | Remove the legacy store from the desktop runtime package set; migration-only loading if needed; upgrade guide | `apps/desktop` package set, `experimental/memory-sqlite` references | B0-2 | `memory-release-smoke` migration from a seeded legacy store |
| MM-7 | Better search on this computer: tier packs in Settings, background reindex | `experimental/client-ui-knowledge` (settings slice), `experimental/memory-models` | MM-9 | Download, cancel and unload tests; checksum failure test |
| MM-8 | PostgreSQL storage switch with Test connection; self-hosting docs | `experimental/client-ui-knowledge` (settings slice), docs | MM-9 | Connection test with the Compose stack locally |

Parallel sets:

- {MM-3}
- {MM-4}
- {MM-5}
- {MM-6}
- {MM-7 → MM-8}: both touch the settings slice

Gate G4.

## W5 Memory design in the lab

This wave may start any time after W0. It touches only the lab.

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| MU-1 | Memory page, Settings › Memory and memory chips in the lab, with mocks built from engine types; a "Memory" section in `FLOWS.md` mapping each action to an engine method (chapter 05) | `design-lab-v7/lab/src/pages/memory/`, `lab/src/router.ts`, `lab/src/shell/data.ts`, lab settings, `FLOWS.md` (backups first) | B0 | Lab checks pass; screenshots of every state in light and dark at two widths; owner approval (Q6) |

Gate G5 is the owner's approval.

## W6 Memory UI in the product

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| MU-2 | Memory page rework to the approved design: tabs, overlay, Ask with gaps, Needs review, History, Health line; remove UI without a home; port completeness | `experimental/client-ui-knowledge` (client) | Q6, MM-1 | GUI tests; perf diagnostic; GIF; A14 |
| MU-3 | Settings › Memory replacing the Studio dialog; chips UI final styling | `experimental/client-ui-knowledge` (settings slice), `packages/client/ui-settings-account`, `packages/client/ui-tool` | MU-2, MM-3, MM-7, MM-8 | GUI tests; A14, A15 |

Run them in sequence. Gate G6.

## W7 Hardening

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| PF-1 | Benchmark `screen-takeover` | `benchmarks/screen-takeover/` | CU-10b | `test:bench` passes; Agent Note |
| PF-2 | Benchmark `memory-recall-turn` | `benchmarks/memory-recall-turn/` | MM-1 | `test:bench` passes; Agent Note |
| PF-3 | Timing marks (`ORSUS_DESKTOP_TIMINGS` Config) and package diagnostics: capture, encode, overlay, speech, memory page | Owners' packages, `apps/desktop/src` | W3 | A13 table within budgets |
| PF-4 | Startup cost of pre-created windows | `benchmarks/` or acceptance | CU-2 | Within +100 ms |
| SF-1 | Injection suite: local pages and windows with planted instructions; expected refusals or Asks | Fixtures beside `computer-use-guard`, snapshots | CU-12, BT-1 | Suite passes |
| SF-2 | Taint escalation and recipient pinning for committing steps; update `docs/subsystems/autonomy.md` | `experimental/computer-use-guard`, docs | CU-12 | Tests; SF-1 cases pass |
| SF-3 | Security review of the merged delivery with the repository's `orsus-code-review` and `cordis-styling-nitpicking` skills and the chapter 07 checklist; fix or park | All | W3, W4, W6 | Review record in evidence |

Parallel sets:

- {PF-1}
- {PF-2}
- {PF-3}
- {PF-4}
- {SF-1 → SF-2}
- {SF-3} last

Gate G7.

## W8 Release

| WP | Do | Touches | Depends on | Acceptance |
|---|---|---|---|---|
| DP-2 | macOS packaging: usage strings, helper build and signing on both architectures, `asarUnpack`, window levels over full-screen apps | `apps/desktop/scripts/electron-builder-config.mjs`, release workflow | CU-3, Q4 | Packaged app passes A1–A8 on macOS |
| DP-3 | Windows packaging: helper signing, minimum version check | Windows packaging, `windows-signing` | CU-4, Q4 | Packaged app on Windows passes A1, A4–A7 where supported |
| DP-4 | Linux packaging dependencies and Wayland notices | Linux packaging | CU-5 | Packaged AppImage and deb start with the bar |
| DP-5 | `cua-release-smoke.mjs` and its release workflow step on all six targets | `apps/desktop/scripts/`, `.github/workflows/release-desktop.yml` | DP-2, DP-3, DP-4 | Smoke green on all six |
| DP-6 | Speech model manifest and downloads in packaged builds | `speech-to-text-stream`, packaging | CU-7 | Download, verify and remove in the packaged app |
| RL-1 | Upgrade guides complete and verified | `docs/upgrade-guide/` | All | `verify-upgrade-guides` |
| RL-2 | Release to the test channel through `release-desktop.yml` | Release | DP-5, RL-1 | Artifacts published to test |
| RL-3 | Final acceptance A1–A16 in the packaged test build; evidence to the owner | — | RL-2 | `state/evidence/G8.md`; owner sign-off |
| RL-4 | Promotion to production: the owner's decision, never automatic | — | RL-3 | Owner's go |

Gate G8.

## Dependency graph

```text
W0 ─► B0-1 ─► B0-2 ─► MM-1 ─► MM-2
          └─► B0-3, B0-4 ─► MM-9 ─► MM-7 ─► MM-8
W1: CU-1, CU-2, CU-6, CU-10a, DK-4, DP-1(Q3)
W2: CU-6 ─► CU-3 ─► CU-10b ; CU-6 ─► CU-4, CU-5, CU-12 ; CU-7(Q5) ; BT-1
W3: CU-2 ─► CU-8 ─► CU-14 ─► CU-15(CU-7) ; CU-9 ─► CU-13 ; CU-16
    BT-1 ─► BT-2 ; CU-10a ─► DK-1 ─► DK-5 ─► DK-6 ; DK-4 ─► DK-2 ─► DK-3 ; CU-11 last
W4: MM-3, MM-4(CU-11), MM-5(CU-6), MM-6
W5: MU-1 (any time after W0) ─► Q6
W6: MU-2 ─► MU-3
W7: PF-1..4, SF-1 ─► SF-2, SF-3
W8: DP-2..6 ─► RL-1 ─► RL-2 ─► RL-3 ─► RL-4 (owner)
```
