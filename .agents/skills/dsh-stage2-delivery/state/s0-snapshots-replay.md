# S0-1-snapshots-fix-2: recorded-session replay classification

Run on 2026-12-04 by builder S0-1-snapshots-fix-2 on branch `s2/S0/S0-1-snapshots-fix-2` (based on `s2/integration` at 60ee3c941), keyless, `DSH_SNAPSHOT=replay`, after `build:artifacts`. Before: 205 failed, 40 passed, 2 skipped of 247 (log `snap-replay-baseline.log` regenerated as `replay1`). After fix-2: 202 failed, 43 passed, 2 skipped. After fix-3 (keyless refresh of unpinned current v4 roles): 109 failed, 139 passed, 2 skipped of 250 tests (the 250 includes three corpus-level tests that fix-2 counted differently). Group labels are assigned by a diff classifier; a case in a drift group may also carry a rename difference.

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
| RUNTIMECTX | ii | 132 | 82 | Committed Session generation predates two intended product changes that every request now carries: the runtime-context line "Harness secret read protection is absent ..." with `secretReadProtection` in the context breakdown, and `effectKind` on `tool/result` events. Some rows also differ by the rename. | c54260b4b (2026-11-27, feat(sandbox): protect Host secrets from ordinary agents); 9892afd01 (2026-11-28, tool effect kind) | Blocked for authored cases: refresh rewrites `session.v4.jsonl`, the committed writer-version generation (see Blockers). Live cases: owner re-record. |
| RENAME | ii | 9 | 4 | Retained historical (explicit `sessionFormat`) scenarios: the native writer oracle names `cantilune-official` while the V3 input replays `deepseek-official`. | 9531d2b50 | Authored: writer oracles refreshed in 6902bfec8 for five scenarios (two now pass; three still fail on the shared `default`/`retry` sidecar owned by a live case). Live (`multi-turn`, `text-turn`, `subagent-multi`) and `model-switch-notice`: not refreshed. |
| SESSIONLOG | ii | 0 | 5 | SDK committed session names `session-log-deepseek/delivery-accepted`; the run writes `session-log-cantilune/...` (and the event no longer appears in the compared log). | 9531d2b50 | Blocked like RUNTIMECTX (Session generation). |
| TOKEN | ii | 4 | 1 | `shadowedTokenCount` and token estimates rose (for example 384 to 424): the request now carries the `history_recall` tool schema. | 38e00c1ee (2026-12-03, feat(compaction): add history_recall tool) | Blocked like RUNTIMECTX. |
| DOCS | ii | 4 | 3 | `cordis_inspect` JSDoc output changed with service documentation (`attestEffect`, resident creation, `listSpaces` `includeArchived`). | 4f8da8c1a, a61741cac, 615147902 | Blocked like RUNTIMECTX. |
| CREDS | ii | 1 | 1 | Expected output lists an inactive `@deepseek-ai/dsh-credentials-local` entry; the product no longer reports it. | 9531d2b50; 6514ba142 (credentials OS keychain provider) | Blocked like RUNTIMECTX. |
| RENAMEDOC | ii | 1 | 1 | Skill text read from repository docs says `@moonweaveai/dsh-agent-preset`; the committed Session recorded `@deepseek-ai/...`. | 9531d2b50 | Blocked like RUNTIMECTX. |
| MCPJOB | ii | 1 | 1 | Background job notice has new fields (`cause`, `jobId`, `kind`, `label`, `finishedAt`). | Not traced (jobs and MCP tasks work after 287fa93bb) | Blocked like RUNTIMECTX. |
| HOOKSRC | ii | 1 | 1 | Hook decision event carries `source: policy`. | Not traced | Live case: owner re-record. |
| FULLMODE | ii | 1 | 1 | Autonomy no longer denies a plugin-read-only write: under `danger-full-access` `permissionModeOf` returns `full`, which skips plugin read-only enforcement. The recorded denial `AUTONOMY_PLUGIN_READ_ONLY` is gone. | 312cfc2b2 (2026-12-03, v7 integration); autonomy unit specs pass | Intended per the v7 agent-freedom decision; needs an authored case under `workspace-write` or an owner ruling. Not a fixture fix. |
| CONSENT | ii | 1 | 1 | Application consent: native calls without a prior `getApp` consent now return `APP_ACCESS_REQUIRED`; the recorded script never calls `getApp`. | Application-access work in `packages/experimental/cua` (after the 696d0a047 import) | Blocked like RUNTIMECTX; the recorded script itself must change. |
| CUAENV | i/ii (environment-sensitive) | 0 | 1 | `cua-native` real helper reports `NATIVE_IO: Writing a helper request failed` (fixture host in `/tmp/dsh-cua-<uid>`, shared across concurrent worktrees) and then `APP_ACCESS_REQUIRED`. | Host environment plus the consent change | Rerun alone on a quiet host before judging. |
| HOSTSTATE | i/ii (environment-sensitive) | 0 | 1 | `feed-mailbox-native-denial` reads this Mac's app permission state: expected `permission-required`, observed `unavailable`. | Host state | Rerun on the recording machine state; not fixable by fixtures. |
| WEBREQ | ii | 2 | 1 | `web-fetch` and `web-search-endpoint-guidance` (live) differ by `effectKind` and request-body fields (`apiVersion`, `body`). | 9892afd01 and web tool request changes (not traced) | Live: owner re-record. |

Class i is a harness or environment cause, ii an intended product change since recording (or a rename the fixtures were not carried through), iii a regression. No failure is classified iii: every behavior difference traced to a feature commit or an owner decision. `FULLMODE` is the closest candidate and is documented as intended; the Lead should confirm it.

## Refresh result (S0-1-snapshots-fix-3)

Owner approval: option (a) of decisions.md, 2026-12-04; resident-plugin-permissions added by the Lead after the owner confirmed that `danger-full-access` sessions may write charter read-only plugin files. Method: build:artifacts, `DSH_SNAPSHOT=refresh` keyless over the whole suite, then every changed Session file diffed row by row against HEAD; a case was kept only when all differences were the secret read protection runtime-context line, `effectKind`, `secretReadProtection` metadata, the deepseek route rename, session-log names, `history_recall` token estimates, `cordis_inspect` text, or a persona sidecar line, and when its keyless replay then passed. Everything else was reverted.

- Kept: 93 cases whose replay now passes (86 RUNTIMECTX, 3 TOKEN, 1 CONSENT-group row, 1 DOCS, 1 WEBREQ, 1 FULLMODE). `resident-plugin-permissions` also changed `workspace.expected/report.txt` to 42, the result of the write that is no longer denied.
- Reverted because the refresh was unsafe or the replay still failed (109 rows remain listed above): about 70 cases (the replay failure reason is the system prompt check) whose headers now say `deepseek-v4-flash` while the `default` or `text-turn` sidecar they share (owned by the live `text-turn` case, which pins `sessionFormat`) still says `cantilune-v4-flash`; the persona line cannot be reconciled without re-recording that owner. The same conflict makes `cordis-inspect-jsdoc` (shared by 11 cases) and `cordis-inspect-resident` and `skill-load` unrefreshable.
- Reverted with unexplained differences: `chat-direct-delivery`, `duty-*`, `resident-episode-extraction` (session `cwd` and a removed `working-directory/change` row); `background-confinement-failure`, `background-job-admission`, `bash-startup-timeout` (job ids no longer normalized to `{{id:N}}`); `heartbeat-tick` (cwd moved from the workspace to the project root); `hook-cc-pretool-ask`, `resident-inbox-approval` (`approval/decided` gains `source`/`by`); `mcp-tasks-job` (new user/inbox/job rows); `model-switch-notice` (provider-qualified model names); `packed-chunks` (hook `durationMs`); `recallable-compaction` (`meta.returned`/`totalChars`); `session-title-stability`, `subagent-*` rows (`session/title` seqs, `childCreatedAt`, `permission/preset`, delegation policy `never` to `ask`); `subagent-child-question-rejection`, `headless-credentials`, `web-search-endpoint-guidance`, `cua-native`; six tool-schema sidecars (`plugin-manager*`, `team-targets`, `resident-charter-tools`, `browser-use-*-mcp`) differ by new tools and key order, which are product changes outside the approved list.
- Never touched: the ten `sessionFormat`-pinned cases, `retired-tools` cases, V0 to V3 generations, `account-provider-signout`, `cua-native`, `feed-mailbox-native-denial`.
- `pnpm run build:artifacts` ends with the client bundle failing the purity gate (`@moonweaveai/dsh-client-ui-approval/client` imported by `dsh-experimental-client-ui-comms`); the runtime `lib/` builds used by replay were complete. This is unrelated to snapshots.

## Blockers

1. Refresh cannot write successors for most authored cases. `SESSION_FORMAT_VERSION` is 4 and 157 of 160 headless parent roles already have `session.v4.jsonl` as their highest generation. `DSH_SNAPSHOT=refresh` writes the current generation under the same filename, so it overwrites the committed file (observed on `agent-instructions-budget` and ACP `cancel`; both reverted). Brief item 4 and the rule that committed generations are never overwritten conflict here. Options for the owner: bump the Session format to a version that has no fixtures (the writer-version successor procedure), allow overwrite of fixtures whose only change is the two intended product changes, or re-record.

2. `account-provider-signout` and the three retained-fixture cases that read the live `default` sidecar need an `llm-replay` provider alias or the owner's re-record of `text-turn`.

## Cases

| Case | Profile | Recording | Group | Evidence | Action |
|---|---|---|---|---|---|
| acp/cancel | acp | authored | RUNTIMECTX | `- {"type":"user/message","data":{"content":[{"type":"text","text":"Current runtime context. This snapshot supe` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| acp/cancel-tool-calls | acp | authored | RUNTIMECTX | `- {"type":"tool/result","data":{"turn":1,"step":1,"message":{"role":"tool","source":{"kind":"tool","callId":"c` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| acp/escalation-approved | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/escalation-rejected | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/fs-escalation-approved | acp | live | ACPSTDOUT | `- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"{{sessionId}}","configOptions":[{"id":"model","name":"Model",` | owner re-record |
| acp/fs-same-mode | acp | authored | RUNTIMECTX | `- {"type":"tool/result","data":{"turn":1,"step":1,"message":{"role":"tool","source":{"kind":"tool","callId":"c` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/account-provider-signout | sdk | authored | ADAPTER | `JsonRpcResponseError: no adapter registered for provider "deepseek-account"` | 4c5a69397 registers it in the SDK, ACP and 7 headless patches |
| sdk/max-tokens-continue | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/multi-turn | sdk | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| sdk/serial-created | sdk | authored | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/session-resume | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/session-title-after-turn | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/session-title-stability | sdk | authored | SESSIONLOG | `- },` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-activation-limit | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-continuable | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-continuable-inheritance | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-dsh-sdk-diagnostic | sdk | live | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | owner re-record |
| sdk/subagent-dsh-sdk-dynamic-route | sdk | authored | RUNTIMECTX | `+ "effectKind": "write",` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-fork-in-process | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/subagent-list-agents | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-mixed | sdk | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| sdk/subagent-send-message | sdk | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/subagent-spawn-in-process | sdk | authored | SESSIONLOG | `- "policy": "never",` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| sdk/text-turn | sdk | live | SESSIONLOG | `- "sessionFormatVersion": "{{sourceSessionFormatVersion}}",` | owner re-record |
| session/background-confinement-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/background-job-admission | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/bash-same-mode-empty-justification | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/bash-spill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/bash-startup-timeout | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/bash-tool-turn | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/chat-direct-delivery | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/cordis-inspect-resident | headless | authored | DOCS | `- \"description\": \"Create a resident whose charter starts at revision 1. Residents in the 'archived' state d` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/cordis-inspect-resident-memory | headless | authored | DOCS | `- \"description\": \"Resolve the resident that owns a durable resident-thread Session, including an idle-close` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/cordis-inspect-space-views | headless | authored | DOCS | `- \"signature\": \"@Remote('listSpaces') listSpaces(request: { readonly actorId: string / null }): SpaceListVa` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/cua-native | headless | authored | CUAENV | `- "text": "{\"platform\":\"macos\",\"sessionLocked\":false,\"permissions\":{\"accessibility\":true,\"screenRec` | Rerun alone on a quiet host before judging |
| session/duty-experiment-identity | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/duty-triage | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/duty-trigger-framing | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/empty-response-retry | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/empty-response-retry-current | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/error-finish | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/feed-mailbox-native-denial | headless | authored | HOSTSTATE | `- "text": "{\"status\":\"permission-required\"}",` | Rerun on the recording machine state; not fixable by fixtures |
| session/fs-delete-recreate | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-edit | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-policy-reject | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-read | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-read-window | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write-overwrite | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/fs-write-overwrite-bounded | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/headless-credentials | headless | authored | CREDS | `- \"entries\": [` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/hook-cc-invalid-matcher | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/hook-cc-posttool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-posttool-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-pretool-ask | headless | live | HOOKSRC | `+ "source": "policy",` | owner re-record |
| session/hook-cc-pretool-deny | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-promptsubmit-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-cc-stop-continue | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-invalid-matcher | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/hook-codex-posttool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-posttool-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-pretool-block | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-promptsubmit-context | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/hook-codex-stop-continue | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-empty | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/mcp-tasks-job | headless | authored | MCPJOB | `+ "cause": "producer",` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/missing-sandbox-runner | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/model-switch-notice | headless | live | RENAME | `- "text": "[model changed: assistant turns above this point were generated by deepseek-v4-flash; the session c` | owner re-record |
| session/packed-chunks | headless | authored | PERSONA | `- You are a coding assistant powered by the cantilune-v4-flash model. Your bash tool runs under a file sandbox` | a3670c666 updates 41 authored sidecars; 6c53d09b1 restores the shared `cordis-inspect-jsdoc` sidecar that four cantilune-recorded scenarios read |
| session/parallel-tool-calls | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/partial-landlock-child-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/persistence-provider-unload | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/pi-ai-replay-metadata | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/plugin-manager | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/plugin-manager-mcp | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/read-image-text-route | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/recallable-compaction | headless | authored | TOKEN | `- "shadowedTokenCount": 461,` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/repeat-tool-reminder | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/resident-episode-extraction | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/resident-identity | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/resident-inbox-approval | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/session-reference-spill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/session-sandbox-root | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/skill-load | headless | authored | RENAMEDOC | `- Agent presets are ordinary '@deepseek-ai/dsh-agent-preset' declarations carried by bundle patches. Nothing e` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-agent-preset | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-child-question-rejection | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-depth-context-disabled | headless | authored | RUNTIMECTX | `+ "effectKind": "write",` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-depth-two-rejection | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-max-tokens-partial | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-multi | headless | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| session/subagent-no-message-tool | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-parallel | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-published-run-failure | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-spawn-in-process | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/subagent-structured-parent | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/subagent-tool-filter | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/team-direct-inbox | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/team-targets | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/text-turn | headless | live | RENAME | `- "model": "cantilune-v4-flash",` | owner re-record |
| session/todo-write | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/tool-call-turn | headless | live | RUNTIMECTX | `AssertionError: tool-call-turn: session 0: expected [ { type: 'session', …(5) }, …(23) ] to deeply equal [ { t` | owner re-record |
| session/tool-call-turn (retained V3 input) | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/web-search-endpoint-guidance | headless | live | WEBREQ | `- "apiVersion": "2023-06-01",` | owner re-record |
| session/windows-acl-skill | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/workflow-run | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/working-directory | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/working-directory-admission | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
| session/workspace-edit | headless | live | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | owner re-record |
| session/worktree | headless | authored | RUNTIMECTX | `+ Harness secret read protection is absent for shell commands under this policy: they can read Harness secret ` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |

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
| session/cordis-inspect-jsdoc | headless | authored | DOCS | `+ },` | refresh reverted: unexplained or shared-sidecar conflict (see Refresh result) |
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
