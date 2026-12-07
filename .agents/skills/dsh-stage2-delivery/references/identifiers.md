# Settled identifiers

These names were settled with the plan on 2026-12-03. Use them exactly; changing one is a design decision that parks the work package. Storage domain and table names are snake_case (`^[a-z][a-z0-9_]*$`, enforced by `defineDomain`), and storage transactions never span domains. Experimental packages are published as `@moonweaveai/cantilune-experimental-<name>` under `packages/experimental/<name>`; `remote-helper` and the three renamed providers are non-experimental packages under `packages/ssh/`.

## Packages and services

| Package | Service key | Storage domains | Lane |
|---|---|---|---|
| `remote-helper` (`@moonweaveai/cantilune-remote-helper`, `packages/ssh/remote-helper`) | `ctx.remoteHelper` (connection factory, transport registry) | — | B |
| `fs-remote-helper`, `subprocess-remote-helper`, `sandbox-remote-helper` (renamed from `fs-ssh`, `subprocess-ssh`, `sandbox-ssh`) | provide `ctx.fs`, `ctx.subprocess`, `ctx.sandbox` | — | B |
| `environment` | `ctx.environments` | `environment` (tables `environments`, `environment_leases`, `environment_snapshots`) | B |
| `environment-docker` | provider of `ctx.environments` | — | B |
| `environment-apple-container` | provider of `ctx.environments` | — | B |
| `environment-ssh` | provider of `ctx.environments` | — | B |
| `environment-remote-sandbox` | provider of `ctx.environments` | — | B |
| `environment-egress` | `ctx.egress` | `egress_policy` | B |
| `environment-images` | `ctx.environmentImages` | `environment_image` | B |
| `computer-use-env` | provider of `ctx.computerUse` | — | B |
| `browser-use-env` | browser runtime provider | — | B |
| `media` | `ctx.media` | `media_job` | B |
| `media-cloud`, `media-comfyui` | providers of `ctx.media` | — | B |
| `render` | `ctx.render` | — | B |
| `capability-catalog` | `ctx.capabilities` | `capability_index` | B |
| `mcp-apps-host` | client and host plugin | — | U |
| `client-ui-environment-view` | client plugin (U1 workbench tab) | — | U |
| `evidence` | `ctx.evidence` | `evidence` (tables `claims`, `sources`, `claim_sources`, `runs`) | B |
| `scholar` | `ctx.scholar` | `scholar_cache`, `literature_watch` | B |
| `user-model` | `ctx.userModel` | stored in `ctx.memory` with the `user-model` scope | B |
| `heartbeat` | `ctx.heartbeat` | `heartbeat_state` | B |
| `intervention` | `ctx.intervention` | `intervention_feedback` | B |
| `channels` | `ctx.channels` | `channel_identity`, `channel_thread` | B |
| `connectors` | `ctx.connectors` | `connector_cursor` | B |
| `research-loop` | `ctx.campaigns` | `campaign` (tables `campaigns`, `campaign_nodes`, `campaign_edges`) | B |
| `deep-research` | workflow template | — | B |
| `verify` | `ctx.verifiers` | — (results are evidence claims) | B |
| `evolve` | `ctx.evolve` | `evolve_run` | B |
| `harness-learning` | `ctx.harnessLearning` | `learning_candidate` | B |
| `bench` | `ctx.bench` | `bench_run`, `bench_result` | B |
| `taint` | `ctx.taint` | — | B |
| `a2a` (skipped under D7) | `ctx.a2a` | `a2a_task` | B |
| `pack-ai-research`, `pack-algorithms`, `pack-finance`, `pack-science`, `pack-design`, `pack-build`, `pack-systems`, `pack-hardware`, `pack-life` | bundles | — | B |

## Branded ids

`EnvironmentId`, `EnvironmentLeaseId`, `EnvironmentSnapshotId`, `ImageRef` (digest-pinned), `MediaJobId`, `ClaimId`, `SourceId`, `RunId`, `CampaignId`, `CampaignNodeId`, `ChannelThreadId`, `ExternalPrincipalId`, `CapabilityEntryId`, `BenchRunId`, `LearningCandidateId`.

## Model tools

| Tool | Package | Action class |
|---|---|---|
| `environment` (`action`: `status`, `snapshot`, `restore`, `request_change`, `forward_port`) | `environment` | `restore` and `request_change` are `environment-widen`; others routine |
| `image_generate`, `image_edit`, `speech_synthesize` | `media` | `media-generate` |
| `render`, `look` | `render` | routine |
| `capability_find`, `capability_request` | `capability-catalog` | `capability_request` is `capability-install` |
| `evidence_add`, `evidence_link`, `evidence_verify`, `evidence_query` | `evidence` | routine |
| `notify` | `intervention` | routine to the owner; `external-send` to others |
| `campaign` (`action`: `status`, `transition`, `checkpoint`, `package`) | `research-loop` | `package` is `publish` |

Existing tools (`bash`, `read`, `write`, `edit`, `glob`, `grep`, `terminal_*`, `run_code`, `lsp`, browser and computer-use tools, `job_*`) keep their names and schemas in every environment.

## Session events

| Event | Required on read | Producer |
|---|---|---|
| `environment/bound` | yes | `environment` binding row |
| `environment/changed` | yes | `environment` |
| `environment/takeover` | yes | `environment` with U1 |
| `heartbeat/tick` | ignorable | `heartbeat` |
| `capability/installed` | yes | `capability-catalog` |

The point-in-time cutoff uses the existing logged context message. No `SESSION_FORMAT_VERSION` bump is planned.

## Action classes

New routine classes: `media-generate` (within budget), `commerce-stage`. New sensitive classes: `environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`, `external-send`, `calendar-accept`, `publish`, `deploy`, `hardware-flash`. New never classes: `trade`, `payment`, `transfer`, `purchase-confirm`.

## Error codes

`ENVIRONMENT_PROVIDER_UNAVAILABLE`, `ENVIRONMENT_CAPACITY`, `ENVIRONMENT_NOT_FOUND`, `ENVIRONMENT_LEASE_EXPIRED`, `IMAGE_NOT_PINNED`, `EGRESS_DENIED`, `CREDENTIAL_NOT_GRANTED`, `MEDIA_PROVIDER_REFUSED`, `RENDER_SYNTAX_ERROR`, `CAPABILITY_NOT_FOUND`, `CUTOFF_VIOLATION`, `CLAIM_UNLINKED_NUMBER`.

## Configuration defaults

Every value is a validated `Config` field; the default applies only through the owning package's `resolve()` step.

| Package | Key | Default |
|---|---|---|
| `environment` | `providers` | `['apple-container', 'docker']` for residents; `host` for work Sessions |
| `environment` | `idleSuspendMinutes` | 30 |
| `environment` | `destroyAfterDays` | 30 (volumes kept) |
| `environment` | `maxRunningEnvironments` | 8 |
| `environment` | `maxTotalMemoryMiB` | 12288 |
| `environment` | `leaseWaitSeconds` | 120 |
| `environment` | `guiIdleStopMinutes` | 10 |
| `environment-egress` | `posture` | `balanced` (D5); tainted turns use `strict` |
| `media` | `provider` | none; required when the plugin is enabled (D9) |
| `heartbeat` | `intervalMinutes`, `jitterMinutes` | 30, 5 |
| `heartbeat` | `idleBudgetShare` | 0.2 of the resident's daily budget, capped by the D1 per-resident daily idle cap |
| `intervention` | `dailyInterruptions` | 6 per human |
| `intervention` | `digestTimes` | `['08:00', '18:00']` in the human's time zone |
| `channels` | `adapters` | none enabled; D6 order is `wecom-wechat`, `email`, `telegram` |
| `research-loop` | `polishMaxRounds` | 4 |
| `research-loop` | `reviewerPersonas` | `novelty`, `methodology`, `proofs`, `prose` |
| `evolve` | `measure` | `instructions` (perf counters), with `peakRss` |
| `bench` | `regressionTolerance` | 0.03 absolute on pass rate |

## Branches

`s2/integration` from `org/v7/integration`; work packages on `s2/<phase>/<wp-id>`; fix packages on `s2/<gate>/fix-<n>`.
