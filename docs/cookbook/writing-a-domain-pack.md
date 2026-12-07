# Writing a domain pack

English | [中文](writing-a-domain-pack.zh.md)

A domain pack is an experimental package that bundles one domain's tools, environment layer, skills, and evaluation set as files; it registers no plugin of its own. The [research engines note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records why packs stay declarative. `pnpm run gen-pack <name>` writes the layout below and registers the package; the steps replace each placeholder.

## Pack layout

| Path | Content |
|---|---|
| `cordis.patch.yml` | Atoms, MCP servers, and presets the pack adds, as `insert` entries |
| `image/Dockerfile` | `FROM ${PARENT_IMAGE}` (the digest-pinned `env-core` or `env-gui` reference) plus system tools only |
| `pixi.toml`, `pixi.lock` | Language toolchains, resolved over the shared `/cache` volume; `pyproject.toml` and `uv.lock` serve the same role |
| `skills/<skill>/SKILL.md` | Skills in Agent Skills format |
| `eval/manifest.json`, `eval/tasks.json` | The evaluation: suite id, image, preset, thresholds, cost estimate, and tasks |
| `src/index.ts`, `src/suite.ts` | The pack name and the suite module that `bench` loads |
| `README.md`, `README.zh.md`, `README.i18n.yaml` | Capability table, latest evaluation results, Model Experience, and Known Limitations |

## 1. Scaffold the pack

1. Run `pnpm run gen-pack <name>`. The name is lowercase kebab-case without the `pack-` prefix; the package is `@moonweaveai/cantilune-experimental-pack-<name>` in `packages/experimental/pack-<name>`. The generator refuses an invalid name or an existing directory and never overwrites a file.
2. Run `pnpm install` so the workspace links the package, then add a row to the table in `packages/experimental/README.md` and `README.zh.md`.
3. Verify with `pnpm run -s verify-package-meta` and `pnpm run -s verify-package-dependencies`.

## 2. Fill in the layers

1. Add system packages to `image/Dockerfile`; keep language stacks in `pixi.toml` and run `pixi lock`.
2. List the pack's atoms, MCP servers (pinned by digest), and presets in `cordis.patch.yml`.
3. Replace the placeholder skill with the pack's skills. Register role and duty templates through their existing registries, and declare an action class for every sensitive tool.
4. Verify with `pnpm run -s verify-cordis-config`.

## 3. Declare the evaluation

1. Set the manifest `image` to the built pack image's digest-pinned reference. The scaffold's all-zero digest passes validation and names no image.
2. Replace `eval/tasks.json` with the pack's tasks. Each task has an `id` without whitespace or `|`, a `prompt`, and optional `data` the grader reads.
3. Set `thresholds.minPassRate`, `thresholds.maxCostUsd`, and `costPerTaskUsd` from the pack's own first baseline, not from published figures.
4. Replace `exactAnswerGrade` in `src/suite.ts` with the pack's grader when answers are not exact strings.
5. List `<package>/suite` in the `suites` of the bench plugin, then call `evaluatePack(ctx.bench, suite)`. It returns the run and a verdict; a run that did not complete, fell below `minPassRate`, or cost more than `maxCostUsd` fails.
6. Verify with `pnpm exec vitest run packages/experimental/pack-<name>`. The scaffold's test loads the suite and its tasks without a model call.

## 4. Document and check

1. Record capabilities in the README capability table and the latest evaluation results; update the Chinese README at the same lines and run `pnpm run verify-translation-pairing --write packages/experimental/pack-<name>/README.md`.
2. Run the checks of [adding a package](adding-a-package.md) for the new package.
