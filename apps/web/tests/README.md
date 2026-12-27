# apps/web browser e2e

English | [中文](README.zh.md)

These tests boot the real web composition in-process and drive it with real browsers over real HTTP. Chromium runs the full lane; the [model and reasoning picker scenario](declared-reasoning.e2e.ts) also runs in WebKit to cover native mouse focus behavior. [Session replay recovery](session-replay-reload.e2e.ts) also runs in WebKit, sharing the `fresh-round-trip` recording and expected output without rewriting them. It covers active-stream reload, completed-turn reload, and reopening a Session. The lane's mechanics — modes, fixtures, goldens, and the deliberate composition divergences from `orsus web` — are documented in [`scaffold.ts`](scaffold.ts) and the [browser e2e Agent Note](../../../.agents/notes/implemented/testing/2026-07-24-web-gui-browser-e2e-lane.md).

The [avatar crop scenario](profile-home.e2e.ts) compiles the production account component into a browser fixture with local profile state. Chromium performs file reading, image decoding, pointer dragging, zooming, and JPEG encoding; assertions inspect the saved image dimensions and pixels without replacing Canvas APIs.

The opt-in [Agent device sidebar scenario](device-sidebar.e2e.ts) runs the organization system profile with a real Space, resident, mounted Workspace, and recorded work Session. It opens the computer with the Open computer button on the Agent profile and checks first launch with delayed ownership delivery, reopening the existing resident Session after reload, switching between two Agents and reusing their distinct containers, recovery from a removed execution target, decoded live frames, terminal output, reading a terminal-created file in Files, sidebar collapse and resize recovery, and Space-switch isolation. Prepare the profile's GUI image and Docker-compatible runtime, then run `ORSUS_SNAPSHOT=replay ORSUS_DEVICE_SIDEBAR_CONTAINER=1 pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/device-sidebar.e2e.ts` after building. Without this flag the scenario is skipped; teardown destroys the fixture's resident containers and volumes.

The manual [window navigation measurement](window-navigation.perf.ts) uses 25 synthetic documents and 12 distinct portraits. It reports real clicks to navigation selection and destination content, first Space directory display separately from the shared snapshot's visible page count, and committed document changes to that count's refresh. Each sample includes API request paths. Run `pnpm exec vitest run --config vitest.web.perf.config.ts apps/web/tests/window-navigation.perf.ts` after building, without concurrent build or benchmark jobs. It excludes onboarding, external network latency, model calls, and memory measurement; timings have no CI threshold.

Its separate `remaining visible` case inventories the global navigation, skips the three previously measured panels, and visits every other entry plus Docs through the document tree. Readiness requires loaded data, a named empty state, or an explicitly reported error; selection alone is insufficient. Its click-to-observation values include browser-driver observation overhead. Set `ORSUS_WINDOW_PANELS=Inbox,Swarm` with `-t 'remaining visible'` to revisit selected entries; `Docs` selects the document-tree case.

After installing workspace dependencies, install the browsers and their system dependencies from the repository root:

```sh
pnpm --filter @moonweaveai/orsus-web-frontend exec playwright install --with-deps chromium webkit
```

On Linux, `--with-deps` installs dependencies through the system package manager. The persistent CI VM must provide these dependencies through image maintenance; CI installs only the browser binaries, as required by the [failover runbook](../../../.agents/notes/implemented/process/2026-07-26-ci-failover-runbook.md).

Ordinary scenarios begin with no registered Workspace or Session and a durable marker recording a removed default Workspace, so explicit folder-selection scenarios retain control of their cwd. `launchWebScaffold({ firstUse: true })` leaves initialization eligible for startup scenarios.

The [native project chat scenario](native-project-chat.e2e.ts) supplies a keyless semantic model to the shipped Web composition. Its first ordinary chat request must expose the native tools and workflow guidance; subsequent tool results drive a real project, active formal plan, assigned team tasks, and a dispatched Session. Domain records and the Teams page verify these effects independently of the assistant's prose.

The manual [Memory Studio measurement](memory-studio.perf.ts) seeds 1,000 and 10,000 facts with 12 or 400 entity names, eight named synthetic Sessions, and long text in one tenth of the facts. Each workload runs three independent samples, each with a fresh scaffold and browser. It reports first content, three warm returns, an oldest-record search and pinned filter, pagination to 600 rows, scrolling, graph selection and zoom, source navigation, and Space isolation. Raw output includes frame gaps, long tasks, Event Timing entries, DOM/heap samples, and API response sizes. Run `pnpm exec vitest run --config vitest.web.perf.config.ts apps/web/tests/memory-studio.perf.ts` after building, with no concurrent checks. It excludes model calls and extraction, complete-library graph rendering, hardware presentation, and loading all 10,000 rows into the DOM; timing is diagnostic, not a CI threshold. Cancellation and retry races have deterministic component coverage in the knowledge package.

## Completion observations

State-sensitive cases use Workspace, admission, attachment, and model-stream barriers to separate visible intermediate states from completed operations. Model-picker persistence assertions wait for the saved default, independently of menu closure. Details close waits for frame transitions; archive verification assigns an explicit title to the seeded Session and follows that identity across reload. The [CI test reliability workflow](../../../.agents/skills/orsus-ci-test-reliability/SKILL.md#synchronize-on-state) owns these synchronization rules.

[Idle-submission handoff](idle-submission-handoff.e2e.ts) waits up to the scaffold's 30-second turn-completion budget for Host frames and browser placement. Vitest owns scaffold teardown so a replay-consumption error does not replace the failed scenario assertion.

Plugin-manager switches wait up to `PLUGIN_TOGGLE_SETTLE_MS` (10 seconds) for the Host's profile write and the store's follow-up inventory read, the two steps that republish `aria-checked`; that constant's JSDoc records the measured chain.

Explicit scrolling uses `scrollIntoView` from `support.ts`: it resolves the locator again when its old element detaches and checks connection in the same browser task as native scrolling. Scenarios retain their visibility and geometry assertions after scrolling.

## These are Host-face tests

They type-check in the root `tsconfig.host.json`, not in the Client aggregate, because they read Host services directly: `ctx.connection`, the Host `SessionStore`, and `ctx.sessionProjectionCache`. Driving a browser at runtime does not make a file part of the Client program — the two faces merge Cordis `Context` under the same keys with different services, so one program cannot see both. Moving these files into the Client aggregate makes every Host-service access fail to compile.

## Do not import `@moonweaveai/orsus-client-*` here

Importing a Client package — a value or a type — pulls its whole TypeScript project, and every project it references, into the **Host build graph**. That has bitten this lane once already: four Client consumer packages reference `api/remotes`' Client face, which cannot compile until Host tsdown has generated `@moonweaveai/orsus-goal/remote`, so the Host build phase ended up waiting on an artifact it produces itself.

When a scenario needs a Client-owned constant or pure function, mirror it here instead, next to the commented-out import that names the source module. A drift then surfaces as a missed selector or a stale mirrored value — a loud failure, never a silent pass. `scaffold.ts` follows this rule for the welcome-notice namespace, acknowledgement field, version, and asserted Chinese copy.

The built-client harness is the exception. `assembled-boot.ts` imports `AppWebEntry`, the boot-manifest type, and `RemoteMock`; `assembled-remote.ts` imports the Client test runtime's default responses and `RemoteMock`. These packages are explicit project references for booting the real shell against a test-owned carrier. The chat scenarios mirror `conversationContextKey` in `support.ts` instead of importing its Client owner.

Nothing mechanically enforces this rule; keep it in review.
