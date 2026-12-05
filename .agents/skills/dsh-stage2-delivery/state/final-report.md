# Cantilune Stage 2 Exit Report

Status: Stage 2 complete on `s2/integration` (2026-12-05). Base branch: `org/v7/integration`.

This report closes work package `S9-4` and Gate `G-S9`. It summarizes delivery across all 84 planned Stage 2 work packages, maps every exit criterion (`X1`–`X12`) to verified evidence, records benchmark and domain-pack evaluator baselines, lists every parked item and open risk awaiting owner action, and provides the Stage 2 package promotion review. Per the owner's standing decision, every new Stage 2 package under `packages/experimental/` stays experimental until the owner explicitly promotes it.

---

## 1. Delivery Scoreboard

| Metric | Count | Details |
|---|---:|---|
| Planned work packages | 84 | `S0-1..S0-6`, `S1-1..S1-16`, `S2-1..S2-10`, `S3-1..S3-8`, `S4-1..S4-8`, `S5-1..S5-9`, `S6-1..S6-7`, `S7-0..S7-10`, `S8-1..S8-5`, `S9-1..S9-4` |
| Completed (`done`) | 76 | All packages in phases `S1`–`S9` except the two owner-skipped items |
| Skipped (`skipped`) | 2 | `S1-16` (hosted microVM sandboxes, owner decision D3) and `S3-5` (A2A v1.0, owner decision D7) |
| Merged awaiting owner sign-off (`G-S0 provisional-pass`) | 6 | `S0-1..S0-6` (all local checks green; CI PR matrix and live paid Stage 1 trial/drill await owner authorization) |
| Phase gates closed | 10 / 10 | `G-S0` (`provisional-pass`), `G-S1` (`passed-with-parked`), `G-S2` (`passed-with-parked`), `G-S3` (`passed-with-parked`), `G-S4` (`passed-with-parked`), `G-S5` (`passed`), `G-S6` (`passed`), `G-S7` (`passed`), `G-S8` (`passed`), `G-S9` (`passed-with-parked`) |
| New packages added | 43 | 2 non-experimental (`packages/ssh/remote-helper`, `packages/compaction/tool-recall`) and 41 experimental under `packages/experimental/` (32 capability/engine/UI packages + 9 declarative domain packs) |
| Live API spend recorded | < \$1 USD | Two small DeepSeek verification smokes under `state/spend.json` (both below DeepSeek balance resolution, starting balance 35.81 CNY); \$200/month D1 cap untouched |

---

## 2. Exit Criteria Verification (`X1`–`X12`)

| ID | Criterion | Status | Evidence & Notes |
|---|---|---|---|
| **X1** | Stage 1 debts in plan §2.2 closed or accepted by owner | **Provisional pass (owner-pending live/CI)** | All local S0 fixes (`S0-1..S0-6`, `S0-1-snapshots-fix-1..7`, `S0-5-fix-1`) merged. Keyless snapshot replay reached 254 passed / 0 failed / 2 skipped after `S0-1-snapshots-fix-7`; owner accepted all 5 `S0-5` recommendations (default-deny credentials implemented with upgrade guide `docs/upgrade-guide/v0.2.1-rc.2/workforce-credential-default-deny/`). Remaining owner-pending items: opening a PR for Linux/Windows CI matrix runners and authorizing live-API spend for Stage 1 G2/G3 trial/drill and `bus_envelope` first recording. |
| **X2** | Any resident or Session binds to a persistent environment across ≥3 providers with identical tool schemas | **Passed** | `ctx.environments` ships `host`, `environment-docker`, `environment-apple-container`, and `environment-ssh` over `remote-helper` (`fs-remote-helper`, `subprocess-remote-helper`, `sandbox-remote-helper`). Gate `G-S1` verified identical tool catalogs across `docker`, `ssh`, and `host` on macOS and Linux (12 identical dumps, empty diff), `X2` macOS Colima 15/15, `X2` Linux default `socketRoot` 15/15, and SSH e2e. |
| **X3** | Four residents run bash, terminal, browser, and virtual desktop concurrently in isolated environments | **Passed with parked item** | `G-S1` round 5 verified 9/10 four-resident isolation probes across three consecutive runs (browser, desktop, cross-resident isolation, GUI services, Chromium policy, PID peak 476/768, 0 OOM). Finding `G-S1-I` (`terminal_close` hang in remote-helper `terminate()` destroying output without `end`) is root-caused and parked in `state/decisions.md`. |
| **X4** | Human watches any agent's environment live, takes over browser/desktop, and next turn sees a logged summary | **Passed with parked live walkthrough** | `client-ui-environment-view` (`U1`), `browser-use-env`, and `computer-use-env` implement live viewing, takeover, and `environment/takeover` (`started`/`returned`) summaries. Verified via `tab.client.spec.tsx`, `takeover-audit.host.spec.ts` (`ADV-20`), headless `environment-takeover-summary` snapshot replay, and shared TypeScript + Python SDK `takeover-projection.json` tests. Interactive Electron desktop GUI walkthrough/GIF (`G-S2-U1-live`) is deferred to the owner host GUI session. |
| **X5** | Agents generate/edit images, render diagrams/charts, visually inspect output (`look`), and deliver attachments | **Passed** | `media`, `media-cloud` (OpenAI/Google/BFL), `media-comfyui`, and `render` (`render` + `look` tools across Mermaid, Graphviz, D2, Vega-Lite, WaveDrom, SVG, HTML, LaTeX, Excalidraw, matplotlib, plotly, PDF pages, windows) verified with 260/260 round-2 checks and keyless snapshots (`render-look-visual-check`, `media`, `commerce`). |
| **X6** | Secrets never enter environments; per-environment egress; untrusted data reaches sinks only after approval | **Passed** | Gate `G-S8` closed with `passed`: `ADV-11..ADV-20` all verified (including `ADV-14` `adv-14-mcp.spec.ts` 29/29 with between-turns check, `ADV-15..ADV-18` on Colima Docker and egress sockets, `ADV-19` watchdog runaway-environment hold, `ADV-20` takeover audit stream), `web-page-injection-sink` keyless replay, and `S8-4` OTel GenAI spans. |
| **X7** | Residents run heartbeat (check/prepare/maintain/learn) within idle budget; precision ≥ 0.8, recall ≥ 0.6 | **Passed** | Gate `G-S5` closed with `passed` (60/60 files, 1,234/1,234 tests + 4/4 files 55/55 bench proactive tests). Internal proactive evaluation on 66 scenarios achieved **precision = 0.857 (≥ 0.80)**, **recall = 0.947 (≥ 0.60)**, accuracy = 0.803. 7-day heartbeat simulation (`ran=58`, `silent=46`, spend \$2.42) and 14-day `pack-life` trial (`PASS`, spend \$3.314 / \$10, `unauthorizedActions=0`, `usefulRate=0.7791 >= 0.75`) passed; `heartbeat-tick`, `notify-tool`, and `commerce-staging-handoff` snapshots plus TS and Python SDK `heartbeat/tick` projections pass. |
| **X8** | Agents discover a missing capability, request it, get human approval, and use it in the same Session | **Passed with parked items** | `capability-catalog` (`capability_find`, `capability_request`, `capability/installed`) and `plugin-market-bundle` verified end-to-end with pinned digests, fresh human approval binding, and single-agent preset isolation across all 9 packs (`169/169` capability-catalog tests, `48/48` S7-8 tests at 100% coverage, headless capability-install snapshots). Three narrow `G-S3` edge items (`G-S3-A`, `G-S3-C`, `G-S3-D`) are parked in `state/decisions.md`. |
| **X9** | Nine domain packs install from plugin market and pass their pack evaluators | **Passed** | Gate `G-S7` closed with `passed` (0 blocking findings; **62/62 files, 464/464 tests passed** across all 9 packs, `plugin-market-bundle`, `pack-installer`, and `gen-pack`; `verify-cordis-config` 373/373 passed). `market/stage2-catalog.json` lists all 9 domain packs and 7 environment images with publisher, version, pinned sha256 digest, permissions, and evaluator results; all 9 packs install strictly through `capability_request` into one agent preset only. |
| **X10** | Non-linear research campaign runs from literature intake to compiled, visually checked manuscript & release package with macro-backed numbers | **Passed** | Gate `G-S6` closed with `passed` (0 blocking findings; **25/25 files, 253/253 tests passed** across `verify`, `deep-research`, `research-loop`, `evolve`, `harness-learning`). Verified non-linear operators (`pivotFraming`, `spawnAblationFromManuscript`, `targetedLiteratureProbe`, `retract`), `frame.asOf` cutoff hooks (zero new Session event types), `generated/*.tex` claim-linked macros (`ClaimId`/`RunId`), 7 venue skills, compile + `latex-compile-log` + `latex-claim-consistency` + `render(pdf-page)` + `look` + 4-reviewer polish loop, clean arXiv/repro/RO-Crate 1.2 + PROV-O packaging, and approval/credential-gated uploads. |
| **X11** | Benchmark suites run nightly within a spend cap, and a regression beyond tolerance blocks merge | **Passed (runner & suites keyless); live nightly launcher deferred** | `packages/experimental/bench` (`S9-1`, `S9-2`, `S9-3`) verified **19/19 files, 313/313 tests passed**: ephemeral-environment execution, `bench_run`/`bench_result` persistence, JSON export, regression tolerance gate flagging seeded drops, D1 cost-cap refusal on over-budget estimates, 16 benchmark suite subpath modules with fixture loaders/graders, and deterministic + rubric trace graders. Follow-up noted in `followups.md`: adding a dedicated `dsh` profile/CLI launcher, dataset converters, and owner license confirmation before first live paid benchmark run under the \$80/month benchmark sub-cap. |
| **X12** | No new navigation entry, page, or tab beyond the five UI elements of plan §16 | **Passed** | Diff audit against `org/v7/integration` confirms exactly one new client package (`packages/experimental/client-ui-environment-view` for `U1`, registering one `sidebarRightTabs` tab reached from the Overview popover and approval cards) and zero new navigation entries, pages, or top-bar controls; all other client changes map strictly to `U1`–`U5` (`client-ui-session-workbench`, `mcp-apps-host`, `client-ui-customize`, `ui-approval`/`client-ui-comms`/`client-ui-home-inbox`, `ui-deliverables`/`ui-attachment`). |

---

## 3. Verified Baselines (Tests, Evaluators, and Gates)

### 3.1 Phase Suite Totals (Keyless Verification on `s2/integration`)

| Phase / Area | Test Files | Tests Passed | Key Verified Baselines |
|---|---:|---:|---|
| Phase S1 (Agent environments & remote-helper) | 78+ | 1,113+ | `X2` macOS Colima 15/15, `X2` Linux 15/15, `ADV-15..18`, 12 identical tool-catalog dumps, PID peak 476/768 |
| Phase S2 (Browser, desktop, media, render, docparse) | 30+ | 260+ | Round-2 check 0 regressions; `render-look-visual-check`, `media`, `commerce`, `environment-takeover-summary` snapshots; TS & Python SDK takeover projections |
| Phase S3 (MCP, Tasks, Apps, skills, capability catalog) | 14+ | 169+ | Real-Chromium MCP Apps escape tests, pinned digest & approval binding, `capability_find`/`capability_request` snapshots |
| Phase S4 (Memory v2, user-model, evidence, scholar, recall) | 40+ | 1,432+ | `evidence` 251/251 (RO-Crate 1.2 / PROV-O / BibTeX / CSL), `scholar` 424/424 at 100% coverage, `memory`/compaction/resident 757/757 |
| Phase S5 (Heartbeat v2, intervention, channels, connectors, life) | 64 | 1,289 | `X7` precision 0.857 / recall 0.947 (66 scenarios), 7-day heartbeat + 14-day life trial (`PASS`), TS & Python SDK `heartbeat/tick` projections |
| Phase S6 (Verify, deep-research, research-loop, evolve, harness-learning) | 25 | 253 | `verify` 9/145, `deep-research` 4/29, `research-loop` 5/20, `evolve` 3/24, `harness-learning` 4/35; 0 blocking defects |
| Phase S7 (All 9 domain packs + `plugin-market-bundle` + `pack-installer` + `gen-pack`) | 62 | 464 | `pack-ai-research` 17, `pack-algorithms` 15, `pack-build` 21, `pack-design` 17, `pack-finance` 17, `pack-hardware` 17, `pack-life` 268, `pack-science` 17, `pack-systems` 19, `plugin-market-bundle` 35, `pack-installer` 13, `gen-pack` 8; `verify-cordis-config` 373/373 |
| Phase S8 (Taint, action classes, egress ADV, OTel GenAI, audit/watchdog) | 30+ | 848+ | `ADV-11..ADV-20`, `adv-14-mcp.spec.ts` 29/29, `takeover-audit.host.spec.ts`, `web-page-injection-sink` replay |
| Phase S9 (`bench` runner, 16 suites, trace graders) | 19 | 313 | Runner, regression gate, cost-cap refusal, all 16 benchmark suite loaders/graders, deterministic + rubric trace graders |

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

---

## 4. Parked Items, Owner Decisions, and Open Risks

Full decision rationale and evidence paths live in [decisions.md](decisions.md) and `s2-handoff-kit/followups.md`. Summary for owner action:

1. **G-S0 owner-pending items (`X1`):** Open a PR when ready to run Linux/Windows GitHub CI runners; authorize live-API spend under the \$200/month D1 cap for Stage 1 G2/G3 trial/drill, `bus_envelope` first recording, and `ORG_VIEWS_ENFORCE_BUDGETS=1` after five CI benchmark runs; run the 3 darwin-only Apple News cache tests outside the sandbox on the owner Mac.
2. **`G-S1-I` (terminal close hang):** `terminal_close` in remote/Docker environments can hang because `subprocess-remote-helper` `terminate()` destroys output without emitting `end` while `terminal-bash` waits for `end`. Recommended fix: end output cleanly in `terminate()` and treat `close` as stream end in `session.ts`, then rerun the X3 terminal probe.
3. **`G-S2-S2-1` (multi-resident browser supervision & persistent profiles):** Introduce an environment-local supervised browser service per resident with owner-scoped persistent isolated profiles (no stored payment methods), exposing only the authenticated gateway and sharing Chromium with desktop views.
4. **`G-S2-S2-9` (cross-provider exclusive input lease):** Have `Environment` own the exclusive input lease so every GUI/browser/desktop provider rechecks it at dispatch and drains in-flight actions before granting human takeover input.
5. **`G-S2-S2-6` (ComfyUI running-workflow cancellation):** Retain safe queue-only cancellation (`POST /queue`) until a ComfyUI release supports scoped per-prompt interruption without aborting sibling jobs.
6. **`G-S2-S2-10` (`env-docparse-grobid` repin & math gate):** Rebuild and repin `env-docparse-grobid` on the next image refresh, ignore fenced code blocks in `paper-acceptance.ts`, and keep math acceptance on MinerU/Docling while documenting GROBID as metadata/citation-first.
7. **`G-S2-U1-live` (interactive Electron desktop walkthrough):** Run the live Electron desktop takeover walkthrough and record a GUI GIF on the owner machine during desktop acceptance.
8. **`G-S3-A`, `G-S3-C`, `G-S3-D` (capability install & unconfined skill_script edge cases):** Refuse ACP-originated auto-approvals for capability installs (`A`), treat post-activation inbox audit writes as non-cancellable (`C`), and refuse persisted confined modes in both `tool-bash` and `tool-skill` when no sandbox service is mounted (`D`).
9. **`G-S4-LongMemEval-S` & `G-S4-scholar-pdf-adapter`:** Run live `LongMemEval-S` subset under the D1 benchmark budget; wire a Host-side `PdfExtractor` adapter from `scholar` into S2-10's environment-local document-parse MCP servers.
10. **Operational follow-ups (`followups.md` & `progress.json`):**
    - `S4-4`: mount a production `ctx.evidenceRerunner` provider (currently `evidence_verify` fails closed with `EVIDENCE_VERIFY_UNAVAILABLE` for experiment-run sources until environment branch/rerun is wired).
    - `S5-6`: add pure-JS IMAP/SMTP/CalDAV provider package (`imapflow`, `nodemailer`, `tsdav`) per cross-platform decision.
    - `S9-2`: add a dedicated `dsh` profile/CLI launcher for `ctx.bench.run`, dataset release-to-JSONL converters, and confirm dataset licenses (5 marked unverified; `LoCoMo` is non-commercial) before downloading external datasets.
    - `S1-4` / `S3` minor follow-ups: document minimum Docker Engine version (> 20.10.24 for internal-network no-default-route), extend `JobOutcome`/`JobRead` to carry `ContentBlock[]` for MCP task image results, bind plugin-market signatures to install source & digest before raising publisher trust, resolve profile plugin pins ahead of application installs, and address `continuation-wake.ts` module-scope optional-dependency import.

---

## 5. Promotion Review (Experimental Packages)

Per the owner's standing rule, **all 41 new packages under `packages/experimental/` (and `client-ui-knowledge` carried from Stage 1) remain experimental**; this section only recommends promotion candidates for the owner's decision.

### 5.1 Strong Candidates to Promote (after CI matrix green and named parked fixes land)

| Package Group | Packages | Readiness & Precondition |
|---|---|---|
| Agent computer core | `environment`, `environment-docker`, `environment-ssh`, `environment-egress`, `environment-images`, `tool-environment`, `mcp-environment` | Core runtime seam verified across macOS & Linux (`X2`, `ADV-15..18`, 12 identical tool catalogs). Promote once `G-S1-I` (terminal close) and Linux/Windows CI pass. |
| Governance & observability | `taint`, `otel-genai` | `G-S8` passed with 0 open blocking items (`ADV-11..20`, OTel GenAI spans). Ready for promotion after CI matrix verification. |
| Self-extension & MCP Apps | `capability-catalog`, `mcp-apps-host`, `plugin-market-bundle` | Core discovery, approval-gated single-agent install (`X8`, `X9`), and sandboxed MCP Apps host verified. Promote once `G-S3-A/C` land. |
| Evidence, verification & rendering | `evidence`, `verify`, `render` | Deterministic verification, claim/reproducibility ledger, RO-Crate 1.2/PROV-O export, and `render`/`look` visual self-checking are self-contained and tested at 100% coverage. |
| Proactive heartbeat & intervention | `heartbeat`, `intervention`, `user-model` | `G-S5` passed (`X7` precision 0.857 / recall 0.947, 7-day & 14-day simulated trials, TS/Python SDK projections). Promote after live 14-day trial confirmation. |
| Benchmark runner | `bench` | `19/19` files `313/313` tests pass. Promote once CLI launcher and initial live baselines run. |

### 5.2 Keep Experimental

| Package Group | Packages | Rationale |
|---|---|---|
| OS-specific & GPU/local media providers | `environment-apple-container`, `media`, `media-cloud`, `media-comfyui` | `environment-apple-container` is macOS 26+ offline-only (D3 cross-platform Docker is primary); `media-comfyui` awaits upstream per-job cancellation (`G-S2-S2-6`). |
| Environment GUI & takeover | `browser-use-env`, `computer-use-env`, `client-ui-environment-view` | Keep experimental until `G-S2-S2-1` (supervised per-resident browser), `G-S2-S2-9` (exclusive input lease), and `G-S2-U1-live` Electron walkthrough close. |
| External messaging & mail/calendar connectors | `channels`, `connectors` | Live WeCom personal-WeChat reply path is untested (owner skipped); IMAP/SMTP/CalDAV live transport package is deferred post-S5. |
| Research & self-improvement engines | `scholar`, `deep-research`, `research-loop`, `evolve`, `harness-learning` | High-level cognitive workflows; keep experimental while real-world research campaigns, Host `PdfExtractor` wiring (`G-S4-scholar-pdf-adapter`), and upload transports mature. |
| All nine domain packs | `pack-ai-research`, `pack-algorithms`, `pack-build`, `pack-design`, `pack-finance`, `pack-hardware`, `pack-life`, `pack-science`, `pack-systems` | Domain packs are opt-in declarative bundles with placeholder image pins until registry builds publish multi-arch pack images; keep experimental and installable via `capability_request`. |
| Stage 1 carryover | `client-ui-knowledge` | Retains palette question mode and knowledge page controller; keep experimental until workspace-knowledge UX stabilizes. |
