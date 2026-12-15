---
kind: upgrade-guide
description: "Orsus Memory emits composed context through memory_recall and returns only admitted evidence in Memory Studio."
---

# Orsus Memory read results

English | [中文](guide.zh.md)

## Change

On profiles using `memory-pipeline`, the model-visible `memory_recall` result now displays the authorized memory context when available. The tool previously displayed JSON for every recall. Memory Studio reports candidates and history admitted by the context budget and final access check. When the profile has no configured LLM, memory recall fails with `LLM_NOT_CONFIGURED`. A supplied `llmRoleOverrides` settings map replaces the previous map, so callers can remove an override and return to the default route.

The pipeline provider returns only facts ranked by Recall. It applies the requested trust floor and retains the retrieval score at each trust level. Current calls can use PageRank when both date fields are omitted. The pipeline provider removes the `untrustedRecallWeight` score multiplier and the unused `consolidationCron` hint.

Fact-mode search can return an update chain with an exact `current` revision and `superseded_entries`. Read bitemporal history through the history endpoint. V8 Context Packs use original reader excerpts or an explicit fact projection.

Working state records explicit user goal and question metadata. Earlier releases could derive a goal from the first user message or derive a question from its punctuation. The PostgreSQL repository now requires a namespace argument for `getWorkingState`.

## Migration

1. If an integration parses Session `memory_recall` result text as JSON, accept the formatted memory text on those profiles. Use `ctx.memory.compile()` for typed fact metadata when your integration runs in the Host.
2. In Orsus Settings → Models, select a default model for the profile. Run `memory_recall` and confirm that the result includes relevant, authorized memories.
3. When updating `llmRoleOverrides` through `ctx.memoryEngine.updateEngineSettings()`, send every override you want to keep. Omit a role from that map to use its default route.
4. Remove `untrustedRecallWeight` and `consolidationCron` from `memory-pipeline` rows in `cordis.yml`, patches, and overlays. The separate `memory-sqlite` provider still uses both keys. Set `minTrust` on a read to require a higher trust level.
5. To read current session state, replace `ContextPack.working_state_summary` and the `session_id` input to Compose with `GET /v1/working-state?namespace=…&session_id=…` or `MemoryPipeline.getWorkingState()`. An authorized session with no working state returns `{"working_state":null}` over HTTP. Context Packs carry the query's `recorded_time_cutoff` so later citation verification can resolve its original fact revision.
6. Supply `metadata.goal` as text to record an explicit goal. Supply `metadata.question` as text or as `true` to use the current observation text. Direct PostgreSQL consumers call `getWorkingState(ctx, namespace, sessionId)`. Confirm that an ordinary message leaves the goal and question fields empty.
7. Implement `MemoryStoragePort.readFactControls` and `writeFactControl` in custom adapters. Persist owner-scoped pin and pause changes with their audit event. Return a revision covering policy, access and source changes, and reject writes for withdrawn facts. Pausing a fact removes its evidence from Recall, Compose and citation verification. Vault inspection still shows its status after restart.
