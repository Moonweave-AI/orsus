# Agent Note: One Web composition for Orsus

Status: implemented

English | [中文](2026-12-24-one-orsus-composition.zh.md)

## Problem

Orsus had two interactive starts: `orsus web` composed only `orsus-base` and `orsus-web-app`, omitting Home, Inbox, Messages, Projects, Memory, Swarm, Customize, and connected apps, while Desktop added `@moonweaveai/orsus-experimental-org-system-profile` unless `ORSUS_DESKTOP_MINIMAL=1` turned it off. Users starting Web got a reduced composition missing the product's features, and optional bundles had to target two incompatible Web trees.

## Decision

Orsus ships one Web composition. `PROFILE_TEMPLATES.web` in [`packages/boot/app-boot/src/profile.ts`](../../../../packages/boot/app-boot/src/profile.ts) stacks `@moonweaveai/orsus-base`, `@moonweaveai/orsus-web-app`, and `WORKSPACE_BUNDLES` (`@moonweaveai/orsus-experimental-org-system-profile`), and `ORSUS_DESKTOP_MINIMAL` and `DESKTOP_DEFAULT_BUNDLES` are removed.

`withWorkspaceBundles` and `loadProfile` insert `WORKSPACE_BUNDLES` directly behind `@moonweaveai/orsus-web-app` in stored profiles that carry the Web interface, keeping later user bundles in order; Desktop's profile loader applies the same completion. Three bundles whose rows the workspace layer already mounts — `@moonweaveai/orsus-experimental-agent-team-profile`, `@moonweaveai/orsus-experimental-auto-review`, and `@moonweaveai/orsus-experimental-plugin-market-bundle` — leave `OPTIONAL_BUNDLES` and `apps/cli` dependencies and enter `COVERED_BY_WORKSPACE_BUNDLES`: `dropRetiredBundles` removes them from stored bundle lists when `WORKSPACE_BUNDLES` is present, keeps them on profiles without the workspace layer, and leaves `dependencies` untouched. `voice-input-bundle` patches `speech-to-text` by id while `client-ui-screen-bar` pins `sherpa-streaming-local`, and `tool-worktree` inserts only `tool-worktree` over the workspace layer's `worktree` row.

[`verify-default-product-isolation`](../../../../scripts/verify-default-product-isolation.ts), [`check-workspace-constraints`](../../../../scripts/check-workspace-constraints.ts), [`installed-product-isolation`](../../../../scripts/release/installed-product-isolation.ts), and the Web runtime isolation smokes keep the base graph, non-experimental packages, and `orsus-web-app` free of experimental dependencies while accepting `WORKSPACE_BUNDLES` alongside `OPTIONAL_BUNDLES` ([isolation policy](../process/2026-09-12-default-product-experimental-isolation.md), [optional bundles](../process/2026-09-15-shipped-optional-bundles.md)).

## Alternatives considered

**Keep the organization layer optional.** Preserves a smaller `orsus web` tree, but leaves CLI Web launches without the product's core workspace features and forces optional bundles, pages, and tests to maintain two diverging Web compositions.

**Move and rename every workspace-layer package out of `packages/experimental/` now.** Would satisfy the unamended isolation gate without `WORKSPACE_BUNDLES`, but mixes a sweeping package rename and release-surface migration with unifying startup, while several capabilities inside the layer remain experimental.

## Consequences

Every Web and Desktop start delivers the same composition and optional-bundle target, and existing stored Web and Desktop profiles upgrade in place. First Web startup loads more plugins than the former two-bundle tree. `headless`, `sdk`, `sdk-minimal`, and `acp` starts are unchanged.
