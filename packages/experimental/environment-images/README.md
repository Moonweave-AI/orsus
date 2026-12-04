---
description: "Environment images: multi-architecture recipes for env-core, env-gui, and env-gpu, a digest-pinned catalog, SBOM manifest, and the shared per-owner cache plan."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-images

English | [中文](README.zh.md)

## Summary

Holds the build recipes of the three environment images (`cantilune/env-core`, `cantilune/env-gui`, `cantilune/env-gpu`, each for `linux/amd64` and `linux/arm64`), the catalog `images/images.json` that records every built image by digest with its Syft SBOM, and `ctx.environmentImages`, the validated read API that the Docker and Apple container providers use to resolve an image. A catalog reference without a `sha256` digest fails at load with `IMAGE_NOT_PINNED`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Measured startup time and idle memory](#measured-startup-time-and-idle-memory)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Mount this plugin on any deployment that runs isolated environments from the images of this repository. A provider asks `ctx.environmentImages.resolve('env-core')` for the digest-pinned `ImageRef` to put in an `EnvironmentSpec`, and `cachePlan()` for the volume and variables that give the environment the shared package cache.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-environment-images'
  config:
    catalogPath: /abs/path/to/packages/experimental/environment-images/images/images.json
```

| Field | Default | Meaning |
|---|---|---|
| `catalogPath` | required | Absolute path of `images.json`. SBOM files are read relative to its directory and checked against their recorded SHA-256. |
| `registry` | `''` | Registry prefix joined to catalog references, without a trailing slash. Empty keeps `cantilune/<name>@sha256:...`. |
| `platforms` | `[linux/amd64, linux/arm64]` | Platforms every catalog image must provide; the first is the default of `resolve()`. |
| `cache.volumeName` | `cache` | Logical volume name; the environment service scopes it by owner. |
| `cache.mountPath` | `/cache` | Absolute mount path inside the environment. |
| `cache.uvDir`, `cache.pixiDir` | `uv`, `pixi` | Distinct subdirectories of the mount for `UV_CACHE_DIR` and `PIXI_CACHE_DIR`. |

Unknown keys, a relative `catalogPath`, a registry with a trailing slash, empty or repeated platforms, a malformed cache location, an unpinned catalog reference, a missing or altered SBOM, and an image that lacks a configured platform all fail at load before anything registers.

### Resolving an image

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-images'

declare const ctx: Context

const image = ctx.environmentImages.resolve('env-core', 'linux/arm64')
const cache = ctx.environmentImages.cachePlan()
const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: image.ref, // cantilune/env-core@sha256:<index digest>, valid on both platforms
  volumes: [cache.volume],
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` names the multi-architecture index; `platformRef` names the single-platform manifest. `resolve()` throws `ENVIRONMENT_INPUT_INVALID` for an image that has not been built or a platform that is not available.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Images.** `env-core` holds the helper, shell tools, git, ripgrep, Node 22, `uv` with CPython 3.12, and `pixi`. `env-gui` builds on `env-core` and adds Chromium, a virtual display, VNC, fonts, LibreOffice, Pandoc, Graphviz, and PlantUML; the display, VNC, and Chromium are installed but start on first use. `env-gpu` builds on `env-core` and adds the CUDA runtime libraries; the host driver libraries are injected by the container runtime. The helper is installed at `/opt/cantilune/helper` and its SHA-256 at `/opt/cantilune/helper.sha256`, which is what the helper connection verifies before readiness. `env-core` also installs the zero-dependency `egress-relay.mjs` at `/opt/cantilune/egress-relay.mjs` (`COPY --chmod=0555`, `node --check` in the smoke test), which `environment-docker` runs as the first process to forward container loopback ports to the egress service's Unix sockets. Large language stacks are not built in: they come from `uv` or `pixi` lockfiles over the shared `/cache` volume.

**Recipes.** `images/<name>/recipe.json` lists the platforms, `sourceDateEpoch`, build inputs, smoke-test tools, and `lazyServices`; the Dockerfile sits beside it. `lazyServices` lists the on-demand processes (`name`, `argv`, and `settleMs`, the wait that confirms the process stayed alive) in start order; only `env-gui` declares any: the display, VNC, and Chromium. The catalog copies them, `lazyServicesOf(image)` answers by index or platform reference, and the plugin registers the catalog with `ctx.environments.registerLazyServiceSource()` so `ensureGui()` can start them. The Chromium entry sets no sandbox flags; the browser plugin owns them. Every `FROM` and `COPY --from` reference arrives as a digest-pinned build argument: either a third-party base from `images/base-pins.json` or a parent image from the catalog. `apt` installs from the Debian snapshot of the source date, so a rebuild sees the same archive. `parseRecipe` and `resolveRecipeInputs` fail with `IMAGE_NOT_PINNED` while a pin still has no digest or a parent is not built.

**Catalog and reproducibility.** `buildCatalogEntry` is a pure function of the recipe, the Dockerfile text, the resolved inputs, and the build report: the same inputs give the same entry and the same SBOM manifest, and the build date is derived from `sourceDateEpoch`, never from the clock. `recipeDigest` hashes all of them with sorted-key JSON, so changing a pin, the Dockerfile, or a parent image changes the entry. `images/images.json` is derived from the committed build reports in `images/reports/`; `tests/reproducible-build.spec.ts` fails when they differ, and `DSH_IMAGES_WRITE=1` rewrites the file.

**Building.** `images/build.sh` builds the multi-architecture index with `docker buildx`, pushes it, reads the index and platform digests, runs Syft for one SPDX JSON SBOM per platform, and writes `images/reports/<name>.json`. The images are built in the order `env-core`, then `env-gui` and `env-gpu`.

**Cache.** `cachePlan()` returns one volume plus `UV_CACHE_DIR` and `PIXI_CACHE_DIR` under its mount path. The image creates `/cache` owned by the `agent` user, so a fresh named volume is writable. The environment service scopes the volume name by owner, which makes the cache shared by all of an owner's environments and separate between owners.

<a id="measured-startup-time-and-idle-memory"></a>
## Measured startup time and idle memory

The figures come from `tests/smoke.e2e.ts`, which prints one `IMAGE_MEASUREMENT` line per image: start time from `run` until the first `exec` answers, and idle memory read from the container cgroup (`memory.current`, which includes page cache) after 5 seconds without activity. The test self-skips without a container runtime or a built catalog. No value below has been measured yet.

| Image | Platform | Start time | Idle memory | Measured on |
|---|---|---|---|---|
| `env-core` | `linux/arm64` | pending measurement by the Lead | pending measurement by the Lead | pending |
| `env-core` | `linux/amd64` | pending measurement by the Lead | pending measurement by the Lead | pending |
| `env-gui` | `linux/arm64` | pending measurement by the Lead | pending measurement by the Lead | pending |
| `env-gui` | `linux/amd64` | pending measurement by the Lead | pending measurement by the Lead | pending |

<a id="further-exploration"></a>
## Further Exploration

- [Environment package](../environment/README.md): `ctx.environments`, `ImageRef`, and the `IMAGE_NOT_PINNED` rule applied at provision.
- [SSH environment provider](../environment-ssh/README.md): the provider that binds hosts instead of images.
- [Agent environments design](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.md): the image and cache decisions behind this package.

<a id="model-experience"></a>
## Model Experience

### Environment images

#### What the model sees

No prompt text or tool schemas are registered by this package. The model sees the tools installed in the bound image (`git`, `rg`, `node`, `uv`, `pixi`, and in `env-gui` the browser and document tools) only through the existing shell and file tools.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No built images are recorded yet.** `images/images.json` lists no image and every pin in `images/base-pins.json` has a `null` digest, because pinning and building need network access and a container runtime. `resolve()` fails with `ENVIRONMENT_INPUT_INVALID` for every image until the Lead pins the bases, runs `images/build.sh`, and regenerates the catalog.
- **The `environment_image` storage domain is not used.** The catalog is a committed file, so no domain or table exists; a deployment that needs per-deployment image records needs an `environment` package change.
- **`env-gpu` GPU access is untested.** The recipe copies the CUDA runtime libraries; passing GPUs through belongs to `environment-docker` (S1-15) and has an owner-local smoke only.
- **Cache contents are not integrity-checked.** `uv` and `pixi` verify their own downloads; the volume itself is trusted within one owner.
- **The relay file is outside the recipe digest.** `buildCatalogEntry` hashes the recipe, the Dockerfile text, and the resolved inputs, not the contents of files the Dockerfile copies, so a change to `egress-relay.mjs` alone does not change the entry until the Dockerfile or recipe changes.
- **`images/build.sh` has not been run.** The script and Dockerfiles are written but unexecuted; the first build may need small fixes.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The sync test compares `images.json` with what `images/reports/*.json` derive. A rebuild that changes a digest must commit its new report, and `DSH_IMAGES_WRITE=1` regenerates `images.json`.

</details>
