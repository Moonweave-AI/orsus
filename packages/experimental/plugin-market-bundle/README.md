---
description: "Enable experimental custom plugin markets and the Stage 2 domain pack and environment image market catalog."
kind: "package-bundle"
---

# @moonweaveai/dsh-experimental-plugin-market-bundle

English | [中文](README.zh.md)

## Summary

This optional bundle mounts custom plugin markets — the Host [`pluginMarket`](../../boot/plugin-market/README.md) service alongside the Web [Customize page](../client-ui-customize/README.md) — and ships the digest-pinned Stage 2 market catalog covering all nine domain packs and seven environment images. Each entry records publisher, version, SHA-256 digest, action-class permissions, and pack evaluator results; pack installs delegate through `capability_request` with human approval into one target agent's preset only. Shipped profiles leave the bundle disabled.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open **Plugins** in the Web sidebar, select **More** beside **Experimental plugins**, and switch on **Custom plugin markets**; once on, it also appears on the main list. The page then shows the **Installed** and **Discover** tabs; **Discover** adds index sources and installs their bundles. Switching the bundle off removes the Discover tab and the `plugin_market` tool; the saved index sources stay in the profile.

Programmatic callers can read `STAGE2_MARKET_CATALOG`, register `createStage2MarketCapabilitySource()` into `ctx.capabilities`, and delegate domain pack installation through `installStage2PackThroughCapabilityRequest(...)` so human approval gates every install and overlays apply only to the requesting agent's preset.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The static `cordis.patch.yml` inserts the `plugin-market` service row, disabled without a profile like `plugin-manager`. The Creator preset keeps its `tool-plugin-market` row; that plugin registers `plugin_market` only while `pluginMarket` is mounted, so the row neither waits nor shows the tool without this bundle. The Plugins page shows its tabs only when a `plugins.tab` entry exists, so it needs no knowledge of this bundle.

`market/stage2-catalog.json` is loaded synchronously via `readFileSync` and validated against non-placeholder `sha256` digest pins, unique ids, action-class boundaries, and pack evaluator baselines. `installStage2PackThroughCapabilityRequest` validates pack listing, pinned digest, and target agent id before invoking `capability_request` with `scope: 'agent'`.

</details>

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the `pluginMarket` service: with the bundle switched on, the Creator preset gains the read-only `plugin_market` tool documented in [`dsh-plugin-market`](../../boot/plugin-market/README.md#model-experience). When `createStage2MarketCapabilitySource()` is mounted into `ctx.capabilities`, agents discover all nine domain packs and seven environment images via `capability_find` and request single-agent pack installation via `capability_request`.

#### KV Cache effect

Switching the bundle on or off adds or removes one tool schema in Creator sessions, which changes the cached request prefix of later requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- There is no hosted remote official market yet; Discover lists the index sources the user adds alongside the bundled Stage 2 catalog.
- Recipe-pinned environment images (`env-gpu`, `env-docparse-docling`, `env-docparse-mineru`, `env-docparse-olmocr`) carry deterministic recipe SHA-256 digests until built OCI manifests land in `environment-images/images/images.json`.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
