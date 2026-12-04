# S0-1-snapshots-fix-2: recorded-session replay classification

Run on 2026-12-04 by builder S0-1-snapshots-fix-2 on branch `s2/S0/S0-1-snapshots-fix-2` (based on `s2/integration` at 60ee3c941), keyless, `DSH_SNAPSHOT=replay`, after `build:artifacts`. Before: 205 failed, 40 passed, 2 skipped of 247 (log `snap-replay-baseline.log` regenerated as `replay1`). After: 202 failed, 43 passed, 2 skipped. Group labels are assigned by a diff classifier; a case in a drift group may also carry a rename difference.

## Summary

Of the 205 failures, almost all remain because the committed Session generations were recorded before three intended product changes (secret read protection, tool effect kind, `history_recall`) and before the Cantilune rename. Cases whose highest generation is the writer version (`session.v4.jsonl`) cannot be refreshed without overwriting a committed generation, so the harness-only causes are fixed here and the drift groups are listed for the Lead and the owner.

## Groups

| Group | Class | Before | After | Cause | Introduced by | Action |
|---|---|---|---|---|---|---|
| ADAPTER | i | 15 | 1 | No replay adapter for the recorded provider. The committed Sessions name `deepseek-official` (14 SDK cases) and `deepseek-account` (1). | 9531d2b50 renamed the product ids; 54a19d20b registered the provider only in 89 headless patches | 4c5a69397 registers it in the SDK, ACP and 7 headless patches. `account-provider-signout` uses the real account provider, so a replay registration cannot serve `deepseek-account`: it needs a provider alias in `llm-replay` or a re-record. |
| TIMEOUT | i | 21 | 0 | `dsh` subprocess did not exit within the fixed 30 s `DEFAULT_PROCESS_TIMEOUT_MS` of `packages/test-support/loader-smoke/src/index.ts`. The host load average was 25 to 55 from other worktrees; three of the 21 (`browser-use-playwright-mcp`, `browser-use-chrome-devtools-mcp`, `computer-use-cua-driver-mcp`) were the MCP handshake group below. | Host load; ac9fa8685 for the three MCP cases | None: rerun at lower load. Under `DSH_SNAPSHOT_MAX_CONCURRENCY=3` 19 of 21 completed and fail on the drift groups instead. |
| MCPHS | i | 1 | 0 | Fixture MCP servers answered `server/discover` with Method not found; `mcp-client` pins 2026-07-28 with no legacy fallback, so negotiation failed and the entry did not activate. | ac9fa8685 (2026-12-03, feat(mcp): pin the MCP 2026-07-28 stateless client) | d41f32b18 updates the three stdio fixtures to the stateless handshake. |
| ACPPIN | i | 7 | 0 | ACP replay config pinned `cantilune-official` while the committed Session generations record `deepseek-official`. | 9531d2b50 | e9f7932f7 pins the two ACP replay configs to the recorded route and refreshes the picker line of the authored stdout oracles. |
| PERSONA | i | 4 | 3 | `system-prompt.expected.md` persona line names `cantilune-v4-flash`; the replay runs `deepseek-v4-flash`. | 9531d2b50 rewrote sidecars but not the committed inputs | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read. `workflow-confinement` passes. |
| ACPSTDOUT | i (authored) / ii (live) | 0 | 3 | ACP `stdout.expected.jsonl` picker line lists the registered providers; for live cases the oracle is the owner's. | 4c5a69397 and e9f7932f7 changed the registered providers | Authored oracles refreshed (e9f7932f7, 62311ddde). Live ones (`escalation-approved`, `escalation-rejected`, `fs-escalation-approved`) are left for the owner. |
| RUNTIMECTX | ii | 132 | 168 | Committed Session generation predates two intended product changes that every request now carries: the runtime-context line "Harness secret read protection is absent ..." with `secretReadProtection` in the context breakdown, and `effectKind` on `tool/result` events. Some rows also differ by the rename. | c54260b4b (2026-11-27, feat(sandbox): protect Host secrets from ordinary agents); 9892afd01 (2026-11-28, tool effect kind) | Blocked for authored cases: refresh rewrites `session.v4.jsonl`, the committed writer-version generation (see Blockers). Live cases: owner re-record. |
| RENAME | ii | 9 | 4 | Retained historical (explicit `sessionFormat`) scenarios: the native writer oracle names `cantilune-official` while the V3 input replays `deepseek-official`. | 9531d2b50 | Authored: writer oracles refreshed in 6902bfec8 for five scenarios (two now pass; three still fail on the shared `default`/`retry` sidecar owned by a live case). Live (`multi-turn`, `text-turn`, `subagent-multi`) and `model-switch-notice`: not refreshed. |
| SESSIONLOG | ii | 0 | 5 | SDK committed session names `session-log-deepseek/delivery-accepted`; the run writes `session-log-cantilune/...` (and the event no longer appears in the compared log). | 9531d2b50 | Blocked like RUNTIMECTX (Session generation). |
| TOKEN | ii | 4 | 4 | `shadowedTokenCount` and token estimates rose (for example 384 to 424): the request now carries the `history_recall` tool schema. | 38e00c1ee (2026-12-03, feat(compaction): add history_recall tool) | Blocked like RUNTIMECTX. |
| DOCS | ii | 4 | 4 | `cordis_inspect` JSDoc output changed with service documentation (`attestEffect`, resident creation, `listSpaces` `includeArchived`). | 4f8da8c1a, a61741cac, 615147902 | Blocked like RUNTIMECTX. |
| CREDS | ii | 1 | 1 | Expected output lists an inactive `@deepseek-ai/dsh-credentials-local` entry; the product no longer reports it. | 9531d2b50; 6514ba142 (credentials OS keychain provider) | Blocked like RUNTIMECTX. |
| RENAMEDOC | ii | 1 | 1 | Skill text read from repository docs says `@moonweaveai/dsh-agent-preset`; the committed Session recorded `@deepseek-ai/...`. | 9531d2b50 | Blocked like RUNTIMECTX. |
| MCPJOB | ii | 1 | 1 | Background job notice has new fields (`cause`, `jobId`, `kind`, `label`, `finishedAt`). | Not traced (jobs and MCP tasks work after 287fa93bb) | Blocked like RUNTIMECTX. |
| HOOKSRC | ii | 1 | 1 | Hook decision event carries `source: policy`. | Not traced | Live case: owner re-record. |
| FULLMODE | ii | 1 | 1 | Autonomy no longer denies a plugin-read-only write: under `danger-full-access` `permissionModeOf` returns `full`, which skips plugin read-only enforcement. The recorded denial `AUTONOMY_PLUGIN_READ_ONLY` is gone. | 312cfc2b2 (2026-12-03, v7 integration); autonomy unit specs pass | Intended per the v7 agent-freedom decision; needs an authored case under `workspace-write` or an owner ruling. Not a fixture fix. |
| CONSENT | ii | 1 | 1 | Application consent: native calls without a prior `getApp` consent now return `APP_ACCESS_REQUIRED`; the recorded script never calls `getApp`. | Application-access work in `packages/experimental/cua` (after the 696d0a047 import) | Blocked like RUNTIMECTX; the recorded script itself must change. |
| CUAENV | i/ii (environment-sensitive) | 0 | 1 | `cua-native` real helper reports `NATIVE_IO: Writing a helper request failed` (fixture host in `/tmp/dsh-cua-<uid>`, shared across concurrent worktrees) and then `APP_ACCESS_REQUIRED`. | Host environment plus the consent change | Rerun alone on a quiet host before judging. |
| HOSTSTATE | i/ii (environment-sensitive) | 0 | 1 | `feed-mailbox-native-denial` reads this Mac's app permission state: expected `permission-required`, observed `unavailable`. | Host state | Rerun on the recording machine state; not fixable by fixtures. |
| WEBREQ | ii | 2 | 2 | `web-fetch` and `web-search-endpoint-guidance` (live) differ by `effectKind` and request-body fields (`apiVersion`, `body`). | 9892afd01 and web tool request changes (not traced) | Live: owner re-record. |

Class i is a harness or environment cause, ii an intended product change since recording (or a rename the fixtures were not carried through), iii a regression. No failure is classified iii: every behavior difference traced to a feature commit or an owner decision. `FULLMODE` is the closest candidate and is documented as intended; the Lead should confirm it.

## Blockers

1. Refresh cannot write successors for most authored cases. `SESSION_FORMAT_VERSION` is 4 and 157 of 160 headless parent roles already have `session.v4.jsonl` as their highest generation. `DSH_SNAPSHOT=refresh` writes the current generation under the same filename, so it overwrites the committed file (observed on `agent-instructions-budget` and ACP `cancel`; both reverted). Brief item 4 and the rule that committed generations are never overwritten conflict here. Options for the owner: bump the Session format to a version that has no fixtures (the writer-version successor procedure), allow overwrite of fixtures whose only change is the two intended product changes, or re-record.

2. `account-provider-signout` and the three retained-fixture cases that read the live `default` sidecar need an `llm-replay` provider alias or the owner's re-record of `text-turn`.

## Cases

| Case | Profile | Recording | Group | Evidence | Action |
|---|---|---|---|---|---|
| acp/cancel | acp | authored | RUNTIMECTX | `- {"type":"user/message","data":{"content":[{"type":"text","text":"Current runtime context. This snapshot supe` | blocked: refresh overwrites v4 |
| acp/cancel-tool-calls | acp | authored | RUNTIMECTX | `- {"type":"tool/result","data":{"turn":1,"step":1,"message":{"role":"tool","source":{"kind":"tool","callId":"c` | blocked: refresh overwrites v4 |
| acp/escalation-approved | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/escalation-rejected | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/fs-escalation-approved | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/fs-same-mode | acp | authored | RUNTIMECTX | `- {"type":"tool/result","data":{"turn":1,"step":1,"message":{"role":"tool","source":{"kind":"tool","callId":"c` | blocked: refresh overwrites v4 |
| acp/image-compaction | acp | authored | RUNTIMECTX | `- {"type":"user/message","data":{"content":[{"type":"text","text":"Current runtime context. This snapshot supe` | blocked: refresh overwrites v4 |
| sdk/account-provider-signout | sdk | authored | ADAPTER | `JsonRpcResponseError: no adapter registered for provider "deepseek-account"` | 4c5a69397 registers it in the SDK, ACP and 7 headless patches |
| sdk/bash-tool | sdk | live | RUNTIMECTX | `+ "effectKind": "run",` | owner re-record |
| sdk/dynamic-tool-updates | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/inline-image-prompt | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/max-tokens-continue | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/minimal-image-compaction | sdk-minimal | authored | RUNTIMECTX | `+ "effectKind": "read",` | blocked: refresh overwrites v4 |
| sdk/multi-turn | sdk | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| sdk/persistent-tools | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/ptc-turn | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/serial-created | sdk | authored | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | blocked: refresh overwrites v4 |
| sdk/session-resume | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/session-title-after-turn | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/session-title-stability | sdk | authored | SESSIONLOG | `- },` | blocked: refresh overwrites v4 |
| sdk/subagent-activation-limit | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/subagent-continuable | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/subagent-continuable-inheritance | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/subagent-dsh-sdk-diagnostic | sdk | live | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | owner re-record |
| sdk/subagent-dsh-sdk-dynamic-route | sdk | authored | RUNTIMECTX | `+ "effectKind": "write",` | blocked: refresh overwrites v4 |
| sdk/subagent-fork-in-process | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/subagent-list-agents | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/subagent-mixed | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/subagent-send-message | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/subagent-spawn-in-process | sdk | authored | SESSIONLOG | `- "policy": "never",` | blocked: refresh overwrites v4 |
| sdk/system-prompt-in-history | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/text-turn | sdk | live | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | owner re-record |
| sdk/tool-error-details | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| sdk/tool-scheduler-recovery | sdk | authored | RUNTIMECTX | `+ "effectKind": "write",` | blocked: refresh overwrites v4 |
| session/advanced-toolchain | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/advanced-toolchain-runtime | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/agent-instructions | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/agent-instructions-budget | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/agent-instructions-group-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/background-confinement-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/background-job-admission | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/bash-same-mode-empty-justification | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/bash-spill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/bash-startup-timeout | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/bash-tool-turn | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/both-mode-turn | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/browser-use-chrome-devtools-mcp | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/browser-use-playwright-mcp | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/browser-use-stagehand-native | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-fetch | headless | authored | RUNTIMECTX | `+ "effectKind": "read",` | blocked: refresh overwrites v4 |
| session/cantilune-messages-degraded-replay | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-messages-empty-text-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-messages-input-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-messages-invalid-tool-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-messages-replay | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-messages-system-prompt | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cantilune-protocol-system-prompt | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/chat-direct-delivery | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/claude-code-mods | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/compaction-output-reserve | headless | authored | TOKEN | `- "shadowedTokenCount": 384,` | blocked: refresh overwrites v4 |
| session/compaction-recovery | headless | authored | TOKEN | `- "shadowedTokenCount": 428,` | blocked: refresh overwrites v4 |
| session/compaction-summary-headroom | headless | authored | TOKEN | `- "shadowedTokenCount": 384,` | blocked: refresh overwrites v4 |
| session/computer-use-cua-driver-mcp | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/computer-use-cua-driver-native | headless | authored | CONSENT | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cordis-inspect-jsdoc | headless | authored | DOCS | `+ },` | blocked: refresh overwrites v4 |
| session/cordis-inspect-liveness | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cordis-inspect-resident | headless | authored | DOCS | `- \"description\": \"Create a resident whose charter starts at revision 1. Residents in the 'archived' state d` | blocked: refresh overwrites v4 |
| session/cordis-inspect-resident-memory | headless | authored | DOCS | `- \"description\": \"Resolve the resident that owns a durable resident-thread Session, including an idle-close` | blocked: refresh overwrites v4 |
| session/cordis-inspect-space-views | headless | authored | DOCS | `- \"signature\": \"@Remote('listSpaces') listSpaces(request: { readonly actorId: string / null }): SpaceListVa` | blocked: refresh overwrites v4 |
| session/cordis-inspect-timeout | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/cua-native | headless | authored | CUAENV | `- "text": "{\"platform\":\"macos\",\"sessionLocked\":false,\"permissions\":{\"accessibility\":true,\"screenRec` | Rerun alone on a quiet host before judging |
| session/cua-ptc | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-fetch | headless | authored | RUNTIMECTX | `+ "effectKind": "read",` | blocked: refresh overwrites v4 |
| session/deepseek-messages-degraded-replay | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-messages-empty-text-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-messages-input-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-messages-invalid-tool-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-messages-replay | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-messages-system-prompt | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/deepseek-protocol-system-prompt | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/duty-experiment-identity | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/duty-triage | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/duty-trigger-framing | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/dynamic-tool-prompt-updates | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/dynamic-tool-updates | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/empty-response-retry | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/empty-response-retry-current | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/error-finish | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/feed-mailbox-native-denial | headless | authored | HOSTSTATE | `- "text": "{\"status\":\"permission-required\"}",` | Rerun on the recording machine state; not fixable by fixtures |
| session/foreground-confinement-timeout | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/fs-delete-recreate | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-edit | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-glob-sampling | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-policy-reject | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-read | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-read-window | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write-overwrite | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write-overwrite-bounded | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/headless-credentials | headless | authored | CREDS | `- \"entries\": [` | blocked: refresh overwrites v4 |
| session/hook-cc-invalid-matcher | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/hook-cc-posttool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-posttool-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-pretool-ask | headless | live | HOOKSRC | `+ "source": "policy",` | owner re-record |
| session/hook-cc-pretool-deny | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-promptsubmit-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-stop-continue | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-invalid-matcher | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/hook-codex-posttool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-posttool-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-pretool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-promptsubmit-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-stop-continue | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/lsp-definition | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/mcp-empty | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-empty-ptc | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-resources | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-resources-ptc | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-tasks-job | headless | authored | MCPJOB | `+ "cause": "producer",` | blocked: refresh overwrites v4 |
| session/missing-sandbox-runner | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/model-switch-notice | headless | live | RENAME | `- "text": "[model changed: assistant turns above this point were generated by deepseek-v4-flash; the session c` | owner re-record |
| session/multimodal-spill-ends | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/multimodal-spill-middle | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-authoring-checker | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-progressive-native | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-progressive-ptc | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-sidecar-instructions | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-skills | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/office-skills-no-renderer | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/packed-chunks | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/parallel-tool-calls | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/partial-landlock-child-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/persistence-provider-unload | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/persistent-pwsh-padded-completion | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/pi-ai-conversation-updates | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/pi-ai-replay-metadata | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/plugin-manager | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/plugin-manager-mcp | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/product-subagent-both | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/product-subagent-codex | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/product-subagent-result-diagnostic | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/provider-cwd | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/ptc-node-read-only | headless | authored | RUNTIMECTX | `+ secretReadProtection?: string;` | blocked: refresh overwrites v4 |
| session/ptc-node-workspace | headless | authored | RUNTIMECTX | `+ secretReadProtection?: string;` | blocked: refresh overwrites v4 |
| session/ptc-persistent | headless | authored | RUNTIMECTX | `+ secretReadProtection?: string;` | blocked: refresh overwrites v4 |
| session/ptc-policy-change | headless | authored | RUNTIMECTX | `+ secretReadProtection?: string;` | blocked: refresh overwrites v4 |
| session/ptc-python-read-only | headless | authored | RUNTIMECTX | `+ secretReadProtection: NotRequired[str]` | blocked: refresh overwrites v4 |
| session/ptc-python-turn | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/ptc-read-image | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/ptc-read-image-attachment-path | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/ptc-turn | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/ptc-workspace-context | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/pty-tools-sandbox-backend | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/ralph-loop | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image-attachment-path | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image-dimension | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image-gif | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image-reencode | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/read-image-text-route | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/recallable-compaction | headless | authored | TOKEN | `- "shadowedTokenCount": 461,` | blocked: refresh overwrites v4 |
| session/removed-ai-comment-reply | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/repeat-tool-reminder | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/resident-charter-tools | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/resident-episode-extraction | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/resident-identity | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/resident-inbox-approval | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/resident-plugin-permissions | headless | authored | FULLMODE | `- "error": {` | Intended per the v7 agent-freedom decision; needs an authored case under `workspace-write` or an owner ruling |
| session/session-query-spill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/session-reference-spill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/session-sandbox-root | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/skill-load | headless | authored | RENAMEDOC | `- Agent presets are ordinary '@deepseek-ai/dsh-agent-preset' declarations carried by bundle patches. Nothing e` | blocked: refresh overwrites v4 |
| session/subagent-acp-diagnostic | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-agent-preset | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-child-question-rejection | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-depth-context-disabled | headless | authored | RUNTIMECTX | `+ "effectKind": "write",` | blocked: refresh overwrites v4 |
| session/subagent-depth-two-rejection | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-max-tokens-partial | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-multi | headless | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| session/subagent-no-message-tool | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-parallel | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-published-run-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-spawn-in-process | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/subagent-structured-parent | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/subagent-tool-filter | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/system-prompt-in-history | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/team-direct-inbox | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/team-targets | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/text-turn | headless | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| session/todo-write | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/tool-call-turn | headless | live | RUNTIMECTX | `AssertionError: tool-call-turn: session 0: expected [ { type: 'session', …(5) }, …(23) ] to deeply equal [ { t` | owner re-record |
| session/tool-call-turn (retained V3 input) | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/web-fetch | headless | live | WEBREQ | `+ "effectKind": "read",` | owner re-record |
| session/web-search-endpoint-guidance | headless | live | WEBREQ | `- "apiVersion": "2023-06-01",` | owner re-record |
| session/windows-acl-skill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/workflow-run | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/working-directory | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/working-directory-admission | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/working-directory-consumers | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/workspace-dependencies | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |
| session/workspace-edit | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/worktree | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | blocked: refresh overwrites v4 |

## Live cases for the Lead

Live cases are not touched. Prices assumed (USD per million tokens, DeepSeek list prices as the Lead stated; no price table exists in the repository): `deepseek-v4-flash` 0.28 cache-miss input, 0.028 cache-hit input, 0.42 output; `deepseek-v4-pro` assumed at three times those. Cost is the recorded usage of the committed generation (parent and children); some committed generations carry no usage data and show 0.0000, and a re-record sends the current, longer system prompt. Planning ceiling instead: 135 turns at 12k cache-miss input tokens and 1k output tokens each is about 0.51 USD on flash and under 1.60 USD if every turn were pro at the assumed 3x, so the whole list fits far inside the 50 USD recordings sub-cap.

| Case | Provider and model | Model turns | Recorded cost (USD) | Group |
|---|---|---|---|---|
| acp/escalation-approved | deepseek-official deepseek-v4-flash | 2 | 0.0006 | ACPSTDOUT |
| acp/escalation-rejected | deepseek-official deepseek-v4-flash | 2 | 0.0006 | ACPSTDOUT |
| acp/fs-escalation-approved | deepseek-official deepseek-v4-flash | 2 | 0.0013 | ACPSTDOUT |
| sdk/bash-tool | deepseek-official deepseek-v4-flash | 2 | 0.0002 | RUNTIMECTX |
| sdk/multi-turn | deepseek-official deepseek-v4-flash | 2 | 0.0009 | RENAME |
| sdk/persistent-tools | deepseek-official deepseek-v4-flash | 8 | 0.0000 | RUNTIMECTX |
| sdk/ptc-turn | deepseek-official deepseek-v4-flash | 2 | 0.0020 | RUNTIMECTX |
| sdk/subagent-dsh-sdk-diagnostic | deepseek-official deepseek-v4-flash | 3 | 0.0000 | SESSIONLOG |
| sdk/subagent-fork-in-process | deepseek-official deepseek-v4-flash | 5 | 0.0021 | RUNTIMECTX |
| sdk/subagent-mixed | deepseek-official deepseek-v4-flash | 7 | 0.0023 | RUNTIMECTX |
| sdk/text-turn | deepseek-official deepseek-v4-flash | 1 | 0.0005 | SESSIONLOG |
| session/both-mode-turn | deepseek-official deepseek-v4-flash | 2 | 0.0033 | RUNTIMECTX |
| session/claude-code-mods | deepseek-official deepseek-v4-flash | 3 | 0.0022 | RUNTIMECTX |
| session/fs-delete-recreate | deepseek-official deepseek-v4-flash | 5 | 0.0000 | RUNTIMECTX |
| session/fs-edit | deepseek-official deepseek-v4-flash | 3 | 0.0000 | RUNTIMECTX |
| session/fs-glob-sampling | deepseek-official deepseek-v4-pro | 2 | 0.0015 | RUNTIMECTX |
| session/fs-policy-reject | deepseek-official deepseek-v4-flash | 3 | 0.0013 | RUNTIMECTX |
| session/fs-read | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/fs-read-window | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/fs-write | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/fs-write-overwrite | deepseek-official deepseek-v4-flash | 3 | 0.0000 | RUNTIMECTX |
| session/fs-write-overwrite-bounded | deepseek-official deepseek-v4-flash | 3 | 0.0000 | RUNTIMECTX |
| session/hook-cc-posttool-block | deepseek-official deepseek-v4-flash | 3 | 0.0012 | RUNTIMECTX |
| session/hook-cc-posttool-context | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/hook-cc-pretool-ask | deepseek-official deepseek-v4-flash | 2 | 0.0010 | HOOKSRC |
| session/hook-cc-pretool-deny | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/hook-cc-promptsubmit-context | deepseek-official deepseek-v4-flash | 1 | 0.0008 | RUNTIMECTX |
| session/hook-cc-stop-continue | deepseek-official deepseek-v4-flash | 2 | 0.0011 | RUNTIMECTX |
| session/hook-codex-posttool-block | deepseek-official deepseek-v4-flash | 2 | 0.0011 | RUNTIMECTX |
| session/hook-codex-posttool-context | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/hook-codex-pretool-block | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/hook-codex-promptsubmit-context | deepseek-official deepseek-v4-flash | 1 | 0.0008 | RUNTIMECTX |
| session/hook-codex-stop-continue | deepseek-official deepseek-v4-flash | 2 | 0.0011 | RUNTIMECTX |
| session/mcp-empty | deepseek-official deepseek-v4-flash | 2 | 0.0023 | RUNTIMECTX |
| session/mcp-empty-ptc | deepseek-official deepseek-v4-flash | 2 | 0.0028 | RUNTIMECTX |
| session/mcp-resources | deepseek-official deepseek-v4-flash | 4 | 0.0032 | RUNTIMECTX |
| session/mcp-resources-ptc | deepseek-official deepseek-v4-flash | 2 | 0.0031 | RUNTIMECTX |
| session/model-switch-notice | deepseek-official deepseek-v4-flash,deepseek-v4-pro | 2 | 0.0092 | RENAME |
| session/office-skills-no-renderer | deepseek-official deepseek-v4-flash | 2 | 0.0038 | RUNTIMECTX |
| session/plugin-manager | deepseek-official deepseek-v4-flash | 3 | 0.0026 | RUNTIMECTX |
| session/plugin-manager-mcp | deepseek-official deepseek-v4-flash | 3 | 0.0044 | RUNTIMECTX |
| session/ptc-turn | deepseek-official deepseek-v4-flash | 2 | 0.0020 | RUNTIMECTX |
| session/subagent-multi | deepseek-official deepseek-v4-flash | 5 | 0.0014 | RENAME |
| session/subagent-spawn-in-process | deepseek-official deepseek-v4-flash | 4 | 0.0011 | RUNTIMECTX |
| session/text-turn | deepseek-official deepseek-v4-flash | 1 | 0.0009 | RENAME |
| session/todo-write | deepseek-official deepseek-v4-flash | 2 | 0.0019 | RUNTIMECTX |
| session/tool-call-turn | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/tool-call-turn (retained V3 input) | deepseek-official deepseek-v4-flash | 2 | 0.0010 | RUNTIMECTX |
| session/web-fetch | deepseek-official deepseek-v4-pro | 2 | 0.0054 | WEBREQ |
| session/web-search-endpoint-guidance | deepseek-official deepseek-v4-flash | 2 | 0.0006 | WEBREQ |
| session/workflow-run | deepseek-official deepseek-v4-flash | 3 | 0.0013 | RUNTIMECTX |
| session/workspace-edit | deepseek-official deepseek-v4-flash | 3 | 0.0000 | RUNTIMECTX |

Total for the 52 failing live cases: 135 model turns, about $0.08 recorded.
