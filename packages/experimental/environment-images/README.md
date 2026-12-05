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
    registry: registry.example.com/team   # serves the catalog references
    platforms: [linux/arm64]              # the platforms the shipped catalog was built for
```

| Field | Default | Meaning |
|---|---|---|
| `catalogPath` | required | Absolute path of `images.json`. SBOM files are read relative to its directory and checked against their recorded SHA-256. |
| `registry` | `''` | Registry prefix joined to catalog references, without a trailing slash. Empty keeps `cantilune/<name>@sha256:...`. The shipped catalog holds no registry, so a deployment always sets it. |
| `platforms` | `[linux/arm64]` | Platforms every catalog image must provide; the first is the default of `resolve()`. The shipped catalog covers `linux/arm64` only; list `linux/amd64` once the catalog has it. |
| `cache.volumeName` | `cache` | Logical volume name; the environment service appends the owner suffix at provision. |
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
  image: image.ref, // <registry>/cantilune/env-core@sha256:<index digest>
  volumes: [cache.volume], // scope 'owner': one volume for every environment of the owner
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` names the multi-architecture index; `platformRef` names the single-platform manifest. `resolve()` throws `ENVIRONMENT_INPUT_INVALID` for an image that has not been built or a platform that is not available.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Images.** `env-core` holds the helper, shell tools, git, ripgrep, Node 22, `uv` with CPython 3.12, and `pixi`. `env-gui` builds on `env-core` and adds Chromium, a virtual display, VNC, the Xfce desktop with D-Bus, `xdotool`, ImageMagick, Thunar, `libgtk-3-bin`, AT-SPI with the Debian `python3-gi` (use `/usr/bin/python3`; `python3` on the path is the uv-managed CPython 3.12 without `gi`), fonts, LibreOffice, Pandoc, Graphviz, and PlantUML; the display, VNC, and Chromium are installed but start on first use. `env-gpu` builds on `env-core` and adds the CUDA runtime libraries; the host driver libraries are injected by the container runtime. The helper is installed at `/opt/cantilune/helper` and its SHA-256 at `/opt/cantilune/helper.sha256`, which is what the helper connection verifies before readiness. `env-core` also installs the zero-dependency `egress-relay.mjs` at `/opt/cantilune/egress-relay.mjs` (`COPY --chmod=0555`, `node --check` in the smoke test), which `environment-docker` runs to forward container loopback ports to the egress service: as the first process over mounted Unix sockets, or in its `--tunnel` mode in an Engine exec that carries each connection as frames on its stdio. The relay and the Host tunnel keep separate copies of the frame format, and a test runs the real relay against the Host side. Large language stacks are not built in: they come from `uv` or `pixi` lockfiles over the shared `/cache` volume.

**Recipes.** `images/<name>/recipe.json` lists the platforms, `sourceDateEpoch`, `contextFiles` (files whose content the Dockerfile copies, hashed into the build report), build inputs, smoke-test tools, and `lazyServices`; the Dockerfile sits beside it. `lazyServices` lists the on-demand processes (`name`, `argv`, and `settleMs`, the wait that confirms the process stayed alive) in start order; only `env-gui` declares any: the display, VNC, and Chromium. The catalog copies them, `lazyServicesOf(image)` answers by index or platform reference, and the plugin registers the catalog with `ctx.environments.registerLazyServiceSource()` so `ensureGui()` can start them. The Chromium entry carries the container flags `--no-sandbox --disable-dev-shm-usage --disable-gpu`, and starts through `env` with `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` under `/tmp/gui-browser` beside its `--user-data-dir`, because the home directory of a read-only container cannot be written and Chromium's crash reporter exits with SIGTRAP without a writable configuration directory (a lazy service has `argv` and `settleMs` only, so `env` carries the variables). Every `FROM` and `COPY --from` reference arrives as a digest-pinned build argument: either a third-party base from `images/base-pins.json` or a parent image from the catalog. `apt` installs from the Debian snapshot of the source date, so a rebuild sees the same archive. `parseRecipe` and `resolveRecipeInputs` fail with `IMAGE_NOT_PINNED` while a pin still has no digest or a parent is not built.

**Catalog and reproducibility.** `buildCatalogEntry` is a pure function of the recipe, the Dockerfile text, the resolved inputs, and the build report: the same inputs give the same entry and the same SBOM manifest, and the build date is derived from `sourceDateEpoch`, never from the clock. `recipeDigest` hashes all of them, plus the helper source hash (a digest of the blob ids of every committed file outside `images/`) and the SHA-256 of each file in the recipe's `contextFiles` (the report records them), with sorted-key JSON, so changing a pin, the Dockerfile, a parent image, the helper, or the relay changes the entry. `images/images.json` is derived from the committed build reports in `images/reports/`; `tests/reproducible-build.spec.ts` fails when they differ, and `DSH_IMAGES_WRITE=1` rewrites the file.

**Building.** `REGISTRY=<host[:port][/namespace]> [PLATFORMS=linux/arm64] images/build.sh [name...]` builds `env-core`, `env-gui`, then `env-gpu` with `docker buildx`. `REGISTRY` is required and has no default. Each build receives its bases as digest-pinned arguments from `base-pins.json` and its parent as `$REGISTRY/<repository>@<digest>` from the parent's report, pushes the image, runs Syft per platform, writes `images/reports/<name>.json`, and finally regenerates `images/images.json`. `PLATFORMS` narrows a build to the platforms the machine can build; a single-platform build pushes one image manifest, so its index digest equals the platform digest. The helper is built inside the `env-core` build from `git archive HEAD` (build context `repo`), so the tracked tree outside `images/` must be committed. The script needs only bash, docker buildx, jq, and syft, and runs on macOS and Linux. The shipped `images.json` holds registry-free references (`cantilune/<name>@sha256:...`) so that the same digests serve any registry; the deployment's `registry` setting names the one that holds them.

**Cache.** `cachePlan()` returns one volume plus `UV_CACHE_DIR` and `PIXI_CACHE_DIR` under its mount path. The image creates `/cache` owned by the `agent` user, so a fresh named volume is writable. The volume has `scope: 'owner'`: at `provision()` the environment service appends the owner suffix to its name, and `environment-docker` mounts one Engine volume per resulting name, so all environments of one owner share the cache and no two owners do. The caller puts `cachePlan().volume` in the request; no binding path adds it yet.

<a id="measured-startup-time-and-idle-memory"></a>
## Measured startup time and idle memory

All numbers come from one machine on 2026-12-04: Apple M5, macOS 27.2, Colima (Virtualization.Framework, aarch64, 4 CPUs, 6 GiB), Docker Engine 29.5.2 with a local `registry:2`. Sizes: compressed is the sum of the pushed layer sizes; uncompressed is `du -sx /` inside the container. Build time is a cold `--no-cache` build over the network (`env-core` 714 s with the Debian package layers served from the builder cache and the helper stage (`pnpm install`, helper bundle, Node 24 download for the executable) built fresh, about 600 s of it; `env-gui` 304 s of the rebuild after the helper gained the `stream-bridge` mode, with its package layer served from the builder cache (the 753 s of the first build had it fresh); most of it is network download and layer export). Start is `docker run -d` until the first `docker exec` answers, with the image already in the local store. Idle memory is the container cgroup `memory.current` (page cache included) after 5 seconds without activity; every runtime figure is the range of the smoke runs on the final images (two runs; the first `env-gui` run pulled the image and is excluded from Start at 105 s), taken while other jobs shared the machine, and a run right after an image pull reads higher because of page cache. Helper ready is the time from `lease()` to the resolved handshake in `environment-docker`'s `tests/engine.e2e.ts` (container start, helper launch over `exec-stdio`, digest verification; three runs, the first two with a cold helper executable). The helper verifies and lists a directory through that test. `tests/smoke.e2e.ts` produces the start, idle, and service figures and runs when `DSH_ENV_IMAGE_REGISTRY` names the registry that holds the catalog images.

| Image | Platform | Compressed | Uncompressed | Build time | Start | Helper ready | Idle memory | Lazy service start (display, VNC, browser) |
|---|---|---|---|---|---|---|---|---|
| `env-core` | `linux/arm64` | 237.8 MiB | 675.6 MiB | 714 s | 460 to 1356 ms | 2843 to 12905 ms | 2 to 84 MiB | not applicable |
| `env-gui` | `linux/arm64` | 903.3 MiB (665.5 MiB beyond `env-core`) | 2.35 GiB | 304 s | 498 ms | not measured: only `env-core` was run through the helper handshake | 2 to 13 MiB; 129 to 186 MiB with all three services running | 265 to 685 ms, 189 to 363 ms, 314 to 388 ms; Chromium stays alive past its settle time |
| `env-core` | `linux/amd64` | not measured: not built locally, the Colima VM has no amd64 emulation | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not applicable |
| `env-gui` | `linux/amd64` | not measured: not built locally, no amd64 emulation | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built |
| `env-gpu` | `linux/amd64` | not measured: not built locally, no amd64 emulation and no GPU on this machine | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not applicable |

The pinned digests are `env-core` `sha256:748162e8ef28d0e3d045c1915d19b2008c1ef9eee842a2c9af1a1e50fa36a8db` and `env-gui` `sha256:fe1c0a877aa88d5e549573774600fa5ce85469c596ec447b818554af850df7bc`, both `linux/arm64`. Two cold `--no-cache` builds of `env-core` with a stand-in helper file produced the same image digest; the digests above include the real helper built from source and were each built once, so their reproducibility is unchecked. The SBOM bytes differ between runs because Syft records its creation time, so the committed report keeps the hash of one run. `env-gpu` has its recipe and base pin but no report, so it is not in the catalog. The size, start, idle-memory, and helper-ready figures above were measured on the images pinned before the relay gained its tunnel mode; that mode changes one script (`egress-relay.mjs`, about 17 KiB) and adds no layer. The pinned digests also include the terminal-smoke and scholar-bundle files in `env-core` and the baked Chromium policy in `env-gui`; the figures were not measured again for them (the build times of this rebuild were 441 s for `env-core`, with its package layers served from the builder cache, and 439 s for `env-gui`, with its package layer built fresh).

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

- **The `environment_image` storage domain is not used.** The catalog is a committed file, so no domain or table exists; a deployment that needs per-deployment image records needs an `environment` package change.
- **`env-gpu` GPU access is untested.** The recipe copies the CUDA runtime libraries; passing GPUs through belongs to `environment-docker` (S1-15) and has an owner-local smoke only.
- **Cache contents are not integrity-checked.** `uv` and `pixi` verify their own downloads; the volume itself is trusted within one owner.
- **The helper build downloads a Node 24 executable.** `scripts/build-exe-for-ssh-helper.ts` (pkg SEA) fetches `node-v24.x-linux-<arch>.tar.gz` from nodejs.org and checks it against the published checksums, so the helper bytes are pinned by the Node release the build tool selects, not by a digest in `base-pins.json`; the helper hash is recorded in the image and the image digest in the report. Replacing it changes the helper hash, the `recipeDigest`, and every digest.
- **Only `linux/arm64` of `env-core` and `env-gui` is built.** The local engine has no amd64 emulation; `env-gpu` and every `linux/amd64` variant are recipes without reports, and the default `platforms` is `[linux/arm64]` for that reason.
- **The pinned digests were built into a local registry that no longer exists.** Push the same manifests to the deployment registry (for example `docker buildx imagetools create`) or rebuild with `REGISTRY` set; a rebuild reproduces the digests only with the same helper file and the same pinned bases.
- **Nothing adds the cache volume automatically.** A caller or charter must list `cachePlan().volume` in the environment request; the Apple container provider does not share owner volumes.
- **Chromium runs with `--no-sandbox`.** Its own sandbox needs user namespaces, which the container drops; the container (read-only root, no capabilities, `no-new-privileges`) is the sandbox, and the smoke test starts it to confirm it stays alive.
- **The managed Chromium policy is fixed in the image.** `env-gui` copies `chromium-policy.json` to `/etc/chromium/policies/managed/cantilune-profile.json`, owned by root and read-only, and a smoke tool fails the build when `agent` can write it. `browser-use-env` only reads and checks that file, so changing the policy means rebuilding the image; the file must stay equal to `PROFILE_POLICY` of `browser-use-env` (a test compares them). `browser-use-env` keeps its profile under `/workspace/.chromium-profile`, which needs the workspace volume.
- **`env-core` ships a copy of the scholar MCP bundle.** `images/env-core/scholar-mcp-server.mjs` is `packages/experimental/scholar/lib/mcp-server.js` at the time of the build, installed as `/opt/cantilune/scholar-mcp-server.mjs`; refresh the copy and rebuild whenever the scholar bundle changes. A smoke tool runs `node --check` on it. A bundle that contains unprocessed decorators does not parse under plain Node and fails that check; the bundle must be built so that it does.
- **`env-core` carries a terminal smoke check.** `helper-terminal-smoke.mjs` drives `/opt/cantilune/helper` through one pseudo-terminal command; it fails when the packed node-pty addon cannot load. The helper loads the addon from `native/node-pty/pty.node` beside it, because a single-executable package otherwise extracts it into `$HOME/.cache`, which a read-only home refuses.
- **The lazy `browser` service keeps its profile in `/tmp`.** `/tmp/gui-browser` lives on the provider's tmpfs, so cookies and settings of the desktop browser end with the container; a deployment without a `/tmp` tmpfs gets no writable profile.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The sync test compares `images.json` with what `images/reports/*.json` derive. A rebuild that changes a digest must commit its new report, and `DSH_IMAGES_WRITE=1` regenerates `images.json`.

</details>
