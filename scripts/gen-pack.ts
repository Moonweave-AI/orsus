/**
 * Scaffold a domain pack as a new experimental workspace package: `pnpm run gen-pack <name>` writes
 * `packages/experimental/pack-<name>` with the layout every pack follows (Cordis patch, image recipe, `pixi`
 * manifest, skills, an `eval/` set that runs through `bench`, and the README trio). The generator only creates
 * files: it refuses an invalid name or an existing package directory and never overwrites a file.
 *
 * @module scripts/gen-pack
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const MAX_NAME_LENGTH = 32
/** Version every experimental package carries until the next release bump. */
const PACKAGE_VERSION = '0.3.0-beta.1'
/** Package files beyond the entry bundle and declarations; `check-workspace-constraints` lists them per package. */
const PACK_PUBLISHED_FILES: readonly string[] = ['lib/suite.js', 'cordis.patch.yml', 'eval', 'image', 'pixi.toml', 'skills']
/** Placeholder pin; the pack image has no digest until `images/build.sh` publishes it. */
const PLACEHOLDER_DIGEST = `sha256:${'0'.repeat(64)}`

/** Result of {@link scaffoldPack}. */
export interface ScaffoldResult {
  /** Repository-relative package directory. */
  readonly directory: string
  /** Package-relative paths of the files written, in write order. */
  readonly files: readonly string[]
}

/**
 * Check a pack name.
 * @param name - the name after the `pack-` prefix.
 * @returns the reason the name is unusable, or `undefined` when it is valid.
 */
export function packNameProblem(name: string): string | undefined {
  if (!NAME_PATTERN.test(name)) return `pack name "${name}" must be lowercase kebab-case (letters, digits, single hyphens, starting with a letter).`
  if (name.length > MAX_NAME_LENGTH) return `pack name "${name}" exceeds ${String(MAX_NAME_LENGTH)} characters.`
  if (name.startsWith('pack-')) return `pack name "${name}" must not repeat the pack- prefix; the directory is packages/experimental/pack-<name>.`
  return undefined
}

/**
 * Produce every file of a scaffolded pack.
 * @param name - valid pack name.
 * @returns file contents keyed by package-relative path.
 */
export function packFiles(name: string): Readonly<Record<string, string>> {
  const pkg = `@moonweaveai/cantilune-experimental-pack-${name}`
  const dir = `packages/experimental/pack-${name}`
  const description = `Domain pack ${name}: a declarative bundle of a Cordis patch, an environment image layer, skills, and an evaluation set that runs through bench`
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`
  const readme = readmeEn(pkg, name, description)
  return {
    'package.json': json({
      name: pkg,
      description,
      version: PACKAGE_VERSION,
      publishConfig: { access: 'public' },
      repository: { type: 'git', url: 'git+https://github.com/Moonweave-AI/cantilune.git', directory: dir },
      type: 'module',
      main: 'lib/index.js',
      types: 'lib/types/index.d.ts',
      exports: {
        '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
        './suite': { types: './lib/types/suite.d.ts', default: './lib/suite.js' },
        './cordis.patch.yml': './cordis.patch.yml',
        './package.json': './package.json',
      },
      files: ['lib/index.js', ...PACK_PUBLISHED_FILES, 'lib/types/**/*.d.ts'],
      license: 'MIT',
      dependencies: { '@moonweaveai/cantilune-experimental-bench': 'workspace:*' },
      peerDependencies: { '@moonweaveai/cordis': 'workspace:~', '@moonweaveai/cantilune-experimental-environment': 'workspace:*' },
      devDependencies: {
        '@moonweaveai/cordis': 'workspace:~',
        '@moonweaveai/cantilune-experimental-environment': 'workspace:*',
        tsdown: '^0.15.0',
        typescript: '^5.8.2',
      },
    }),
    'tsconfig.json': json({
      extends: '../../../tsconfig.base.json',
      compilerOptions: { rootDir: 'src', outDir: 'lib/types' },
      include: ['src'],
      references: [
        { path: '../../../vendor/cosmokit' },
        { path: '../../../vendor/cordis' },
        { path: '../../../vendor/schemastery' },
        { path: '../../util/brand' },
        { path: '../../util/crypto' },
        { path: '../../util/time' },
        { path: '../../util/timeout' },
        { path: '../../llm/llm' },
        { path: '../../storage/storage-domain' },
        { path: '../environment' },
        { path: '../bench' },
      ],
    }),
    'tsdown.config.ts': `import { defineConfig } from 'tsdown'

/** Build the runtime as self-contained package exports: the pack entry and its evaluation suite. */
export default defineConfig([
  {
    entry: ['lib/types/index.js', 'lib/types/suite.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
])
`,
    'src/index.ts': `/**
 * Domain pack ${name}: the Cordis patch, image recipe, skills, and evaluation set ship as package files; this
 * entry names the pack for tooling.
 * @module ${pkg}
 */

/** Pack name, the part of the package name after \`pack-\`. */
export const packName = '${name}'
`,
    'src/suite.ts': `/**
 * Evaluation suite of the ${name} pack, loaded synchronously from \`eval/manifest.json\` (zero module-scope await);
 * list this module in the bench \`suites\` configuration.
 * @module ${pkg}/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { exactAnswerGrade, type BenchTask, type PackEvalManifest, type PackSuite } from '@moonweaveai/cantilune-experimental-bench'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

function loadSuiteSync(manifestUrl: URL): PackSuite {
  const manifest = JSON.parse(readFileSync(fileURLToPath(manifestUrl), 'utf8')) as PackEvalManifest
  const tasksUrl = new URL(manifest.tasks, manifestUrl)
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }) => {
      const tasks = JSON.parse(await readFile(tasksUrl, 'utf8')) as BenchTask[]
      return limit === undefined ? tasks : tasks.slice(0, limit)
    },
    grade: exactAnswerGrade,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The pack suite: tasks and thresholds from \`eval/\`, graded by exact answer until the pack adds its own grader. */
const suite: PackSuite = loadSuiteSync(MANIFEST_URL)
export default suite
`,
    'tests/suite.spec.ts': `import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite from '../src/suite.ts'

describe('the ${name} pack', () => {
  it('names itself and declares an evaluation suite with its thresholds and tasks', async () => {
    expect(packName).toBe('${name}')
    expect(suite).toMatchObject({ id: 'pack-${name}', thresholds: { minPassRate: 1 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBeGreaterThan(0)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeGreaterThanOrEqual(0)
  })
})
`,
    'cordis.patch.yml': `# Profile overlay of the ${name} pack: add its atoms, MCP servers, and presets as \`insert\` entries.
# The pack ships no entries yet.
[]
`,
    'image/Dockerfile': `# syntax=docker/dockerfile:1.7
# Image layer of the ${name} pack: system tools only. Language stacks come from the pixi or uv lockfiles
# over the shared /cache volume. PARENT_IMAGE is the digest-pinned env-core or env-gui reference from the catalog.
ARG PARENT_IMAGE
FROM \${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

# Add system packages here, in one RUN that cleans /var/lib/apt/lists.

USER agent
`,
    'pixi.toml': `# Toolchain of the ${name} pack. Run \`pixi lock\` after adding dependencies and commit pixi.lock; the lock is
# resolved over the shared /cache volume.
[workspace]
name = "pack-${name}"
channels = ["conda-forge"]
platforms = ["linux-64", "linux-aarch64"]

[dependencies]
`,
    [`skills/${name}-overview/SKILL.md`]: `---
name: ${name}-overview
description: Orient work in the ${name} domain by listing the pack's tools, checks, and evaluation set. Use when a task falls in the ${name} domain.
---

# ${name} overview

Replace this skill with the pack's real skills, one directory each, in Agent Skills format.
`,
    'eval/manifest.json': json({
      suite: `pack-${name}`,
      version: '1',
      image: `cantilune/pack-${name}@${PLACEHOLDER_DIGEST}`,
      setup: '',
      preset: { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: PACKAGE_VERSION, patches: [] },
      tasks: 'tasks.json',
      thresholds: { minPassRate: 1, maxCostUsd: 1 },
      costPerTaskUsd: 0.1,
    }),
    'eval/tasks.json': json([{ id: 'smoke', prompt: 'Reply with the single word ok.', data: { expected: 'ok' } }]),
    'README.md': readme,
    'README.zh.md': readmeZh(pkg, name),
  }
}

/**
 * Write a scaffolded pack under a repository root.
 * @param options - repository root and pack name.
 * @param options.root - absolute repository root; the package directory is `packages/experimental/pack-<name>`.
 * @param options.name - pack name without the `pack-` prefix.
 * @returns the package directory and the files written.
 * @throws Error when the name is invalid or the package directory exists already; nothing is written then. A failed
 *   write removes the directory this call created.
 */
export function scaffoldPack(options: { readonly root: string; readonly name: string }): ScaffoldResult {
  const problem = packNameProblem(options.name)
  if (problem !== undefined) throw new Error(`gen-pack: ${problem}`)
  const directory = `packages/experimental/pack-${options.name}`
  const target = join(options.root, directory)
  if (existsSync(target)) throw new Error(`gen-pack: ${directory} exists already; nothing was written.`)
  const files = packFiles(options.name)
  try {
    for (const [path, contents] of Object.entries(files)) {
      const file = join(target, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, contents, { flag: 'wx' })
    }
  } catch (error: unknown) {
    rmSync(target, { recursive: true, force: true })
    throw error
  }
  return { directory, files: Object.keys(files) }
}

/**
 * Register a scaffolded pack in the root TypeScript configuration: the source aliases of its entry and suite in
 * `tsconfig.base.json` (after the last hand-written experimental alias) and its project reference in
 * `tsconfig.host.json` (as the last reference).
 * @param options - repository root and pack name.
 * @param options.root - absolute repository root.
 * @param options.name - pack name without the `pack-` prefix.
 * The package file list also registers in `scripts/check-workspace-constraints.ts`, which keys published extras by name.
 * @throws Error when an anchor line is missing or the pack is registered already; no file changes then.
 */
export function registerPack(options: { readonly root: string; readonly name: string }): void {
  const alias = `@moonweaveai/cantilune-experimental-pack-${options.name}`
  const directory = `./packages/experimental/pack-${options.name}`
  const basePath = join(options.root, 'tsconfig.base.json')
  const hostPath = join(options.root, 'tsconfig.host.json')
  const base = readFileSync(basePath, 'utf8').split('\n')
  const host = readFileSync(hostPath, 'utf8').split('\n')
  const constraintsPath = join(options.root, 'scripts/check-workspace-constraints.ts')
  const constraints = readFileSync(constraintsPath, 'utf8').split('\n')
  const extrasAnchor = constraints.findIndex(line => line.includes("'@moonweaveai/cantilune-experimental-ptc-runtime-python': ['py/**/*.py'],"))
  if (extrasAnchor < 0) throw new Error('gen-pack: check-workspace-constraints.ts has no packageFileExtras anchor to insert after.')
  if (base.some(line => line.includes(`"${alias}"`))) throw new Error(`gen-pack: ${alias} is in tsconfig.base.json already.`)
  const marker = base.findIndex(line => line.includes('// BEGIN generated package aliases'))
  let anchor = -1
  for (let index = 0; index < marker; index += 1) if (base[index]?.includes('"@moonweaveai/cantilune-experimental-')) anchor = index
  if (anchor < 0) throw new Error('gen-pack: tsconfig.base.json has no hand-written experimental alias to insert after.')
  const last = host.findLastIndex(line => line.trim().startsWith('{ "path":'))
  if (last < 0 || host[last]?.trim().endsWith(',')) throw new Error('gen-pack: tsconfig.host.json has no final project reference to append after.')
  base.splice(anchor + 1, 0,
    `      "${alias}": ["${directory}/src"],`,
    `      "${alias}/suite": ["${directory}/src/suite.ts"],`)
  host[last] = `${host[last]},`
  host.splice(last + 1, 0, `    { "path": "${directory}" }`)
  constraints.splice(extrasAnchor + 1, 0, `  '${alias}': [${PACK_PUBLISHED_FILES.map(file => `'${file}'`).join(', ')}],`)
  writeFileSync(constraintsPath, constraints.join('\n'))
  writeFileSync(basePath, base.join('\n'))
  writeFileSync(hostPath, host.join('\n'))
}

function readmeEn(pkg: string, name: string, description: string): string {
  return `---
description: "${description}."
kind: "package-reference"
---

# ${pkg}

English | [中文](README.zh.md)

## Summary

Domain pack ${name}: a declarative bundle with a Cordis patch, an environment image layer, a \`pixi\` manifest, skills, and an evaluation set that \`bench\` runs. It registers no plugin and no model tools of its own. Choose it to give agents tools and checked skills for the ${name} domain.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this pack for agents that work in the ${name} domain. Add \`cordis.patch.yml\` to the agent's profile and list \`${pkg}/suite\` in the \`suites\` of \`@moonweaveai/cantilune-experimental-bench\` to measure it.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Atoms, MCP servers, presets | \`cordis.patch.yml\` | none yet |
| System tools | \`image/Dockerfile\` | none yet |
| Language toolchain | \`pixi.toml\` | no dependencies |
| Skills | \`skills/\` | one placeholder |
| Evaluation | \`eval/\` | one placeholder task |

### Latest evaluation results

None recorded; the evaluation holds one placeholder task.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

\`eval/manifest.json\` declares the suite id, version, image, setup script, preset, tasks file, thresholds, and the upper-bound cost of one task. \`src/suite.ts\` loads it with \`loadPackSuite\` and grades by exact answer. \`evaluatePack\` runs the suite through \`ctx.bench\` and compares the run with \`thresholds\`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend this scaffold.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.

<a id="model-experience"></a>
## Model Experience

### ${name} pack

#### What the model sees

The scaffold adds no prompt text and no model tools. Once \`cordis.patch.yml\` lists entries, each entry's package documents what it adds; skills under \`skills/\` appear through the skill loader only after the pack installs them.

#### Token effect

Zero direct token effect until the patch lists entries.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Placeholders only.** The patch, image, \`pixi\` manifest, skill, and evaluation task are placeholders; the pack grants no capability until they are replaced.
- **The image pin is a placeholder.** \`eval/manifest.json\` names \`cantilune/pack-${name}\` with an all-zero digest until the image is built and its digest recorded.
- **No \`pixi.lock\`.** Run \`pixi lock\` after adding dependencies.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
`
}

function readmeZh(pkg: string, name: string): string {
  return `---
description: "领域包 ${name}：由 Cordis 补丁、环境镜像层、技能和由 bench 运行的评测集组成的声明式组合。"
kind: "package-reference"
---

# ${pkg}

[English](README.md) | 中文

## 概述

领域包 ${name}：由 Cordis 补丁、环境镜像层、\`pixi\` 清单、技能和由 \`bench\` 运行的评测集组成的声明式组合。它不注册插件，也不注册自己的模型工具。需要为智能体提供 ${name} 领域的工具和经过检验的技能时选用。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选用

适用于在 ${name} 领域工作的智能体。把 \`cordis.patch.yml\` 加入智能体的配置，并在 \`@moonweaveai/cantilune-experimental-bench\` 的 \`suites\` 中列出 \`${pkg}/suite\` 来度量它。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 原子能力、MCP 服务器、预设 | \`cordis.patch.yml\` | 暂无 |
| 系统工具 | \`image/Dockerfile\` | 暂无 |
| 语言工具链 | \`pixi.toml\` | 无依赖 |
| 技能 | \`skills/\` | 一个占位 |
| 评测 | \`eval/\` | 一个占位任务 |

### 最新评测结果

暂无记录；评测集只有一个占位任务。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

\`eval/manifest.json\` 声明套件 id、版本、镜像、setup 脚本、预设、任务文件、阈值和单个任务的成本上限。\`src/suite.ts\` 用 \`loadPackSuite\` 加载它，并按答案完全匹配评分。\`evaluatePack\` 通过 \`ctx.bench\` 运行该套件，并把运行结果与 \`thresholds\` 比较。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展本脚手架。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。

<a id="model-experience"></a>
## 模型体验

### ${name} 包

#### 模型看到什么

脚手架不添加提示文本，也不添加模型工具。\`cordis.patch.yml\` 列出条目后，每个条目所属的包说明它添加了什么；\`skills/\` 下的技能只有在包安装后才通过技能加载器出现。

#### Token 影响

补丁列出条目之前没有直接的 token 影响。

#### KV 缓存影响

本包不追加或修改系统提示词或之前的会话消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **只有占位内容。** 补丁、镜像、\`pixi\` 清单、技能和评测任务都是占位；替换之前本包不提供任何能力。
- **镜像固定值是占位。** \`eval/manifest.json\` 引用 \`cantilune/pack-${name}\`，其摘要为全零，直到镜像构建并记录摘要。
- **没有 \`pixi.lock\`。** 添加依赖后运行 \`pixi lock\`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
`
}

/** Run the CLI: scaffold the named pack, record its README translation hashes, and print the follow-up commands. */
function main(): void {
  const [name, ...rest] = process.argv.slice(2)
  if (name === undefined || rest.length > 0) {
    console.error('usage: pnpm run gen-pack <name>   (writes packages/experimental/pack-<name>)')
    process.exitCode = 1
    return
  }
  try {
    const result = scaffoldPack({ root: ROOT, name })
    registerPack({ root: ROOT, name })
    const readme = `${result.directory}/README.md`
    const pairing = spawnSync(process.execPath, ['--import', 'tsx/esm', resolve(ROOT, 'scripts/verify-translation-pairing.ts'), '--write', readme], { cwd: ROOT, stdio: 'inherit' })
    if (pairing.status !== 0) throw new Error(`gen-pack: recording README translation hashes failed; run: pnpm run verify-translation-pairing --write ${readme}`)
    console.log(`gen-pack: wrote ${String(result.files.length)} files to ${result.directory}.`)
    console.log('Next: pnpm install; add a row for the pack to the table in packages/experimental/README.md and README.zh.md.')
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

if (import.meta.main) main()
