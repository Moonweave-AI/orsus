---
kind: upgrade-guide
description: "Human takeover logs `computer/takeover` instead of `environment/takeover` and generalizes input leases across host, environment, and tab targets."
---

# Computer takeover events and generalized input leases

English | [中文](guide.zh.md)

## Change

New takeover writes emit the `computer/takeover` Session event and Cordis event across `EnvironmentTakeover`, `takeoverSummaryProjection`, and the TypeScript and Python SDK event projections. V4 Session readers retain `'environment/takeover'` in `SessionEventMap`, `KNOWN_SESSION_EVENT_TYPES`, and `takeoverSummaryProjection` so existing V4 Session logs remain readable and foldable alongside `computer/takeover`.

Each `computer/takeover` payload now carries `target` (`'host' | 'environment' | 'tab'`), acquisition `reason` (`'mouse' | 'keyboard' | 'manual' | 'signin'`), `startedAt`, optional `surface` (`'browser' | 'desktop'`), and optional `environmentId` (present when `target` is `'environment'`). Each `returned` payload also carries `returnReason` (`'human' | 'timeout' | 'released'`), `endedAt`, `durationMs`, and optional `summary`. Previously, `environment/takeover` stored the return reason in `returned.reason` without `target`, `startedAt`, or `endedAt`. `@moonweaveai/orsus-experimental-client-ui-environment-view` adds `ComputerTakeoverData`, `ComputerTakeoverStartedData`, `ComputerTakeoverReturnedData`, and `ComputerTakeoverReturnReason` while keeping `EnvironmentTakeover*` exports for historical V4 records, and `takeoverSummaryProjection` bumps `stateVersion` from `2` to `3`.

`InputLeaseController` and `ctx.environments` in `@moonweaveai/orsus-experimental-environment` now generalize exclusive input leases across `{ kind: 'host', displayId? }`, `{ kind: 'environment', environmentId }`, and `{ kind: 'tab', tabId }` targets, adding `pin(pinned: boolean)`, `renew(autoReleaseAfterMs?)`, `release(returnReason?)`, `autoReleaseAfterMs`, `onRelease`, and `waitForTargetInputAvailable`. Existing `EnvironmentId`-scoped helpers (`acquireInputLease`, `beginExclusiveInput`, `endExclusiveInput`, `isInputBlocked`, `activeInputCount`) remain available.

Anyone subscribing to `ctx.on('environment/takeover', ...)`, filtering live Session or SDK `session.event` notifications for new takeovers, or consuming takeover payloads is affected. Existing V4 Session logs containing `environment/takeover` remain readable without migration.

## Migration

1. Update Cordis listeners, Session event consumers, and SDK filters from `'environment/takeover'` to `'computer/takeover'`, reading `data.returnReason` for the return cause (`'human' | 'timeout' | 'released'`) and `data.reason` for the takeover trigger (`'mouse' | 'keyboard' | 'manual' | 'signin'`).
2. Replace `EnvironmentTakeoverData`, `EnvironmentTakeoverStartedData`, `EnvironmentTakeoverReturnedData`, and `EnvironmentTakeoverReturnReason` imports from `@moonweaveai/orsus-experimental-client-ui-environment-view` with their `ComputerTakeover*` counterparts, and handle optional `environmentId` and `surface` when `target` is `'host'` or `'tab'`.
3. For host or browser-tab exclusive input control, call `beginTargetExclusiveInput`, `pinTargetExclusiveInput`, `renewTargetExclusiveInput`, `endTargetExclusiveInput`, and `waitForTargetInputAvailable` on `ctx.environments` or `InputLeaseController` (or `pin`, `renew`, and `release` on the returned `ComputerInputLease`).
4. Confirm the migration by replaying the takeover snapshot and SDK tests: run `./node_modules/.bin/vitest run --config vitest.snapshot.config.ts -t environment-takeover-summary`, `./node_modules/.bin/vitest run packages/sdk/client/tests/takeover-projection.spec.ts`, and `(cd python/sdk && uv run --frozen --group test pytest tests/test_takeover_projection.py)`.
