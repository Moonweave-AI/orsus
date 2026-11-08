# Settled identifiers

These names were settled on 2026-11-08 (work package P0-4). Use them exactly; changing one is a design decision that parks the work package. All packages are published as `@moonweaveai/dsh-experimental-<name>` under `packages/experimental/<name>`.

## Packages and services

| Package | Service key | Storage domains | Lane |
|---|---|---|---|
| `resident` | `ctx.residents` | `resident`, `charter-revision`, `resident-thread`, `commitment` | B |
| `tool-resident` | — | — | B |
| `memory` | `ctx.memory` | — (Service Definition only) | B |
| `memory-sqlite` | provides `ctx.memory` | SQLite file under the Harness home, `SCHEMA_VERSION` starts at 1 | B |
| `tool-memory` | — | — | B |
| `duty` | `ctx.duties` | `duty-ledger`, `triage-day` | B |
| `autonomy` | `ctx.autonomy` | — | B |
| `human-inbox` | `ctx.humanInbox` | `inbox-item`, `inbox-audit` | B |
| `watchdog`, `watchdog-profile` | separate process | `watchdog-incident` | B |
| `agent-bus`, `tool-agent-bus` | `ctx.agentBus` | `bus-thread`, `bus-envelope` | B |
| `org` | `ctx.org` | `circle`, `role`, `assignment`, `decision-record` | B |
| `task-market` | extends `ctx.projectGraph` usage | `task-call` | B |
| `rituals` | `ctx.rituals` | `ritual` | B |
| `budget` | `ctx.budget` | `budget-account`, `budget-entry` | B |
| `space-chat` | `ctx.spaceChat` | `chat-channel`, `chat-message` | B |
| `workforce`, `tool-workforce` | `ctx.workforce` | `requisition`, `workforce-record`, `scorecard`, `role-template` | B |
| `automations` | `ctx.automations` | `automation-rule`, `automation-run` | B |
| `signals` | `ctx.signals` | `signal`, `signal-story`, `replan-proposal` | B |
| `objectives` | `ctx.objectives` | `objective`, `key-result` | B |
| `a2a` | — | `a2a-task` | B |
| `org-profile` | profile bundle | — | B |
| `client-ui-space-views` | client | — | U |
| `client-ui-resident` | client | — | U |
| `client-ui-home-inbox` | client | — | U |
| `client-ui-command-palette` | client | — | U |
| `client-ui-space-chat` | client | — | U |
| `client-ui-org` | client | — | U |
| `client-ui-goals-dashboards` | client | — | U |

## Branded ids

`ResidentId`, `DutyId`, `TopicKey`, `FactId`, `CircleId`, `RoleId`, `ThreadId`, `EnvelopeId`, `RequisitionId`, `BudgetAccountId`, `InboxItemId`, `AutomationId`, `SignalId`, `StoryId`, `ProposalId`, `ObjectiveId`, `KeyResultId`, `ChannelId`, `ChatMessageId`, `RitualId`.

## Session-visible inputs

| Input | Form | Owner |
|---|---|---|
| Trigger delivery | `user/message` source kind `duty-trigger` | `duty` |
| Bus delivery | `user/message` source kind `bus-envelope` | `agent-bus` |
| Chat delivery | `user/message` source kind `chat` | `space-chat` |
| Resident identity | required runtime context `resident:identity` | `resident` |
| Recalled memory | `agent.inject()` block labelled `resident:memory` | `resident` |

## Configuration defaults

| Package | Field | Default |
|---|---|---|
| `resident` | `maxResidents` | 24 |
| `resident` | `threadIdleCloseMinutes` | 120 |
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
