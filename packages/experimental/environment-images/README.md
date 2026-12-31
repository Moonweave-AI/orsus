---
description: "Environment images: multi-architecture recipes for env-core, env-gui, and env-gpu, the env-docparse-* document-parsing layers with their MCP server and evidence hook, a digest-pinned catalog, SBOM manifest, and the shared per-owner cache plan."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-images

English | [中文](README.zh.md)

## Summary

Holds the build recipes of the three environment images (`orsus/env-core`, `orsus/env-gui`, `orsus/env-gpu`, each for `linux/amd64` and `linux/arm64`), the catalog `images/images.json` that records every built image by digest with its Syft SBOM, and `ctx.environmentImages`, the validated read API that the Docker and Apple container providers use to resolve an image. A catalog reference without a `sha256` digest fails at load with `IMAGE_NOT_PINNED`. Four layers on top of them (`env-docparse-grobid`, `env-docparse-docling`, `env-docparse-mineru`, `env-docparse-olmocr`) parse documents through one MCP server, and the plugin records each parsed document as evidence.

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
- name: '@moonweaveai/orsus-experimental-environment-images'
  config:
    catalogPath: /abs/path/to/packages/experimental/environment-images/images/images.json
    registry: ghcr.io/moonweave-ai        # or '' for local daemon images, or a private registry
    platforms: [linux/arm64]              # platforms every catalog image must provide
    # imageOverrides:                     # optional per-image digest-pinned custom/local builds
    #   env-gui: ghcr.io/team/orsus/env-gui@sha256:...
```

| Field | Default | Meaning |
|---|---|---|
| `catalogPath` | required | Absolute path of `images.json`. SBOM files are read relative to its directory and checked against their recorded SHA-256. |
| `registry` | `''` | Configurable OCI registry prefix joined to catalog references, without a URL scheme, whitespace, or leading/trailing slash (for example `ghcr.io/moonweave-ai` or a private registry). Empty keeps local `orsus/<name>@sha256:...`. No registry host is hardcoded in code. |
| `platforms` | `[linux/arm64]` | Platforms every catalog image must provide; the first is the default of `resolve()`. The shipped catalog covers `linux/arm64`; list `linux/amd64` once multi-arch build reports are present or supply per-image `imageOverrides`. |
| `imageOverrides` | `undefined` | Optional map of image name to a digest-pinned `<repository>@sha256:<hex>` reference applied ahead of `images.json` for local or custom builds (also resolves unbuilt platforms). |
| `cache.volumeName` | `cache` | Logical volume name; the environment service appends the owner suffix at provision. |
| `cache.mountPath` | `/cache` | Absolute mount path inside the environment. |
| `cache.uvDir`, `cache.pixiDir` | `uv`, `pixi` | Distinct subdirectories of the mount for `UV_CACHE_DIR` and `PIXI_CACHE_DIR`. |
| `documentParsing.serverName` | `docparse` | Name the MCP client plugin gives the document-parsing server. The evidence hook matches both the MCP server identity and `mcp__<serverName>__parse_document`; the name is 1 to 32 letters, digits, underscores, or hyphens, and any other value fails at load. |

Agent-computer delivery supports multiple configurable sources: local container runtimes using `registry: ''` or per-image `imageOverrides`, configurable remote OCI registries (such as `ghcr.io/moonweave-ai` or an organization registry, always pinned by digest), alongside remote SSH providers (`@moonweaveai/orsus-experimental-environment-ssh`), cloud computers, and future remote servers. Unknown keys, a relative `catalogPath`, a malformed `registry` (URL scheme, whitespace, or leading/trailing slash), empty or repeated platforms, unknown or unpinned `imageOverrides`, a malformed cache location, an unpinned or placeholder digest (repeated characters, short hex cycles, or sequential hex runs), a missing, altered, or synthetic (`Tool: orsus-image-catalog`) SBOM, and an image that lacks a configured platform all fail at load before anything registers.

**Offline desktop image.** An explicit `imageOverrides` entry takes precedence, followed by a configured `registry`. With neither GUI source set, the shipped ARM64 GUI catalog entry uses the [release image pin](src/managed-gui.ts) containing `/opt/orsus/helper` and the Chromium policy. The catalog entry and SBOM still describe the original catalog digest. Use `resolve().ref` to select the runtime image.

The managed ARM64 desktop starts Orsus Web with the Xfce session environment. It uses WebKitGTK for interactive browsing through the same network proxy as the terminal. The separate Chromium service still provides CDP. Some Chromium requests fail if the proxy cannot verify the destination name. The proxy keeps its TLS and domain checks. The browser uses temporary website storage. The container supplies process isolation. WebKitGTK in this image runs without an additional bubblewrap sandbox. Earlier offline images keep their original services so reopening a saved computer never invokes an absent browser.

A release builds `env-gui` for `linux/amd64` and `linux/arm64`, publishes both archives and pins them in `computer-image.json` ([computer-image.mjs](../../../apps/desktop/scripts/computer-image.mjs)). When the engine has no `orsus/env-gui` image, the Docker provider downloads the archive of the engine's platform, checks its size and SHA-256, imports it and keeps it for the next computer. No registry is required. A development build without a pin sets `imageOverrides` to its actual image digest.

### Resolving an image

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-images'

declare const ctx: Context

const image = ctx.environmentImages.resolve('env-core', 'linux/arm64')
const cache = ctx.environmentImages.cachePlan()
const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: image.ref, // <registry>/orsus/env-core@sha256:<index digest>
  volumes: [cache.volume], // scope 'owner': one volume for every environment of the owner
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` names the multi-architecture index; `platformRef` names the single-platform manifest. `resolve()` throws `ENVIRONMENT_INPUT_INVALID` for an image that has not been built or a platform that is not available.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Images.** `env-core` holds the helper, shell tools, git, ripgrep, Node 22, `uv` with CPython 3.12, and `pixi`. `env-gui` builds on `env-core` and adds Chromium, a virtual display, VNC, the Xfce desktop with D-Bus, `xdotool`, ImageMagick, Thunar, `libgtk-3-bin`, AT-SPI with the Debian `python3-gi` (use `/usr/bin/python3`; `python3` on the path is the uv-managed CPython 3.12 without `gi`), fonts, LibreOffice, Pandoc, Graphviz, and PlantUML; the display, VNC, and Chromium are installed but start on first use. `env-gpu` builds on `env-core` and adds the CUDA runtime libraries; the host driver libraries are injected by the container runtime. The helper is installed at `/opt/orsus/helper` and its SHA-256 at `/opt/orsus/helper.sha256`, which is what the helper connection verifies before readiness. `env-core` also installs the zero-dependency `egress-relay.mjs` at `/opt/orsus/egress-relay.mjs` (`COPY --chmod=0555`, `node --check` in the smoke test), which `environment-docker` runs to forward container loopback ports to the egress service: as the first process over mounted Unix sockets, or in its `--tunnel` mode in an Engine exec that carries each connection as frames on its stdio. The relay and the Host tunnel keep separate copies of the frame format, and a test runs the real relay against the Host side. Large language stacks are not built in: they come from `uv` or `pixi` lockfiles over the shared `/cache` volume.

**Recipes.** `images/<name>/recipe.json` lists the platforms, `sourceDateEpoch`, `contextFiles` (files whose content the Dockerfile copies, hashed into the build report), build inputs, smoke-test tools, and `lazyServices`; the Dockerfile sits beside it. `lazyServices` lists the on-demand processes (`name`, `argv`, and `settleMs`, the wait that confirms the process stayed alive) in start order; `env-gui` and its document-parsing layers declare the display, VNC, and Chromium. The catalog copies them, `lazyServicesOf(image)` answers by index or platform reference, and the plugin registers the catalog with `ctx.environments.registerLazyServiceSource()` so `ensureGui()` can start them. D-Bus, Xfce, and Chromium start through `env` with `HOME=/tmp`, keeping session files writable while the container root and `/home/agent` remain read-only. D-Bus and Xfce share `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, and `XDG_DATA_HOME` under `/tmp/gui-desktop`, including the helpers D-Bus activates. Chromium carries `--no-sandbox --disable-dev-shm-usage --disable-gpu`; its profile and configuration live under `/workspace/.chromium-profile`, while cache and application data use `/tmp/gui-browser`. A lazy service carries these variables in `argv`. Every `FROM` and `COPY --from` reference arrives as a digest-pinned build argument: either a third-party base from `images/base-pins.json` or a parent image from the catalog. `apt` installs from the Debian snapshot of the source date, so a rebuild sees the same archive. `parseRecipe` and `resolveRecipeInputs` fail with `IMAGE_NOT_PINNED` while a pin still has no digest or a parent is not built.

**Catalog and reproducibility.** `buildCatalogEntry` is a pure function of the recipe, the Dockerfile text, the resolved inputs, and the build report: the same inputs give the same entry and the same SBOM manifest, and the build date is derived from `sourceDateEpoch`, never from the clock. `recipeDigest` hashes all of them, plus the helper source hash (a digest of the blob ids of every committed file outside `images/`) and the SHA-256 of each file in the recipe's `contextFiles` (the report records them), with sorted-key JSON, so changing a pin, the Dockerfile, a parent image, the helper, or the relay changes the entry. `images/images.json` is derived from the committed build reports in `images/reports/`; `tests/reproducible-build.spec.ts` fails when they differ, and `ORSUS_IMAGES_WRITE=1` rewrites the file.

**Building.** `REGISTRY=<host[:port][/namespace]> [PLATFORMS=linux/arm64] images/build.sh [name...]` builds `env-core`, `env-gui`, then `env-gpu` with `docker buildx`. `REGISTRY` is required and has no default; optional `BUILD_REGISTRY`, `BUILDX_BUILDER`, `SERIAL_PLATFORMS=1`, and `PRUNE_BUILDKIT_BETWEEN_PLATFORMS=1` support constrained hosts and bridge-network builders. Each build receives its bases as digest-pinned arguments from `base-pins.json` and its parent as `$BUILD_REGISTRY/<repository>@<digest>` from the parent's report, pushes the image, runs Syft per platform, writes `images/reports/<name>.json`, and finally regenerates `images/images.json`. `PLATFORMS` narrows a build to the platforms the machine can build; a single-platform build pushes one image manifest, so its index digest equals the platform digest. The helper is built inside the `env-core` build from `git archive HEAD` (build context `repo`, excluding `images/` and non-workspace `memory-system/`), so the tracked tree outside `images/` must be committed. The script needs only bash, docker buildx, jq, and syft, and runs on macOS and Linux. In CI, `.github/workflows/environment-images.yml` builds native `linux/amd64` (`ubuntu-24.04`) and `linux/arm64` (`ubuntu-24.04-arm`) manifests without QEMU, merges multi-arch indexes with `imagetools create`, runs Syft, and executes `real-container-workstation-e2e.spec.ts` against the built `env-gui` image. The shipped `images.json` holds registry-free references (`orsus/<name>@sha256:...`) so that the same digests serve any registry; the deployment's `registry` setting names the one that holds them.

**Cache.** `cachePlan()` returns one volume plus `UV_CACHE_DIR` and `PIXI_CACHE_DIR` under its mount path. The image creates `/cache` owned by the `agent` user, so a fresh named volume is writable. The volume has `scope: 'owner'`: at `provision()` the environment service appends the owner suffix to its name, and `environment-docker` mounts one Engine volume per resulting name, so all environments of one owner share the cache and no two owners do. The caller puts `cachePlan().volume` in the request; no binding path adds it yet.

**Document-parsing layers.** `env-docparse-grobid`, `env-docparse-docling`, and `env-docparse-mineru` build on `env-gui`; `env-docparse-olmocr` builds on `env-gpu` and lists `linux/amd64` only. They share the build context `images/docparse/` (named context `docparse`, passed by `build.sh`): the zero-dependency MCP server `docparse-mcp-server.mjs` and one adapter per engine. The server exposes one tool, `parse_document({ path, engine? })`, over MCP protocol `2026-07-28` on stdio. Each request acquires a concurrency slot before staging its input. The server hashes the staged bytes, runs the engine adapter in its own process group, checks the output, and atomically publishes a new run under `<outputRoot>/<sha256>/<engine>/<run>/` (default root `/workspace/parsed`). Repeated parses keep earlier output paths readable. Each run includes a `manifest.json` with the SHA-256 and size of every output file: `document.md` (Markdown with `$...$` and `$$...$$` LaTeX where the engine produces it), `figures/` (cropped images), `tables/table-NNNN.csv`, and `references.json` (references and citation contexts, from GROBID). `/opt/orsus/docparse/docparse.json` in each image sets the limits (input size, file count, concurrency, per-engine timeout) and is validated when the server starts; cancellation and timeouts signal the adapter and its process group. Engine failures return a code and server-authored message. Adapter diagnostics and unexpected file names stay out of the tool result. Nothing is fetched when a container runs: the Python layers install from hash-pinned lock files (`images/docparse/<engine>.requirements.lock`, compiled with uv 0.13.9 from `<engine>.requirements.in`: `docling==2.156.0`, `mineru[pipeline]==2.7.6`, `olmocr[gpu]==0.4.27`), download their models at build time at fixed revisions, and set `HF_HUB_OFFLINE=1`; the GROBID layer copies GROBID 0.9.1 (CRF models) and its JDK from the digest-pinned `grobid/grobid:0.9.1-crf` index (`grobid-crf` in `base-pins.json`).

**GROBID layer and acceptance gate policy.** GROBID is metadata/citation/TEI-first: it reads the PDF text layer and runs no OCR (so a scanned page fails with `NO_TEXT_LAYER`), and it writes no LaTeX (so formulas stay plain text in `document.md`). Because of this capability split, `tests/docparse.e2e.ts` enforces engine-specific acceptance gates from `tests/support/paper-acceptance.ts`: math-capable parsers (`docling`, `mineru`, and `olmocr`) must pass `checkPaperMath`, which requires rendered display (`$$...$$`) and inline (`$...$`) LaTeX math outside fenced code blocks (backtick or tilde fences) and inline code spans so code examples containing `$` or `\(` never count as math, while `grobid` must pass `checkGrobidPaper`, which enforces TEI header metadata (title heading, authors, abstract), numbered section headings, plain-text equation retention, manifest `references.json`, structured bibliography fields, and linked in-text citations (`refId`, marker, context, section), alongside `checkPaperTables` for CSV extraction. On Linux, `docparse-mcp-server.mjs` inspects `/proc/<pid>/stat` after an adapter exits so unreaped zombies reparented to a non-reaping container PID 1 do not cause false failures while live leaked subprocesses are still killed and rejected. GROBID's `pdfalto` executable needs glibc 2.38 and `env-gui` is Debian bookworm (glibc 2.36); the layer copies the Ubuntu 24.04 loader and exactly the libraries `pdfalto` links into `/opt/grobid/compat` and starts it through `pdfalto-wrapper.sh`, so the layer needs no package manager. GROBID starts for every call on loopback ports `8070` and `8071` with a 2048 MiB heap, writes uploads under `/tmp/grobid` (`grobid-home/tmp` is a link to it, so the root file system stays read-only), and is stopped when the call ends.

**Document evidence.** With `ctx.evidence` mounted, the tool runtime checks the MCP identity of the dispatched parser and awaits `ctx.evidence.addSource({ kind: 'file', locator: <input path>, contentHash: <sha256> })` before post-execute policy runs. A subsequent policy block leaves the committed source in the ledger. The server hashes the bytes it parses. The ledger addresses a source by kind, locator, and hash, so the same document parsed twice or by two engines is one source. If validation or the ledger write fails, the dispatch returns `DOCUMENT_EVIDENCE_FAILED`. The parser may already have published output files.

<a id="measured-startup-time-and-idle-memory"></a>
## Measured startup time and idle memory

All numbers come from one machine on 2026-12-04: Apple M5, macOS 27.2, Colima (Virtualization.Framework, aarch64, 4 CPUs, 6 GiB), Docker Engine 29.5.2 with a local `registry:2`. Sizes: compressed is the sum of the pushed layer sizes; uncompressed is `du -sx /` inside the container. Build time is a cold `--no-cache` build over the network (`env-core` 714 s with the Debian package layers served from the builder cache and the helper stage (`pnpm install`, helper bundle, Node 24 download for the executable) built fresh, about 600 s of it; `env-gui` 304 s of the rebuild after the helper gained the `stream-bridge` mode, with its package layer served from the builder cache (the 753 s of the first build had it fresh); most of it is network download and layer export). Start is `docker run -d` until the first `docker exec` answers, with the image already in the local store. Idle memory is the container cgroup `memory.current` (page cache included) after 5 seconds without activity; every runtime figure is the range of the smoke runs on the final images (two runs; the first `env-gui` run pulled the image and is excluded from Start at 105 s), taken while other jobs shared the machine, and a run right after an image pull reads higher because of page cache. Helper ready is the time from `lease()` to the resolved handshake in `environment-docker`'s `tests/engine.e2e.ts` (container start, helper launch over `exec-stdio`, digest verification; three runs, the first two with a cold helper executable). The helper verifies and lists a directory through that test. `tests/smoke.e2e.ts` produces the start, idle, and service figures and runs when `ORSUS_ENV_IMAGE_REGISTRY` names the registry that holds the catalog images.

| Image | Platform | Compressed | Uncompressed | Build time | Start | Helper ready | Idle memory | Lazy service start (display, VNC, browser) |
|---|---|---|---|---|---|---|---|---|
| `env-core` | `linux/arm64` | 237.8 MiB | 675.6 MiB | 714 s | 460 to 1356 ms | 2843 to 12905 ms | 2 to 84 MiB | not applicable |
| `env-gui` | `linux/arm64` | 903.3 MiB (665.5 MiB beyond `env-core`) | 2.35 GiB | 304 s | 498 ms | not measured: only `env-core` was run through the helper handshake | 2 to 13 MiB; 129 to 186 MiB with all three services running | 265 to 685 ms, 189 to 363 ms, 314 to 388 ms; Chromium stays alive past its settle time |
| `env-docparse-grobid` | `linux/arm64` | 1.31 GiB (440.6 MiB beyond `env-gui`) | 3.31 GiB | 101 s (parent layers cached) | 710 ms | not measured | 83 MiB; 346 MiB with all three services running | 517 ms, 372 ms, 1401 ms |
| `env-core` | `linux/amd64` | not measured: not built locally, the Colima VM has no amd64 emulation | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not applicable |
| `env-gui` | `linux/amd64` | not measured: not built locally, no amd64 emulation | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built |
| `env-gpu` | `linux/amd64` | not measured: not built locally, no amd64 emulation and no GPU on this machine | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not applicable |
| `env-docparse-docling`, `env-docparse-mineru`, `env-docparse-olmocr`, and `env-docparse-grobid` for `linux/amd64` | `linux/arm64`, `linux/amd64` | not measured: not built, see Known Limitations | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built | not measured: not built |

The catalog digests measured above are `env-core` `sha256:13cc8607cfd7607c3c8686229ce78902c24d6352468cbc3d3bb218077632879b` and `env-gui` `sha256:403146e8e67f02f15bbba4af80d436a75f2d2aa73c699c2a780ec749e392e3bc`, both `linux/arm64`. Two cold `--no-cache` builds of `env-core` with a stand-in helper file produced the same image digest; the digests above include the real helper built from source and were each built once, so their reproducibility is unchecked. The SBOM bytes differ between runs because Syft records its creation time, so the committed report keeps the hash of one run. `env-gpu` has its recipe and base pin but no report, so it is not in the catalog. The size, start, idle-memory, and helper-ready figures above were measured on the images pinned before the relay gained its tunnel mode; that mode changes one script (`egress-relay.mjs`, about 17 KiB) and adds no layer. The pinned digests also include the terminal-smoke and scholar-bundle files in `env-core` and the baked Chromium policy in `env-gui`; the figures were not measured again for them (the build times of this rebuild were 445 s for `env-core`, with its package layers served from the builder cache, and 222 s for `env-gui`, with its package layer built fresh).

The `env-docparse-grobid` figures come from the same machine on 2026-12-05. Its pinned digest is `sha256:d06f519ac8946bb90aa43faf90c88cc99cd72e7b52dbcc5cb954179865bb3aa3` (`linux/arm64`, rebuilt from the current `docparse-mcp-server.mjs` and `grobid-adapter.mjs`). The image is 1,409,533,029 compressed bytes in 26 layers, of which the 20 layers of `env-gui` are 947,521,515 bytes, so the layer adds 462,011,514 bytes (440.6 MiB); the upstream `grobid/grobid:0.9.1-crf` image it copies from is about 506 MB compressed and is read only at build time. Uncompressed, `/opt/grobid` is 823 MiB and `/opt/java` 158 MiB. Both `tests/smoke.e2e.ts` and `tests/docparse.e2e.ts` passed against this pinned image (175.9 s end-to-end for the born-digital and scanned fixtures under shared machine load, with a JVM start per call in a container with `--network none`, a read-only root, and a 4 GiB limit); GROBID sits at about 3 GiB resident under its default heap, which is why the layer sets 2048 MiB. The smoke test measures the idle container, not a parse. The Docling, MinerU, and olmOCR layers were not built, so no size of theirs is measured.

<a id="further-exploration"></a>
## Further Exploration

- [Environment package](../environment/README.md): `ctx.environments`, `ImageRef`, and the `IMAGE_NOT_PINNED` rule applied at provision.
- [SSH environment provider](../environment-ssh/README.md): the provider that binds hosts instead of images.
- [Agent environments design](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.md): the image and cache decisions behind this package.
- [Evidence ledger](../evidence/README.md): `ctx.evidence.addSource()`, the source addressing, and `agentPathPrefixes` that the document hook relies on.

<a id="model-experience"></a>
## Model Experience

### Environment images

#### What the model sees

No prompt text or tool schemas are registered by this package. The model sees the tools installed in the bound image (`git`, `rg`, `node`, `uv`, `pixi`, and in `env-gui` the browser and document tools) only through the existing shell and file tools.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

### Document-parsing layers

#### What the model sees

The MCP client plugin names the server's tool `mcp__<serverName>__parse_document` (`mcp__docparse__parse_document` by default) with one required parameter, `path` (an absolute path inside `/workspace`), and an optional `engine` limited to the engines of the image. The tool description lists those engines with their file types and limits, states the output location, and marks document text as untrusted content. The result is one text block of JSON: the engine and version, the input path, name, SHA-256, and size, and the output directory, `document.md` and `manifest.json` paths, and the figure, table, reference, and citation counts. The model uses the returned paths to read `document.md`, any table CSV files, and any `references.json` through the ordinary file tools. A failed call returns the error code and a short message without Host paths. This package registers no tool schema itself and no prompt text.

#### Token effect

The schema and description of one tool are part of the request while the MCP server is connected, about 250 tokens with one engine (a four-characters-per-token estimate of the 974-character `tools/list` entry) and about 60 more for each further engine. A call appends one JSON result of about 180 tokens; the parsed text enters the context only when the model reads it.

#### KV Cache effect

The tool list is fixed by the image, so an unchanged server keeps its request prefix. Each result appends after earlier history. An evidence failure appears in the tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The `environment_image` storage domain is not used.** The catalog is a committed file, so no domain or table exists; a deployment that needs per-deployment image records needs an `environment` package change.
- **`env-gpu` GPU access is untested.** The recipe copies the CUDA runtime libraries; passing GPUs through belongs to `environment-docker` (S1-15) and has an owner-local smoke only.
- **Cache contents are not integrity-checked.** `uv` and `pixi` verify their own downloads; the volume itself is trusted within one owner.
- **The helper build downloads a Node 24 executable.** `scripts/build-exe-for-ssh-helper.ts` (pkg SEA) fetches `node-v24.x-linux-<arch>.tar.gz` from nodejs.org and checks it against the published checksums, so the helper bytes are pinned by the Node release the build tool selects, not by a digest in `base-pins.json`; the helper hash is recorded in the image and the image digest in the report. Replacing it changes the helper hash, the `recipeDigest`, and every digest.
- **Only `linux/arm64` of `env-core`, `env-gui`, and `env-docparse-grobid` is built.** The local engine has no amd64 emulation; `env-gpu` and every `linux/amd64` variant are recipes without reports, and the default `platforms` is `[linux/arm64]` for that reason.
- **The pinned digests were built into a local registry that no longer exists.** Push the same manifests to the deployment registry (for example `docker buildx imagetools create`) or rebuild with `REGISTRY` set; a rebuild reproduces the digests only with the same helper file and the same pinned bases.
- **Nothing adds the cache volume automatically.** A caller or charter must list `cachePlan().volume` in the environment request; the Apple container provider does not share owner volumes.
- **Chromium runs with `--no-sandbox`.** Its own sandbox needs user namespaces, which the container drops; the container (read-only root, no capabilities, `no-new-privileges`) is the sandbox, and the smoke test starts it to confirm it stays alive.
- **The managed Chromium policy is fixed in the image.** `env-gui` copies `chromium-policy.json` to `/etc/chromium/policies/managed/orsus-profile.json`, owned by root and read-only, and a smoke tool fails the build when `agent` can write it. `browser-use-env` only reads and checks that file, so changing the policy means rebuilding the image; the file must hold `PROFILE_POLICY` of `browser-use-env` and `EncryptedClientHelloEnabled: false` (a test compares them). Without the second entry Chromium sends an encrypted server name field on every HTTPS connection, and the egress proxy refuses such connections. `browser-use-env` keeps its profile under `/workspace/.chromium-profile`, which needs the workspace volume.
- **`env-core` ships a copy of the scholar MCP bundle.** `images/env-core/scholar-mcp-server.mjs` is `packages/experimental/scholar/lib/mcp-server.js` at the time of the build, installed as `/opt/orsus/scholar-mcp-server.mjs`; refresh the copy and rebuild whenever the scholar bundle changes. A smoke tool runs `node --check` on it. A bundle that contains unprocessed decorators does not parse under plain Node and fails that check; the bundle must be built so that it does.
- **`env-core` carries a terminal smoke check.** `helper-terminal-smoke.mjs` drives `/opt/orsus/helper` through one pseudo-terminal command; it fails when the packed node-pty addon cannot load. The helper loads the addon from `native/node-pty/pty.node` beside it, because a single-executable package otherwise extracts it into `$HOME/.cache`, which a read-only home refuses.
- **GUI services require writable `/tmp` and `/workspace` mounts.** Session files and desktop settings in `/tmp` end with the container; Chromium cookies and settings in `/workspace/.chromium-profile` follow the workspace volume's lifetime.
- **The Docling, MinerU, and olmOCR layers are defined but not built, and only the GROBID layer has an e2e result.** The Colima VM that built the GROBID layer ran out of disk, and CPU PyTorch plus the layout, table, formula, and OCR models of Docling and MinerU are far above the 1 GB limit that the owner set for this machine, so only their recipes, lock files, server configuration, and unit tests exist; the adapters `docling-adapter.py`, `mineru-adapter.py`, and `olmocr-adapter.py` were compiled and never run against the real engines. `tests/docparse.e2e.ts` runs them when `ORSUS_DOCPARSE_E2E_ENGINES` names them (default `grobid`) and `ORSUS_ENV_IMAGE_REGISTRY` serves the images; olmOCR also needs an NVIDIA GPU and its recipe lists `linux/amd64` only. Their catalog entries appear only after a build report exists. `env-docparse-grobid` is rebuilt and pinned to the current parser server (`sha256:d06f519ac8946bb90aa43faf90c88cc99cd72e7b52dbcc5cb954179865bb3aa3`).
- **MinerU is pinned to 2.7.6, not 4.x.** MinerU 4.x is a different product (a document center with a daemon and remote tiers); 2.7.6 with the `pipeline` extra is the local engine that matches this layer's offline, one-process design.
- **The GROBID layer cannot run `pdfalto` on `env-gui`'s glibc without the copied Ubuntu libraries.** `/opt/grobid/compat` carries a loader and libraries that match the upstream image's `linux/arm64` build; a new GROBID release needs its `ldd` list checked again. GROBID restarts for every call (about 20 s) and holds about 2 GiB of heap, so run it in an environment with at least 4 GiB.
- **The content hash is computed inside the environment.** The server hashes the bytes it copied, and the evidence hook trusts that value because the server is part of the digest-pinned image; a hook cannot re-read the file on the Host. The ledger records the path as the agent sees it and accepts only paths under its `agentPathPrefixes` (default `/workspace`), so an environment that mounts the workspace elsewhere needs that setting changed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The sync test compares `images.json` with what `images/reports/*.json` derive. A rebuild that changes a digest must commit its new report, and `ORSUS_IMAGES_WRITE=1` regenerates `images.json`. The opt-in `tests/smoke.e2e.ts` leaves `/home/agent` read-only, checks lazy-service survival and VNC/CDP connections, and removes its containers on completion. Set `ORSUS_ENV_IMAGE_REGISTRY` for catalog digests or `ORSUS_IMAGE_SMOKE_LOCAL=1` for existing `<repository>:local` images.

</details>
