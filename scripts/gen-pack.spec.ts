import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { disposeHosts, host } from '../packages/experimental/bench/tests/support.ts'
import { evaluatePack, exactAnswerGrade, loadPackSuite } from '../packages/experimental/bench/src/index.ts'
import { packNameProblem, registerPack, scaffoldPack } from './gen-pack.ts'

const roots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-pack-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await disposeHosts()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('packNameProblem', () => {
  it('accepts kebab-case names and names the reason for each refusal', () => {
    expect(packNameProblem('ai-research')).toBeUndefined()
    expect(packNameProblem('Bad_Name')).toMatch(/kebab-case/)
    expect(packNameProblem('trailing-')).toMatch(/kebab-case/)
    expect(packNameProblem('a'.repeat(33))).toMatch(/exceeds 32/)
  })

  it('refuses a name that repeats the pack prefix', () => {
    expect(packNameProblem('pack-finance')).toMatch(/pack- prefix/)
  })
})

describe('scaffoldPack', () => {
  it('writes the pack layout as an experimental package with the README trio', () => {
    const root = tempRoot()
    const result = scaffoldPack({ root, name: 'finance' })
    expect(result.directory).toBe('packages/experimental/pack-finance')
    expect(result.files).toEqual(expect.arrayContaining([
      'package.json', 'tsconfig.json', 'cordis.patch.yml', 'image/Dockerfile', 'pixi.toml', 'eval/manifest.json', 'eval/tasks.json',
      'skills/finance-overview/SKILL.md', 'src/index.ts', 'src/suite.ts', 'README.md', 'README.zh.md',
    ]))
    const manifest = JSON.parse(readFileSync(join(root, result.directory, 'package.json'), 'utf8')) as Record<string, unknown>
    expect(manifest).toMatchObject({
      name: '@moonweaveai/cantilune-experimental-pack-finance',
      type: 'module',
      publishConfig: { access: 'public' },
      repository: { directory: 'packages/experimental/pack-finance' },
      peerDependencies: { '@moonweaveai/cordis': 'workspace:~' },
      devDependencies: { '@moonweaveai/cordis': 'workspace:~' },
    })
    const readme = readFileSync(join(root, result.directory, 'README.md'), 'utf8')
    expect(readme).toContain('## Model Experience')
    expect(readme).toContain('## Known Limitations and Deferred Work')
    const suiteSource = readFileSync(join(root, result.directory, 'src/suite.ts'), 'utf8')
    expect(suiteSource).not.toMatch(/\bexport\s+default\s+await\b/)
  })

  it('refuses an invalid name and an existing directory without touching files', () => {
    const root = tempRoot()
    expect(() => { scaffoldPack({ root, name: 'Bad Name' }) }).toThrow(/kebab-case/)
    const existing = join(root, 'packages/experimental/pack-finance')
    mkdirSync(existing, { recursive: true })
    writeFileSync(join(existing, 'package.json'), 'keep')
    expect(() => { scaffoldPack({ root, name: 'finance' }) }).toThrow(/exists already/)
    expect(readFileSync(join(existing, 'package.json'), 'utf8')).toBe('keep')
  })

  it('reports a write failure and leaves no package directory', () => {
    const root = tempRoot()
    mkdirSync(join(root, 'packages'))
    writeFileSync(join(root, 'packages/experimental'), 'a file where the group directory belongs')
    expect(() => { scaffoldPack({ root, name: 'finance' }) }).toThrow()
    expect(readFileSync(join(root, 'packages/experimental'), 'utf8')).toContain('a file')
  })

  it('scaffolds a pack whose evaluation runs through bench without a model call', async () => {
    const root = tempRoot()
    scaffoldPack({ root, name: 'finance' })
    const suite = await loadPackSuite({
      manifest: pathToFileURL(join(root, 'packages/experimental/pack-finance/eval/manifest.json')),
      grade: exactAnswerGrade,
    })
    const h = await host({ suites: [] })
    h.runner.run = request => Promise.resolve({
      sessionId: 'scripted',
      answer: request.context.task.data?.['expected'] ?? '',
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      artifacts: [],
    })
    h.ctx.bench.register(suite)
    const { run, verdict } = await evaluatePack(h.ctx.bench, suite)
    expect(run).toMatchObject({ status: 'complete', taskCount: 1, passed: 1 })
    expect(verdict.passed).toBe(true)
  })
})

describe('registerPack', () => {
  function fixtureRoot(): string {
    const root = tempRoot()
    mkdirSync(join(root, 'scripts'))
    writeFileSync(join(root, 'tsconfig.base.json'), [
      '{', '  "paths": {', '    "@moonweaveai/cantilune-experimental-ptc-runtime-python": ["./x"],',
      '    // BEGIN generated package aliases — pnpm run gen-tsconfig-paths', '  }', '}', '',
    ].join('\n'))
    writeFileSync(join(root, 'tsconfig.host.json'), '{\n  "references": [\n    { "path": "./a" }\n  ]\n}\n')
    writeFileSync(join(root, 'scripts/check-workspace-constraints.ts'),
      "const x = {\n  '@moonweaveai/cantilune-experimental-ptc-runtime-python': ['py/**/*.py'],\n}\n")
    return root
  }

  it('adds the aliases, the project reference, and the published-files entry once', () => {
    const root = fixtureRoot()
    registerPack({ root, name: 'finance' })
    expect(readFileSync(join(root, 'tsconfig.base.json'), 'utf8')).toContain('"@moonweaveai/cantilune-experimental-pack-finance/suite": ["./packages/experimental/pack-finance/src/suite.ts"]')
    expect(readFileSync(join(root, 'tsconfig.host.json'), 'utf8')).toContain('{ "path": "./a" },\n    { "path": "./packages/experimental/pack-finance" }\n')
    expect(readFileSync(join(root, 'scripts/check-workspace-constraints.ts'), 'utf8')).toContain("'@moonweaveai/cantilune-experimental-pack-finance': ['lib/suite.js',")
    expect(() => { registerPack({ root, name: 'finance' }) }).toThrow(/already/)
  })

  it('refuses a root whose anchors are missing and leaves it unchanged', () => {
    const noExtras = fixtureRoot()
    writeFileSync(join(noExtras, 'scripts/check-workspace-constraints.ts'), 'const x = {}\n')
    expect(() => { registerPack({ root: noExtras, name: 'finance' }) }).toThrow(/packageFileExtras/)

    const noAlias = fixtureRoot()
    writeFileSync(join(noAlias, 'tsconfig.base.json'), '{\n  // BEGIN generated package aliases\n}\n')
    expect(() => { registerPack({ root: noAlias, name: 'finance' }) }).toThrow(/hand-written experimental alias/)

    const noReference = fixtureRoot()
    writeFileSync(join(noReference, 'tsconfig.host.json'), '{\n  "references": [\n    { "path": "./a" },\n  ]\n}\n')
    expect(() => { registerPack({ root: noReference, name: 'finance' }) }).toThrow(/final project reference/)
    expect(readFileSync(join(noReference, 'tsconfig.base.json'), 'utf8')).not.toContain('pack-finance')
  })
})
