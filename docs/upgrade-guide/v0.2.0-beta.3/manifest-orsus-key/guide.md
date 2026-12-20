---
kind: upgrade-guide
description: "Repository gate and generator scripts now read package metadata only from the top-level `orsus` field in `package.json` and ignore legacy `dsh` manifest keys."
---

# Package metadata scripts require `package.json#orsus`

English | [中文](guide.zh.md)

## Change

Eleven repository gate, catalog, and development scripts (`scripts/browser-bundled-externals.ts`, `scripts/check-workspace-constraints.ts`, `scripts/dev-web.ts`, `scripts/doc-standard.spec.ts`, `scripts/gen-official-bundle-catalog.ts`, `scripts/gen-session-format-catalog.ts`, `scripts/local-bundle-registry.ts`, `scripts/optional-bundles.spec.ts`, `scripts/verify-client-packages.ts`, `scripts/verify-cordis-config.ts`, and `scripts/verify-package-dependencies.ts`) no longer fall back to `manifest.dsh` when reading `client`, `bundle`, `profile`, or `sessionFormatMigration` metadata.

Previously, these scripts evaluated `manifest.orsus ?? manifest.dsh`, which masked unmigrated top-level `dsh` blocks in workspace manifests and generated catalogs. Now a package manifest that declares metadata only under `dsh` is treated as missing that metadata by the scripts. Runtime reading of historical user-installed `dsh`-signed archives and existing `app-boot` profile normalization remain unchanged.

## Migration

1. In every workspace package manifest, bundle manifest, and local profile `package.json` processed by repository scripts, move the top-level `"dsh"` metadata object to `"orsus"` and remove `"dsh"`.
2. Update any custom repository script or fixture that inspects package metadata from `manifest.dsh` to read `manifest.orsus`.
3. Run `node --import tsx/esm scripts/verify-u0-ownership.ts`, `node --import tsx/esm scripts/verify-client-packages.ts`, `node --import tsx/esm scripts/verify-package-dependencies.ts`, and `node --import tsx/esm scripts/verify-cordis-config.ts` to confirm zero `U0-G08` `legacy-dsh-manifest-key` or `script-dsh-fallback` violations remain.
