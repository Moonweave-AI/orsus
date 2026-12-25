# 00 Baseline: where everything is

Read this first. It tells you what exists, where, in what state, and which owner decisions already bind the work.

## Contents

- [Places on disk](#places-on-disk)
- [The product line and its names](#the-product-line-and-its-names)
- [The orsusMem baseline you must protect](#the-orsusmem-baseline-you-must-protect)
- [Commands](#commands)
- [What already exists for computer use](#what-already-exists-for-computer-use)
- [What already exists for memory](#what-already-exists-for-memory)
- [Owner decisions that bind this work](#owner-decisions-that-bind-this-work)
- [Known drift to fix](#known-drift-to-fix)

## Places on disk

| Place | Path | Notes |
|---|---|---|
| Product checkout (work here) | `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-integration` | Branch `s2/integration`. Rulebook: its `AGENTS.md`. Has about 565 uncommitted paths of orsusMem work; see below. |
| Owner's main checkout (do not touch) | `/Users/chikakomari/MoonweaveAI/cantilune` | Branch `org/integration`, with the owner's own uncommitted changes. This skill lives in its `.agents/skills/`. |
| Design Lab (designs) | `/Users/chikakomari/MoonweaveAI/cantilune-org-worktrees/design-lab-v7` | Vite + React 18 + TypeScript. Not git. App in `lab/`, flows in `FLOWS.md`, specs in `specs/`. |
| Stage 2 delivery skill | `/Users/chikakomari/MoonweaveAI/cantilune/.agents/skills/dsh-stage2-delivery` | The earlier plan for environments, browser and desktop in containers, memory v2. Its `references/plan.md` sections 7 and 8 are the agent-computer design this delivery builds on. |
| Earlier handoff notes | `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-handoff-kit` | Stage 2 review leftovers (followups, parked gates). Read `followups.md` once. |
| Worktrees for your branches | `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-<WP-ID>` | Create with `git worktree add` from the product checkout. |

The Design Lab runs with `npm run dev` in `lab/`, on 127.0.0.1:5817; that server is the owner's, so leave it running. For your own preview use `npx vite --port 5818 --host 127.0.0.1` in `lab/`. Lab checks run in `lab/`:

- `npx tsc --noEmit -p .`
- `node scripts/check-css.mjs`
- `node scripts/test-store.mjs`

## The product line and its names

- The product is **Orsus** (renamed from Orsus; the harness was earlier called Orsus). Version `0.1.0-beta.1`. Packages are `@moonweaveai/orsus-*`. Environment variables are `ORSUS_*`. The CLI is `pnpm orsus`; there is no `pnpm orsus` script any more, although some docs still say it.
- Profiles are ordered stacks of `cordis.patch.yml` layers. Bundles live in `packages/bundle/*` (base, web-app, headless, sdk-app, sdk-minimal, acp-app).
- Both Web (`orsus web` / `PROFILE_TEMPLATES.web`) and the desktop app compose `@moonweaveai/orsus-base`, `@moonweaveai/orsus-web-app`, and the workspace layer `@moonweaveai/orsus-experimental-org-system-profile` (`WORKSPACE_BUNDLES` in `packages/boot/app-boot/src/profile.ts`); stored Web and Desktop profiles are completed with that layer automatically. The development build links that layer from `packages/experimental/org-system-profile` (`apps/desktop/scripts/dev.ts`). To ship a new plugin in the Web and Desktop composition, add its row to `packages/experimental/org-system-profile/cordis.patch.yml` and its dependency to that package's manifest.
- Only profiles launch Node applications. No package binaries, demos or argv escapes (`docs/architecture.md#application-launch`).

## The orsusMem baseline you must protect

The newest orsusMem is not fully committed.

- `s2/integration` HEAD is the commit "feat(memory): Orsus Agent Memory v3 unified LLM-native engine, dual storage, 6-arch runtime, UI & frozen v4 evals" (2026-12-10), one commit ahead of `origin/s2/integration`.
- On top of it the checkout has about 565 uncommitted paths:
  - modified memory packages and docs;
  - 19 new upgrade guides under `docs/upgrade-guide/v0.1.0-beta.1/memory-*`;
  - `memory-system/docs/ORSUS_MEMORY_ULTIMATE_REFERENCE_EN.md`;
  - evaluation runners and reports up to `v9_val_*` runs.
- Files there changed as late as 2026-12-15, so someone may still be working in it.

Rules:

1. Do not edit, stash, reset or discard anything in that checkout before the owner answers Q1 (SKILL.md).
2. After a yes, commit the work there in area commits: memory engine packages, memory UI, memory-system evals and reports, docs and upgrade guides, desktop smoke and CI. Leave `__pycache__` and other build output out; add them to `.gitignore` if they are not ignored yet. Push `s2/integration`.
3. Branch every work package of this delivery from that commit or later.

The code's own version marker is authoritative when documents disagree: `packages/experimental/memory-pipeline/src/config.ts` declares `schema_version: 'memory-system.v3'` and `pipeline_version: 'pipeline.v9'`.

## Commands

All from the product checkout (or a worktree of it). Heavy commands run one at a time.

| Purpose | Command |
|---|---|
| Install | `pnpm install` (if the lefthook postinstall fails: `export npm_config_verify_deps_before_run=false` first) |
| Build artifacts | `pnpm run build:artifacts`, then `pnpm run build:check` (or `pnpm run build` for both) |
| Unit tests | `pnpm run test` |
| CI coverage gate | `pnpm run test:coverage` |
| Types and lint | `pnpm run typecheck`, `pnpm run lint`, `pnpm run duplication` |
| Repository hygiene | `pnpm run hygiene` |
| Docs | `pnpm run doc-sync`, `pnpm run test:docs` |
| Recorded sessions | `pnpm run test:snapshot` (keyless replay; `-t <name>`); `test:snapshot:record` needs a key and costs money |
| Real-model e2e | `pnpm run test:e2e` (self-skips without `ORSUS_API_KEY`) |
| Owner-local expectations | `pnpm run test:expected` |
| Web tests | `pnpm run test:web`, `test:web:built`; perf diagnostics `pnpm run test:web:perf` |
| Client GUI tests | `pnpm run test:gui` |
| Benchmarks (CI-required) | `pnpm run test:bench` |
| i18n gate | `pnpm run verify-client-ui-i18n` |
| Upgrade guides gate | `pnpm run verify-upgrade-guides` |
| Desktop development | `ORSUS_HOME=/tmp/orsus-dev-home ORSUS_DESKTOP_USER_DATA_DIR=/tmp/orsus-dev-ud pnpm run dev:desktop` |
| Web development | `ORSUS_HOME=/tmp/orsus-web-home pnpm run dev:web -- --no-open --port 3081` |
| Web with the in-page picker (for automation) | `pnpm orsus web --patch apps/web/tests/pin-browse-picker.overlay.yml` |
| Memory engine checks | `node memory-system/scripts/memory-ctl.mjs doctor`, `verify-math`, `verify-integration`, `verify-lifecycle`, `check-coverage` |
| No-hardcoding gate (memory) | `python3 memory-system/scripts/check_no_hardcoding.py --check` |
| Memory release smoke | `node apps/desktop/scripts/memory-release-smoke.mjs` |
| Desktop packaging | `pnpm run package:desktop:<mac|win|linux>:<arch>[:unsigned|:dir]` |

Desktop development ports: main inspector 9229, renderer 9222, host 9230. `ORSUS_DESKTOP_OPEN_DEVTOOLS=0` keeps DevTools closed; `ORSUS_DESKTOP_SEARXNG=0` skips the bundled search on 8080.

Model access: `ORSUS_API_KEY` and optional `ORSUS_BASE_URL` in the environment or the root `.env`. Without a key, only keyless work runs.

## What already exists for computer use

The paths below are in the product checkout. Paths under `packages/experimental/` are written as `experimental/<name>`.

| Area | What exists | Where |
|---|---|---|
| Provider registry | `ctx.computerUse`: providers with scope `host`, `isolated` or `any`; `resolveFor(isolation)` | `packages/computer-use/computer-use/src/index.ts` |
| Model tool `cua` | Object API over apps and windows: `getCapabilities, listApps, findApps, getApp, activate, show, listWindows, getState, hover, click, setValue, selectText, performSecondaryAction, typeText, paste, pressKey, scroll, drag, screenshot` (plus `launchApp` natively); actions report `dispatched` and the agent re-reads state | `experimental/cua/src/index.ts`, `protocol.ts` |
| Skills from GUI runs | `cua_compile_skill`, `cua_replay_skill` record a verified trajectory and replay it | `experimental/cua/src/index.ts`, `skill-compiler.ts` |
| Coordinates | Screenshot pixels to window points; `relative:true` uses 0–1000; stale mappings rejected (`SCREENSHOT_REQUIRED`, `WINDOW_CHANGED`, `STALE_SNAPSHOT`) | `experimental/cua/src/coordinates.ts` |
| Action tiers | L1 accessibility element, L2 coordinates | `experimental/cua/src/router.ts` |
| macOS driver | Swift helper: AX, per-process event posting, window capture; background, does not move the person's pointer | `experimental/cua-macos/src/index.ts`, `experimental/cua-macos/native/Sources/CuaNative/` |
| Windows driver | PowerShell P/Invoke, `PrintWindow`, `PostMessageW` (no `SendInput`) | `experimental/cua/src/drivers/windows-driver.ts` |
| Linux driver | Exists, not reviewed in depth | `experimental/cua/src/drivers/linux-driver.ts` |
| App consent | Per-application approval with saved grants verified by executable identity | `experimental/cua/src/application-access.ts` |
| Live signals | Root-bus events `cua/preview-frame` and `cua/activity` (not Session events) feeding the live view and virtual cursor | `experimental/cua/src/index.ts` |
| Environments | `ctx.environments`: leases, human input lease for takeover, capacity, ephemeral, resident binding, lazy GUI | `experimental/environment/src/` (`input-lease.ts`, `binding.ts`, `resident-binding.ts`, `gui.ts`, `capacity.ts`) |
| Container provider | Docker Engine API over a socket (Docker, Podman, OrbStack, Colima, Docker Desktop); rootless container per environment; egress service | `experimental/environment-docker/src/` |
| Other providers | Apple `container` (macOS 26+, Apple silicon), SSH | `experimental/environment-apple-container`, `experimental/environment-ssh` |
| Images | `env-core`, `env-gui` (Chromium, Xvfb, x11vnc, Xfce, AT-SPI, xdotool, LibreOffice) with lazy GUI services | `experimental/environment-images/images/` |
| Desktop in a container | `computer-use-env`: Xvfb or headless Wayland, VNC, AT-SPI, xdotool/ydotool, started on first use, stopped when idle; real-container e2e | `experimental/computer-use-env/src/`, `tests/real-container-workstation-e2e.spec.ts` |
| Browser in a container | `browser-use-env`: Chromium in the environment, persistent profile, one context per Agent behind a host loopback CDP endpoint; tools `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type` | `experimental/browser-use-env/src/` |
| Browser providers | Playwright MCP, Chrome DevTools MCP, Stagehand; shared per-Session ownership | `packages/browser-use/browser-use`, `experimental/browser-use-runtime` |
| Environment UI | Right-panel Environment tab: noVNC, CDP screencast, virtual cursor, takeover, target pill, SSH profiles | `experimental/client-ui-environment-view/src/client/` |
| Host desktop preview | Shells out to `screencapture`; falls back to a drawn SVG with hardcoded Chinese text when Screen Recording is missing | `experimental/client-ui-environment-view/src/host-desktop.ts` |
| Approvals | One-shot approvals, `ask` or `never`, fail closed; presets; Inbox; autonomy | `packages/interaction/user-approval`, `packages/interaction/permission-presets`, `experimental/human-inbox`, `experimental/autonomy`, `experimental/client-ui-home-inbox` |
| Stop | Turn abort through the agent loop's `AbortController`; tools get `execution.signal`; `cua` does not replay after cancellation | `packages/core/agent-loop/src/agent.ts` |
| Steering | Mid-turn user messages are logged and continue the turn | `packages/core/agent-loop/README.md` |
| Voice | `ctx.speechToText` registry, SenseVoice provider, web remote for complete recordings, microphone button that inserts a reviewable transcript | `experimental/speech-to-text`, `speech-to-text-sensevoice`, `api-speech-to-text`, `client-ui-voice-input`, `voice-input-bundle` |
| Desktop shell | Electron main, tray, preloads, IPC, in-window keyboard forwarding, microphone permission, custom updater, in-app browser guests | `apps/desktop/src/` (`main.ts`, `tray.ts`, `keyboard.ts`, `keybindings.ts`, `ipc.ts`, `microphone-permissions.ts`, `browser-guests.ts`) |

What does **not** exist anywhere in the product (verified by search): `globalShortcut`, `desktopCapturer`, transparent or click-through overlay windows, accessibility or screen-recording permission checks, full-display capture, real-pointer input, detection of the person's mouse movement, streaming speech recognition, a dock with a desktop strip, and a bridge that lets an agent drive an in-app browser tab.

## What already exists for memory

Chapter 04 has the detail. In short:

- The organization layer (`packages/experimental/org-system-profile/cordis.patch.yml`) loads the `memory-pipeline` plugin in embedded mode (SQLite, no Docker, no Python). That means the shipped desktop path already runs orsusMem. It also loads `tool-memory` and `client-ui-knowledge`.
- The plugin registers `ctx.memory` (the older `MemoryService` surface, implemented by an adapter), `ctx.memoryEngine` (`OrsusMemoryEngineService`, the new engine API) and `ctx.memoryExtractionEvidence`.
- Agent tools (`memory_recall`, `memory_remember`, `memory_request_forget`, `memory_consolidate`) call `ctx.memory`, not `ctx.memoryEngine`. The evidence-gap search is not reachable by models.
- The product Memory Studio (`experimental/client-ui-knowledge`) calls almost every engine method, but it is a heavy three-pane workspace with a graph physics panel. It never calls `flushSession`.
- The Design Lab has no memory design: `#/memory` renders a "not built yet" stub (`lab/src/pages/Stub.tsx`).
- The legacy `memory-sqlite` provider still ships in the desktop runtime package set, though no product profile loads it.

## Owner decisions that bind this work

| Date | Decision |
|---|---|
| 2026-11-27 | One runtime for all agent kinds; MCP for every agent; protections in shared layers |
| 2026-11-27 | Live acceptance in the desktop development build |
| 2026-11-28 | Agents can do what members can under approvals; every entity gets complete lifecycle logic; authority stays simple (routine, sensitive, never; one Autonomy setting per agent; Allow or Deny) |
| 2026-11-28 | Every agent is a resident; approvers are human members only; decided approvals cannot be undone; experimental packages stay experimental |
| 2026-12-03 | Stage 2 decisions D1–D13 (in the Stage 2 plan section 21). Relevant here: D4 residents isolated by default and interactive Sessions on the host; D5 balanced egress with a strict list for tainted turns; D8 humans complete every payment through takeover and agent browser profiles hold no payment method; D1 no paid calls before caps |
| 2026-12-03 | Cross-platform first: Docker rather than Apple `container`; installs needed for development are pre-approved on the owner's machine |
| 2026-12-15 | Computer use: three places (agent's browser tab, this computer in full screen, the agent's own computer); no background "app use only" mode; every live view opens and collapses easily; desktops switch inside the dock, never on a separate page; full screen stays light and is modeled closely on ChatGPT Skydive |
| 2026-12-15 | Designs only in the Design Lab; keep the UI simple; align the lab with the Orsus desktop |

## Known drift to fix

Fix these in wave W0 or the first package that touches the file; they mislead every later step.

1. The main checkout's `AGENTS.md` and some s2 docs say `pnpm orsus`, `ORSUS_*` or `CANTILUNE_API_KEY`. The s2 `package.json` has only `orsus`.
2. `memory-system/docs/RUNBOOK_AND_ARCHITECTURE.md` says pipeline v8; the code says v9.
3. `packages/experimental/memory-pipeline/README.md` lists different defaults from `src/config.ts`. Examples:
   - `max_parallel_windows`: 6 in the README, 8 in the code;
   - `source_span_max_codepoints`: 768 in the README, 8192 in the code;
   - `consolidation_trigger_tokens`: 8000 in the README, 24000 in the code;
   - `rerank_candidates`: 48 in the README, 96 in the code;
   - `max_gap_rounds`: 2 in the README, 3 in the code.
   The code is the truth; regenerate the README table from it.
4. `docs/config-catalog.md` lists `memory-pipeline` as a library with no plugin entry, but the organization layer loads it as a plugin with Config. Fix the classification and generate its Config section (`gen-config-catalog`).
5. Memory Studio labels Mental Models "v3 (Profile, Entity, Topic)" (`client-ui-knowledge/src/client/port.ts`), but the engine has five kinds (profile, entity, topic, timeline, environment).
6. `client-ui-environment-view/src/host-desktop.ts` has hardcoded Chinese fallback text; it must go through the locale dictionaries (`verify-client-ui-i18n`).
7. `memory-system/progress.json` (2026-12-11) predates pipeline v9. Mark it historical or update it.
