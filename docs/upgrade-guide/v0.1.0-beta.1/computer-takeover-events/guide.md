---
kind: upgrade-guide
description: "Human takeover logs `computer/takeover` instead of `environment/takeover` and generalizes input leases across host, environment, and tab targets."
---

# Computer takeover events and generalized input leases

English | [中文](guide.zh.md)

## Change

The `environment/takeover` Session event and Cordis event are replaced by `computer/takeover` across `SessionEventMap`, Cordis `Events`, `EnvironmentTakeover`, `takeoverSummaryProjection`, and the TypeScript and Python SDK event projections.

Each `computer/takeover` payload now carries `target` (`'host' | 'environment' | 'tab'`), acquisition `reason` (`'mouse' | 'keyboard' | 'manual' | 'signin'`), `startedAt`, optional `surface` (`'browser' | 'desktop'`), and optional `environmentId` (present when `target` is `'environment'`). Each `returned` payload also carries `returnReason` (`'human' | 'timeout' | 'released'`), `endedAt`, `durationMs`, and optional `summary`. Previously, `returned.reason` held the return reason and `target`, `startedAt`, and `endedAt` were absent. Exported types in `@moonweaveai/orsus-experimental-client-ui-environment-view` rename `EnvironmentTakeoverData`, `EnvironmentTakeoverStartedData`, `EnvironmentTakeoverReturnedData`, and `EnvironmentTakeoverReturnReason` to `ComputerTakeoverData`, `ComputerTakeoverStartedData`, `ComputerTakeoverReturnedData`, and `ComputerTakeoverReturnReason`, and `takeoverSummaryProjection` bumps `stateVersion` from `2` to `3`.

`InputLeaseController` and `ctx.environments` in `@moonweaveai/orsus-experimental-environment` now generalize exclusive input leases across `{ kind: 'host', displayId? }`, `{ kind: 'environment', environmentId }`, and `{ kind: 'tab', tabId }` targets, adding `pin(pinned: boolean)`, `renew(autoReleaseAfterMs?)`, `release(returnReason?)`, `autoReleaseAfterMs`, `onRelease`, and `waitForTargetInputAvailable`. Existing `EnvironmentId`-scoped helpers (`acquireInputLease`, `beginExclusiveInput`, `endExclusiveInput`, `isInputBlocked`, `activeInputCount`) remain available.

Anyone reading stored Session logs with `environment/takeover` records, subscribing to `ctx.on('environment/takeover', ...)`, importing `EnvironmentTakeover*` types, or consuming SDK `session.event` notifications for takeovers is affected.

## Migration

1. Update Cordis listeners, Session event consumers, and SDK filters from `'environment/takeover'` to `'computer/takeover'`, reading `data.returnReason` for the return cause (`'human' | 'timeout' | 'released'`) and `data.reason` for the takeover trigger (`'mouse' | 'keyboard' | 'manual' | 'signin'`).
2. Replace `EnvironmentTakeoverData`, `EnvironmentTakeoverStartedData`, `EnvironmentTakeoverReturnedData`, and `EnvironmentTakeoverReturnReason` imports from `@moonweaveai/orsus-experimental-client-ui-environment-view` with their `ComputerTakeover*` counterparts, and handle optional `environmentId` and `surface` when `target` is `'host'` or `'tab'`.
3. For host or browser-tab exclusive input control, call `beginTargetExclusiveInput`, `pinTargetExclusiveInput`, `renewTargetExclusiveInput`, `endTargetExclusiveInput`, and `waitForTargetInputAvailable` on `ctx.environments` or `InputLeaseController` (or `pin`, `renew`, and `release` on the returned `ComputerInputLease`).
4. Confirm the migration by replaying the takeover snapshot and SDK tests: run `./node_modules/.bin/vitest run --config vitest.snapshot.config.ts -t environment-takeover-summary`, `./node_modules/.bin/vitest run packages/sdk/client/tests/takeover-projection.spec.ts`, and `(cd python/sdk && uv run --frozen --group test pytest tests/test_takeover_projection.py)`.
