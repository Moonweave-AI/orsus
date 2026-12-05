# Cantilune Stage 2 Exit Report

Status: Stage 2 complete on `s2/integration` after the owner-approved closure and open-registry pass (2026-12-05). Base branch: `org/v7/integration`.

This report closes work package `S9-4`, Gate `G-S9`, and the 2026-12-05 post-approval closure pass. It summarizes delivery across all 84 planned Stage 2 work packages plus the 8 post-approval closure and open-registry branches, maps every exit criterion (`X1`–`X12`) to verified evidence, records benchmark and domain-pack evaluator baselines, lists the small remaining set of external or owner-only items, and provides the Stage 2 package promotion review. Per the owner's standing decision, every new Stage 2 package under `packages/experimental/` stays experimental until the owner explicitly promotes it.

---

## 1. Delivery Scoreboard

| Metric | Count | Details |
|---|---:|---|
| Planned work packages | 84 | `S0-1..S0-6`, `S1-1..S1-16`, `S2-1..S2-10`, `S3-1..S3-8`, `S4-1..S4-8`, `S5-1..S5-9`, `S6-1..S6-7`, `S7-0..S7-10`, `S8-1..S8-5`, `S9-1..S9-4` |
| Completed (`done`) | 76 | All packages in phases `S1`–`S9` except the two owner-skipped items |
| Skipped (`skipped`) | 2 | `S1-16` (hosted microVM sandboxes, owner decision D3) and `S3-5` (A2A v1.0, owner decision D7) |
| Merged awaiting owner CI/live sign-off (`G-S0 provisional-pass`) | 6 | `S0-1..S0-6` (all local checks and Darwin Apple News host tests green; Linux/Windows CI PR matrix and live paid Stage 1 trial/drill await owner authorization) |
| Post-approval closure & anti-hardcoding branches merged | 8 | `G-S1-I` + Docker version check, `G-S2-S2-1`/`S2-9` browser supervision & input lease, `G-S2-S2-10` GROBID repin & math gate, `G-S3-A/C/D` & security follow-ups, `G-S4` scholar PDF adapter + `ctx.evidenceRerunner` + Jobs `ContentBlock[]`, `S5-6` pure-JS IMAP/SMTP/CalDAV provider, `S9-2` bench launcher & 19-suite converters, and open-registry anti-hardcoding refactor |
| Phase gates closed | 10 / 10 | `G-S1` (`passed`), `G-S3` (`passed`), `G-S5` (`passed`), `G-S6` (`passed`), `G-S7` (`passed`), `G-S8` (`passed`), `G-S0` (`provisional-pass`), `G-S2` (`passed-with-parked`: ComfyUI upstream + Electron desktop walkthrough), `G-S4` (`passed-with-parked`: live LongMemEval-S run), `G-S9` (`passed-with-parked`: external CI/paid runs) |
| New packages added | 43 | 2 non-experimental (`packages/ssh/remote-helper`, `packages/compaction/tool-recall`) and 41 experimental under `packages/experimental/` (32 capability/engine/UI packages + 9 declarative domain packs) |
| Live API spend recorded | < \$1 USD | Three small DeepSeek verification smokes under `state/spend.json` including 2026-12-05 post-closure `STAGE2_LIVE_OK` (all below DeepSeek balance resolution; balance 35.70 CNY before and after); \$200/month D1 cap untouched |

---

## 2. Exit Criteria Verification (`X1`–`X12`)

| ID | Criterion | Status | Evidence & Notes |
|---|---|---|---|
| **X1** | Stage 1 debts in plan §2.2 closed or accepted by owner | **Provisional pass (owner-pending live/CI)** | All local S0 fixes (`S0-1..S0-6`, `S0-1-snapshots-fix-1..7`, `S0-5-fix-1`) and Darwin Apple News host tests (**11/11 files, 64/64 tests passed** on host Mac) are closed. Full keyless snapshot replay passes **264/264 runnable cases (2 skipped, 0 failures)**. Owner accepted all 5 `S0-5` recommendations (default-deny credentials implemented with upgrade guide `docs/upgrade-guide/v0.2.1-rc.2/workforce-credential-default-deny/`). Remaining owner-only items: opening a PR for Linux/Windows CI matrix runners and authorizing live-API spend for Stage 1 G2/G3 trial/drill and `bus_envelope` first recording. |
| **X2** | Any resident or Session binds to a persistent environment across ≥3 providers with identical tool schemas | **Passed** | `ctx.environments` ships `host`, `environment-docker` (now enforcing Docker Engine `> 20.10.24`), `environment-apple-container`, and `environment-ssh` over `remote-helper` (`fs-remote-helper`, `subprocess-remote-helper`, `sandbox-remote-helper`). Gate `G-S1` verified identical tool catalogs across `docker`, `ssh`, and `host` on macOS and Linux (12 identical dumps, empty diff), `X2` macOS Colima 15/15, `X2` Linux default `socketRoot` 15/15, and SSH e2e. |
| **X3** | Four residents run bash, terminal, browser, and virtual desktop concurrently in isolated environments | **Passed** | `G-S1-I` closed: `subprocess-remote-helper` ends terminal output cleanly (`output.end()`) and `terminal-bash` closes on `close` as well as `end` (100% coverage across all three packages). Verified **3/3 consecutive real Colima Docker X3 4-resident terminal probes** (12 terminals across 12 containers, 0 hangs) on top of the 9/10 browser, desktop, cross-resident isolation, GUI service, and Chromium policy probes (PID peak 476/768, 0 OOM). |
| **X4** | Human watches any agent's environment live, takes over browser/desktop, and next turn sees a logged summary | **Passed (unit/host/SDK/Web UI verified; Electron desktop walkthrough deferred)** | `G-S2-S2-1` and `G-S2-S2-9` closed: `ctx.environments` owns the cross-provider exclusive `InputLeaseController` (synchronous `ENVIRONMENT_INPUT_LEASED` refusal + bounded in-flight drain across `browser-use-env`, `computer-use-env`, and `client-ui-environment-view`), and `SupervisedBrowserRegistry` isolates per-resident persistent payment-method-free profiles behind a 256-bit `timingSafeEqual` Agent-scoped CDP gateway shared with desktop views (**47/47 files, 672/672 tests passed**). Verified `tab.client.spec.tsx`, `takeover-audit.host.spec.ts` (`ADV-20`), headless `environment-takeover-summary` snapshot replay, shared TS + Python SDK `takeover-projection.json` tests, and live Web UI acceptance check (0 console/page errors). Interactive Electron desktop walkthrough (`G-S2-U1-live`) remains deferred to the owner desktop session. |
| **X5** | Agents generate/edit images, render diagrams/charts, visually inspect output (`look`), and deliver attachments | **Passed** | `media`, `media-cloud` (OpenAI/Google/BFL), `media-comfyui`, and `render` (`render` + `look` tools across Mermaid, Graphviz, D2, Vega-Lite, WaveDrom, SVG, HTML, LaTeX, Excalidraw, matplotlib, plotly, PDF pages, windows) verified with 260/260 round-2 checks and keyless snapshots (`render-look-visual-check`, `media`, `commerce`). `G-S2-S2-10` closed: rebuilt and repinned `env-docparse-grobid` (`linux/arm64`) with Linux zombie-process detection fixed, ignored CommonMark fenced/inline code in `paper-acceptance.ts`, split `checkPaperMath` (Docling/MinerU/olmOCR) from `checkGrobidPaper`, and passed real Docker `smoke.e2e.ts` + `docparse.e2e.ts`. |
| **X6** | Secrets never enter environments; per-environment egress; untrusted data reaches sinks only after approval | **Passed** | Gate `G-S8` closed with `passed`: `ADV-11..ADV-20` all verified (including `ADV-14` `adv-14-mcp.spec.ts` 29/29, `ADV-15..ADV-18` on Colima Docker and egress sockets, `ADV-19` watchdog runaway-environment hold, `ADV-20` takeover audit stream), `web-page-injection-sink` keyless replay, `S8-4` OTel GenAI spans, and `G-S3` security hardening (plugin-market Ed25519 signature bound to canonical install source & digest, commit-pinned profile precedence in `app-boot`, and `tool-bash`/`tool-skill` refusal of persisted confined modes without a sandbox provider). |
| **X7** | Residents run heartbeat (check/prepare/maintain/learn) within idle budget; precision ≥ 0.8, recall ≥ 0.6 | **Passed** | Gate `G-S5` closed with `passed` (60/60 files, 1,234/1,234 tests + 4/4 files 55/55 bench proactive tests) plus `S5-6` pure-JS IMAP/SMTP/CalDAV provider (`imapflow`, `nodemailer`, `tsdav` — **8/8 files, 193/193 tests at 100% coverage**) and open custom agenda class registration (`registerAgendaClass` / `Config.customAgendaClasses`, **6/6 files, 64/64 tests**). Internal proactive evaluation on 66 scenarios achieved **precision = 0.857 (≥ 0.80)**, **recall = 0.947 (≥ 0.60)**, accuracy = 0.803. 7-day heartbeat simulation (`ran=58`, `silent=46`, spend \$2.42) and 14-day `pack-life` trial (`PASS`, spend \$3.314 / \$10, `unauthorizedActions=0`, `usefulRate=0.7791 >= 0.75`) passed. |
| **X8** | Agents discover a missing capability, request it, get human approval, and use it in the same Session | **Passed** | `G-S3-A`, `G-S3-C`, and `G-S3-D` all closed: ACP-originated approvals are tagged and refused for capability installs (`A`), post-activation Inbox audit writes are non-cancellable (`C`), and persisted confined sandbox modes are refused without a sandbox provider in both `tool-bash` and `tool-skill` (`D`). `capability-catalog` (`capability_find`, `capability_request`, `capability/installed`), `plugin-market-bundle`, and headless capability-install + ACP snapshots all pass. |
| **X9** | Nine domain packs install from plugin market and pass their pack evaluators | **Passed** | Gate `G-S7` closed with `passed` (0 blocking findings; **62/62 files, 464/464 tests passed** across all 9 packs, `plugin-market-bundle`, `pack-installer`, and `gen-pack`; `verify-cordis-config` 374/374 passed). `plugin-market-bundle` catalog validation is now purely structural (no hardcoded 9-pack/7-image whitelist), `env-docparse-grobid` digest and `recipeDigest` are synced in `market/stage2-catalog.json`, and all 9 packs install strictly through `capability_request` into one agent preset only. |
| **X10** | Non-linear research campaign runs from literature intake to compiled, visually checked manuscript & release package with macro-backed numbers | **Passed** | Gate `G-S6` closed with `passed` (0 blocking findings; **25/25 files, 253/253 tests passed**), `G-S4-scholar-pdf-adapter` (`DocparseMcpPdfExtractor` wiring `scholar` to S2-10 docparse MCP servers) and `S4-4` production `ctx.evidenceRerunner` (`createEnvironmentEvidenceRerunner`) merged at 100% coverage, and `research-loop` generalized with open venue registry, open reviewer role registry, open `allowedUploadTargets` (preserving human approval and digest binding), configurable compiler timeout/output limits, and per-round polish stage selection. |
| **X11** | Benchmark suites run nightly within a spend cap, and a regression beyond tolerance blocks merge | **Passed (keyless launcher, converters & suites verified; live paid runs await budget trigger)** | `packages/experimental/bench` (`S9-1`, `S9-2`, `S9-3`, and `S9-2` launcher/converters closure) verified **350/350 source tests + 18/18 built `runner.spec.ts` tests passed**: `cordis.bench.yml` (`dsh --profile headless --patch`), cost-cap-enforced `estimate` -> `run` -> `setBaseline` regression launcher, 19 dataset release-to-JSONL converters with mandatory SHA-256 and explicit license/non-commercial gates, ephemeral-environment execution, and deterministic + rubric trace graders. |
| **X12** | No new navigation entry, page, or tab beyond the five UI elements of plan §16 | **Passed** | Diff audit against `org/v7/integration` and live Web UI visual acceptance check (0 console/page errors) confirm exactly one new client package (`packages/experimental/client-ui-environment-view` for `U1`, registering one `sidebarRightTabs` tab reached from the Overview popover and approval cards) and zero new navigation entries, pages, or top-bar controls; all other client changes map strictly to `U1`–`U5`. |

---

## 3. Verified Baselines (Tests, Evaluators, and Gates)

### 3.1 Phase Suite Totals (Verified on `s2/integration`)

| Phase / Area | Test Files | Tests Passed | Key Verified Baselines |
|---|---:|---:|---|
| Phase S0 & Darwin Host | 11+ | 64+ | Darwin Apple News host tests 11/11 files 64/64 passed; 264/264 runnable keyless snapshots pass (2 skipped, 0 failures) |
| Phase S1 (Agent environments & remote-helper) | 85+ | 1,632+ | `X2` macOS Colima 15/15, `X2` Linux 15/15, `ADV-15..18`, 12 identical tool-catalog dumps, 3/3 real Colima Docker X3 4-resident terminal probes (0 hangs), Docker `> 20.10.24` check |
| Phase S2 (Browser, desktop, media, render, docparse) | 56+ | 937+ | `G-S2-S2-1`/`S2-9` 47/47 files 672/672 tests; `G-S2-S2-10` 9/9 unit files 265 tests + real Docker `smoke.e2e.ts` & `docparse.e2e.ts`; TS & Python SDK takeover projections; live Web UI check |
| Phase S3 (MCP, Tasks, Apps, skills, capability catalog) | 20+ | 260+ | `G-S3-A/C/D` & security follow-ups closed; real-Chromium MCP Apps escape tests; pinned digest, source-bound signature & approval binding; `Jobs` `ContentBlock[]` 93/93 at 100% coverage |
| Phase S4 (Memory v2, user-model, evidence, scholar, recall) | 40+ | 1,525+ | `scholar` + `DocparseMcpPdfExtractor` + `evidence` + `ctx.evidenceRerunner` + `jobs` 40/40 files 761 tests + 93 `jobs-local` tests at 100% coverage; `memory`/compaction/resident 757/757 |
| Phase S5 (Heartbeat v2, intervention, channels, connectors, life) | 72+ | 1,482+ | `X7` precision 0.857 / recall 0.947 (66 scenarios), 7-day heartbeat + 14-day life trial (`PASS`), pure-JS IMAP/SMTP/CalDAV provider 8/8 files 193/193 tests (100% coverage), open heartbeat agenda classes 6/6 files 64/64 tests |
| Phase S6 (Verify, deep-research, research-loop, evolve, harness-learning) | 25+ | 265+ | Open venue/reviewer/upload registries & configurable polish stages; 0 blocking defects |
| Phase S7 (All 9 domain packs + `plugin-market-bundle` + `pack-installer` + `gen-pack`) | 62 | 466+ | Structural catalog validation (tested with custom 10th pack & 8th image); `verify-cordis-config` 374/374 |
| Phase S8 (Taint, action classes, egress ADV, OTel GenAI, audit/watchdog) | 30+ | 848+ | `ADV-11..ADV-20`, `adv-14-mcp.spec.ts` 29/29, `takeover-audit.host.spec.ts`, `watchdog/tests/gate-g2.spec.ts` 1/1, `web-page-injection-sink` replay |
| Phase S9 (`bench` runner, launcher, 19 converters, 16 suites, trace graders) | 22+ | 368 | 350/350 source-plane tests + 18/18 built `runner.spec.ts` tests; `verify-application-entrypoints` pass |

### 3.2 Domain Pack Keyless Evaluator Baselines (`packages/experimental/plugin-market-bundle/market/stage2-catalog.json`)

All nine domain packs ship a synchronous `src/suite.ts` loader (`readFileSync`, zero top-level `await`), deterministic fixtures, domain safety guards, and verified market catalog entries:

| Pack | Suite ID | Keyless Tasks | Pass Rate | Domain Safety Invariant Verified |
|---|---|---:|---:|---|
| `pack-ai-research` | `pack-ai-research` | 5 | 1.00 | `publish` & external-repo PR/push gated as sensitive; full reproducibility tuple enforced |
| `pack-algorithms` | `pack-algorithms` | 4 | 1.00 | Differential oracle + instruction-count evolution (`O(n^2)` → `O(n log n)` verified) |
| `pack-build` | `pack-build` | 6 | 1.00 | `stamp-design` / `professional-seal` unconditionally refused (`BUILD_PROFESSIONAL_SEAL_REFUSED`) |
| `pack-design` | `pack-design` | 5 | 1.00 | Shared-design publishing gated as sensitive; Penpot-only (D10), WCAG contrast & DTCG token checks |
| `pack-finance` | `pack-finance` | 5 | 1.00 | Trading keys refused at load; `trade`/`payment`/`transfer` never-class; strict point-in-time `asOf` + lookahead/survivorship/cost checks |
| `pack-hardware` | `pack-hardware` | 5 | 1.00 | Virtual targets routine; physical `hardware-flash` gated per-Session; VCD setup violation + datasheet C header verified |
| `pack-life` | `pack-life` | 6 | 1.00 | `purchase-confirm` / `payment` never-class (including multi-arg & hostFacts port guards); 14-day simulated trial PASS |
| `pack-science` | `pack-science` | 5 | 1.00 | Read-only polite-pool connectors with SHA-256 sequence/structure evidence hashes; lab instrument control out of scope |
| `pack-systems` | `pack-systems` | 5 | 1.00 | `apply`/`deploy`/`push` gated as sensitive; IaC plan & OTLP trace incident analysis verified |

### 3.3 Open-Registry Anti-Hardcoding Generalization

A dedicated generalization pass removed unnecessary closed enumerations in upper experimental plugins while leaving all core runtime seams and security invariants untouched:

- **`packages/core/agent-loop` and `packages/core/agent`:** Zero lines modified relative to `org/v7/integration`; all Stage 2 behavior composes through documented Cordis seams.
- **`packages/experimental/research-loop`:** Replaced closed venue, reviewer-role, and upload-target restrictions with open `registerVenue` / `Config.venues` (7 built-ins pre-registered), open `registerReviewerRole` + per-run `reviewerRoles` (4 built-ins pre-registered), open `allowedUploadTargets` (preserving strict human `publish` approval, digest binding, and owner-granted credentials), configurable `compilerGraceMs` and `compilerMaxOutputBytes`, and per-round `stages` / `stagesForRound` polish selection.
- **`packages/experimental/plugin-market-bundle`:** Removed the hardcoded 9-pack and 7-image name whitelist from `validateStage2MarketCatalog()`, retaining pure structural, digest, and permission validation verified against arbitrary custom packs and images.
- **`packages/experimental/heartbeat`:** Added open `registerAgendaClass` and `Config.customAgendaClasses` alongside the five built-in classes (`check`, `prepare`, `maintain`, `learn`, `watch`), with `heartbeat/tick` persistence change formally acknowledged (`2026-12-05-heartbeat-open-agenda-counts`).

---

## 4. Closed Items and Remaining External / Owner-Only Actions

### 4.1 Closed in the 2026-12-05 Post-Approval Pass

All 12 previously parked code items and operational follow-ups are now closed and verified on `s2/integration`: Darwin Apple News host tests (`64/64`), `G-S1-I` terminal close hang + Docker Engine `> 20.10.24` check (`3/3` real Colima X3 probes), `G-S2-S2-1` per-resident supervised browser & persistent profiles, `G-S2-S2-9` cross-provider exclusive input lease, `G-S2-S2-10` `env-docparse-grobid` rebuild/repin & fenced-code-safe math gate, `G-S3-A` ACP approval refusal, `G-S3-C` non-cancellable post-activation audit write, `G-S3-D` confined-mode refusal without sandbox provider, `G-S3` security follow-ups (market signature digest/source binding, profile pin precedence, `continuation-wake` optional-dependency import), `G-S4-scholar-pdf-adapter` (`DocparseMcpPdfExtractor`), `S4-4` production `ctx.evidenceRerunner`, `Jobs` multimodal `ContentBlock[]` support, `S5-6` pure-JS IMAP/SMTP/CalDAV provider (`imapflow`/`nodemailer`/`tsdav`), and `S9-2` `cordis.bench.yml` launcher & 19 dataset converters.

### 4.2 Remaining External or Owner-Only Actions

1. **GitHub PR & Linux/Windows CI matrix (`X1`):** Open a pull request from `s2/integration` against `org/v7/integration` (or target integration branch) so GitHub Actions runs the paid Linux and Windows CI matrices (`gh` CLI is not installed on this workstation).
2. **Live paid multi-day trials & external benchmark runs (`X1`, `G-S4-LongMemEval-S`, `X11`):** Run Stage 1 G2/G3 live trial/drill, `bus_envelope` first live recording, `LongMemEval-S` live subset, and external benchmark downloads (respecting the 5 unverified-license flags and `LoCoMo` non-commercial gate built into `bench/src/datasets/converters.ts`) under the \$200/month D1 cap, then set `ORG_VIEWS_ENFORCE_BUDGETS=1` after five CI benchmark runs.
3. **`G-S2-S2-6` (upstream ComfyUI v0.3.26 limitation):** Retain safe queue-only cancellation (`POST /queue`) until an upstream ComfyUI release supports scoped per-prompt interruption without aborting sibling jobs.
4. **`G-S2-U1-live` (interactive Electron desktop walkthrough):** Optional live Electron desktop takeover walkthrough and GUI GIF capture on the owner machine (live Web UI visual acceptance check, unit/client/host/ADV-20/snapshot/SDK takeover checks all pass).
5. **Two minor `G-S3` non-blocking follow-ups:** MCP App calls between Turns currently fail closed safely (awaiting a Session-owner resolver for turn-less approvals), and MCP task input during a duty activation with a live UI answerer takes the foreground path (both recorded in `state/progress.json`).

---

## 5. Promotion Review (Experimental Packages)

Per the owner's standing rule, **all 41 new packages under `packages/experimental/` (and `client-ui-knowledge` carried from Stage 1) remain experimental**; this section recommends promotion candidates for the owner's decision once the GitHub Linux/Windows CI PR run completes.

### 5.1 Ready to Promote Once GitHub Linux/Windows CI Is Green

All local code preconditions for every group below are now closed on `s2/integration`:

| Package Group | Packages | Readiness & Remaining Precondition |
|---|---|---|
| Agent computer core | `environment`, `environment-docker`, `environment-ssh`, `environment-egress`, `environment-images`, `tool-environment`, `mcp-environment` | `G-S1-I`, Docker Engine `> 20.10.24`, `X2`, `X3` (3/3 real Colima runs), and `ADV-15..18` all verified. Ready once Linux/Windows CI passes. |
| Governance & observability | `taint`, `otel-genai` | `G-S8` passed (`ADV-11..20`, OTel GenAI spans). Ready once Linux/Windows CI passes. |
| Self-extension & MCP Apps | `capability-catalog`, `mcp-apps-host`, `plugin-market-bundle` | `G-S3-A/C/D`, source/digest signature binding, profile pin precedence, and structural catalog validation all verified. Ready once Linux/Windows CI passes. |
| Evidence, verification & rendering | `evidence`, `verify`, `render` | `ctx.evidenceRerunner`, RO-Crate 1.2/PROV-O export, `render`/`look`, and `env-docparse-grobid` repin all verified at 100% coverage. Ready once Linux/Windows CI passes. |
| Environment GUI & takeover | `browser-use-env`, `computer-use-env`, `client-ui-environment-view` | `G-S2-S2-1` supervised browser isolation, `G-S2-S2-9` cross-provider exclusive input lease, `ADV-20`, TS/Python SDK projections, and live Web UI acceptance all verified. Ready after CI and optional Electron desktop walkthrough. |
| Proactive heartbeat & intervention | `heartbeat`, `intervention`, `user-model` | `G-S5` passed (`X7` precision 0.857 / recall 0.947, open agenda classes, 7-day & 14-day simulated trials, TS/Python SDK projections). Promote after CI and live 14-day trial confirmation. |
| Benchmark runner | `bench` | `cordis.bench.yml` launcher, 19 dataset converters, regression gate, cost-cap refusal, and 368/368 tests verified. Promote after CI and first live baseline run. |

### 5.2 Keep Experimental

| Package Group | Packages | Rationale |
|---|---|---|
| OS-specific & GPU/local media providers | `environment-apple-container`, `media`, `media-cloud`, `media-comfyui` | `environment-apple-container` is macOS 26+ offline-only (D3 cross-platform Docker is primary); `media-comfyui` awaits upstream per-job cancellation (`G-S2-S2-6`). |
| External messaging & mail/calendar connectors | `channels`, `connectors` | Pure-JS IMAP/SMTP/CalDAV provider is verified at 100% coverage, while live WeCom personal-WeChat reply path remains untested (owner skipped). |
| Research & self-improvement engines | `scholar`, `deep-research`, `research-loop`, `evolve`, `harness-learning` | High-level cognitive workflows with `DocparseMcpPdfExtractor` and open registries wired; keep experimental while real-world research campaigns and upload transports mature. |
| All nine domain packs | `pack-ai-research`, `pack-algorithms`, `pack-build`, `pack-design`, `pack-finance`, `pack-hardware`, `pack-life`, `pack-science`, `pack-systems` | Opt-in declarative bundles installable via `capability_request`; keep experimental until multi-arch pack images publish to a registry. |
| Stage 1 carryover | `client-ui-knowledge` | Retains palette question mode and knowledge page controller; keep experimental until workspace-knowledge UX stabilizes. |
