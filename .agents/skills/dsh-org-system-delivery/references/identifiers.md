# Settled identifiers

These names were settled on 2026-11-08 (work package P0-4). Use them exactly; changing one is a design decision that parks the work package. Storage domain and table names are snake_case (`^[a-z][a-z0-9_]*$`, enforced by `defineDomain`), and storage transactions never span domains: records that must change atomically share one domain. All packages are published as `@moonweaveai/cantilune-experimental-<name>` under `packages/experimental/<name>`.

## Packages and services

| Package | Service key | Storage domains | Lane |
|---|---|---|---|
| `resident` | `ctx.residents`, `ctx.residentBindings` | `resident` (tables `residents`, `charter_revisions`, `resident_thread`, `episode_extraction_jobs`), `commitment` | B |
| `resident` (link) | `ctx.residentMemory` | pending forget requests in the `resident` domain | B |
| `resident` (charters) | `ctx.residentCharters` | draft rows in `charter_revisions` keyed by `CharterProposalId` | B |
| `tool-resident` | — | — | B |
| `resident-profile-controller` | Typert Host controller | — | B |
| `memory` | `ctx.memory` | — (Service Definition only) | B |
| `memory-sqlite` | provides `ctx.memory` | SQLite file under the Harness home, `SCHEMA_VERSION` starts at 1 | B |
| `tool-memory` | — | — | B |
| `duty` | `ctx.duties` | `duty_ledger`, `triage_day` | B |
| `autonomy` | `ctx.autonomy` | — | B |
| `human-inbox` | `ctx.humanInbox` | `inbox_item` with an append-only `inbox_audit` table | B |
| `watchdog`, `watchdog-profile` | separate process | `watchdog_incident` | B |
| `agent-bus`, `tool-agent-bus` | `ctx.agentBus` | `bus_thread`, `bus_envelope` | B |
| `org` | `ctx.org` | `circle`, `role`, `assignment`, `decision_record` | B |
| `task-market` | extends `ctx.projectGraph` usage | `task_call` | B |
| `rituals` | `ctx.rituals` | `ritual` | B |
| `budget` | `ctx.budget` | `budget_account`, `budget_entry` | B |
| `space-chat` | `ctx.spaceChat` | `chat_channel`, `chat_message` | B |
| `workforce`, `tool-workforce` | `ctx.workforce` | `requisition`, `workforce_record`, `scorecard`, `role_template` | B |
| `automations` | `ctx.automations` | `automation_rule`, `automation_run` | B |
| `signals` | `ctx.signals` | `signal`, `signal_story`, `replan_proposal` | B |
| `objectives` | `ctx.objectives` | `objective`, `key_result` | B |
| `a2a` | — | `a2a_task` | B |
| `org-profile` | profile bundle | — | B |
| `client-ui-space-views` | client | — | U |
| `client-ui-resident` | client | — | U |
| `client-ui-home-inbox` | client | — | U |
| `client-ui-command-palette` | client | — | U |
| `client-ui-space-chat` | client | — | U |
| `client-ui-org` | client | — | U |
| `client-ui-goals-dashboards` | client | — | U |

## Branded ids

`ResidentId`, `CharterProposalId`, `ForgetRequestId`, `DutyId`, `TopicKey`, `FactId`, `ExtractionId`, `CircleId`, `RoleId`, `ThreadId`, `EnvelopeId`, `RequisitionId`, `BudgetAccountId`, `InboxItemId`, `AutomationId`, `SignalId`, `StoryId`, `ProposalId`, `ObjectiveId`, `KeyResultId`, `ChannelId`, `ChatMessageId`, `RitualId`.

## Session-visible inputs

| Input | Form | Owner |
|---|---|---|
| Trigger delivery | `user/message` source kind `duty-trigger` | `duty` |
| Bus delivery | `user/message` source kind `bus_envelope` | `agent-bus` |
| Chat delivery | `user/message` source kind `chat` | `space-chat` |
| Episode extraction | `user/message` source kind `resident-extraction` | `resident` |
| Resident identity | required runtime context `resident:identity` | `resident` |
| Recalled memory | `agent.inject()` block labelled `resident:memory` | `resident` |

## Configuration defaults

| Package | Field | Default |
|---|---|---|
| `resident` | `maxResidents` | 24 |
| `resident` | `threadIdleCloseMinutes` | 120 |
| `resident` | `episodeExtraction` | disabled when absent |
| `resident` | `episodeExtraction.provider`, `episodeExtraction.model` | required when enabled |
| `resident` | `episodeExtraction.turnMinChars` | 12000 |
| `resident` | `episodeExtraction.excerptMaxChars` | 24000 |
| `resident` | `episodeExtraction.maxOutputTokens` | 2048 |
| `resident` | `episodeExtraction.maxFacts` | 16 |
| `resident` | `episodeExtraction.maxCommitments` | 8 |
| `memory-sqlite` | `consolidationCron` | `0 3 * * *` |
| `memory-sqlite` | `untrustedRecallWeight` | 0.3 |
| `duty` | `heartbeatMinutes` | 30 |
| `duty` | `heartbeatJitterMinutes` | 5 |
| `duty` | `triageModel` | the deployment's low-cost model route, required |
| `duty` | `globalDailyActivationCap` | 400 |
| `duty` | `digestOnlyDays` | 14 |
| `agent-bus` | `maxHop` | 6 |
| `agent-bus` | `perThreadTokenBudget` | 200000 |
| `agent-bus` | `perPairMessagesPerHour` | 30 |
| `budget` | `breakerWindowMinutes` | 15 |
| `workforce` | `dormancyRetentionDays` | 45 |
| `workforce` | `temporaryMaxDays` | 14 |
| `workforce` | `probationPassRate` | 0.75 |
| `workforce` | `maxHiresPerWeek` | 2 |
| `watchdog` | `hostHeartbeatTimeoutSeconds` | 60 |
| `watchdog` | `stuckTurnMinutes` | 30 |
| `watchdog` | `loopRepeatThreshold` | 4 |

Autonomy caps (external send, merge and deploy, spending at L2; workforce and charter changes at L1) are policy constants, not configuration.

## Adversarial cases

`ADV-01` to `ADV-10` map one-to-one to OWASP ASI01 to ASI10 as listed in the resident Agent Note's threat model. They live in `packages/experimental/<owner>/tests/adversarial/` of the package named first in that table row.
