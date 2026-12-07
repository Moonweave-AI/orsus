---
kind: upgrade-guide
description: "Cantilune replaces the Harness package namespace, SDK exports, Python imports, and owned provider identifiers."
---

# Cantilune package and SDK names

English | [中文](guide.zh.md)

## Change

Harness packages move from `@deepseek-ai/dsh*` to `@moonweaveai/cantilune*`. The official adapter package becomes `@moonweaveai/cantilune-llm-cantilune`, and its owned route becomes `cantilune-official`. The TypeScript high-level SDK exports `CantiluneHarness`, `CantiluneHarnessOptions`, and `createProcessCantiluneHarness` instead of their `DeepSeekHarness` names. Python distributions become `cantilune-sdk` and `cantilune-runtime-bin`, with imports from `cantilune` and `cantilune_runtime`.

These are application identifiers. External DeepSeek model IDs, API endpoints, response headers, and the `deepseek` provider in pi-ai retain their upstream names. The official SDK default model is `deepseek-flash`.

## Migration

1. Update Harness dependencies, TypeScript imports, and plugin references in your package manifest and `cordis.yml` to the `@moonweaveai` packages. Replace the adapter suffix `llm-deepseek` with `llm-cantilune`. Do not rename unrelated third-party packages or arbitrary persisted strings.
2. Update TypeScript SDK callers to the new exports from `@moonweaveai/cantilune-sdk-client`. Update Python dependencies to `cantilune-sdk` and `cantilune-runtime-bin`, and replace `from deepseek_harness import DeepSeekHarness` with `from cantilune import CantiluneHarness`; custom runtime imports use `cantilune_runtime`.
3. Use `cantilune-official` for the built-in API-key route and `cantilune-account` for the account route. Custom account plugins import `CantiluneAccount` from `@moonweaveai/cantilune-cantilune-account` and use `ctx.cantiluneAccount`, replacing the former `DeepSeekAccount` and `ctx.deepseekAccount` names. Keep explicit upstream model IDs and pi-ai provider IDs valid for their provider. For Harness-owned credential and endpoint environment settings, use `CANTILUNE_API_KEY` and `CANTILUNE_BASE_URL` with your existing intended values.
4. Keep the same `DSH_HOME` and existing session files. The default Harness home remains `~/.dsh`; this package migration does not require renaming its contents. Custom Desktop instances follow the [development data-path guide](../isolated-desktop-development/guide.md).
5. Rebuild your application, check that the new SDK imports resolve, and run one turn through your configured `dsh` profile. Confirm that it opens the intended existing home and resolves the configured provider and model before resuming automated jobs.
