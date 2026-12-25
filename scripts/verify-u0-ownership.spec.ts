import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkU0Ownership } from './verify-u0-ownership.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function makeTempRepo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'orsus-u0-ownership-'))
  tempDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  return root
}

function baseRepo(): Record<string, string> {
  return {
    'apps/cli/package.json': JSON.stringify({
      name: '@moonweaveai/orsus',
      bin: { orsus: 'lib/bin.js' },
    }),
    'packages/boot/app-boot/src/profile.ts': [
      "export const DEFAULT_PROFILE_BUNDLES: readonly string[] = ['@moonweaveai/orsus-base']",
      "export const WORKSPACE_BUNDLES: readonly string[] = ['@moonweaveai/orsus-experimental-org-system-profile']",
      "const COVERED_BY_WORKSPACE_BUNDLES: ReadonlySet<string> = new Set(['@moonweaveai/orsus-experimental-agent-team-profile'])",
      'export const OPTIONAL_BUNDLES: readonly string[] = []',
    ].join('\n'),
    'packages/experimental/agent-team-profile/package.json': JSON.stringify({
      name: '@moonweaveai/orsus-experimental-agent-team-profile',
      orsus: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'packages/experimental/org-system-profile/package.json': JSON.stringify({
      name: '@moonweaveai/orsus-experimental-org-system-profile',
      orsus: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'packages/session/session-format-v3-to-v4/package.json': JSON.stringify({
      name: '@moonweaveai/orsus-session-format-v3-to-v4',
      orsus: { sessionFormatMigration: { from: 3, to: 4 } },
    }),
    'packages/session/session-format-v3-to-v4/src/index.ts': 'export function sessionFormatV3ToV4() { return null }\n',
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('verify-u0-ownership', () => {
  it('passes on a clean synthetic repository with an empty allowlist', () => {
    const root = makeTempRepo(baseRepo())
    const result = checkU0Ownership(root, { allowlist: [] })
    expect(result.violations).toEqual([])
    expect(result.staleAllowlist).toEqual([])
  })

  it('passes on the live repository with an empty baseline allowlist', () => {
    const result = checkU0Ownership(REPO_ROOT)
    expect(result.violations).toEqual([])
    expect(result.staleAllowlist).toEqual([])
    expect(result.matchedAllowlist).toEqual([])
  })

  it('U0-G01 rejects duplicate package names and duplicate service providers', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/core/a/package.json': JSON.stringify({ name: '@moonweaveai/dup' }),
      'packages/core/b/package.json': JSON.stringify({ name: '@moonweaveai/dup' }),
      'packages/core/a/src/index.ts': "class A { constructor(ctx) { super(ctx, 'uniqueThing') } }\n",
      'packages/core/b/src/index.ts': "class B { constructor(ctx) { super(ctx, 'uniqueThing') } }\n",
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g01 = result.violations.filter(v => v.rule === 'U0-G01')
    expect(g01.some(v => v.key === 'duplicate-package-name:@moonweaveai/dup')).toBe(true)
    expect(g01.some(v => v.key === 'duplicate-service:uniqueThing:packages/core/a')).toBe(true)
    expect(g01.some(v => v.key === 'duplicate-service:uniqueThing:packages/core/b')).toBe(true)
  })

  it('U0-G02 rejects unlisted overlapping profile bundles', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/second-org-profile/package.json': JSON.stringify({
        name: '@moonweaveai/orsus-experimental-second-org-profile',
        orsus: { bundle: { patch: './cordis.patch.yml' } },
      }),
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    expect(result.violations.some(v =>
      v.rule === 'U0-G02' && v.key === 'unlisted-profile:packages/experimental/second-org-profile')).toBe(true)
  })

  it('U0-G03 rejects tracked bytecode, lab imports, ui-v3/memory-system imports, and forbidden symlinks', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'memory-system/scripts/foo.pyc': 'bin',
      'packages/client/ui-primitives/src/lab/Button.tsx': 'export const Button = () => null\n',
      'packages/client/ui-widget/src/index.ts': "export const load = () => import('packages/client/ui-primitives/src/lab/Button.tsx')\n",
      'packages/core/bad-proto/src/index.ts': "import x from '../ui-v3/card.ts'\nexport { x }\n",
      'packages/core/bad-mem/src/index.ts': "import y from '../../memory-system/eval/run.ts'\nexport { y }\n",
      'packages/client/ui-primitives/src/index.ts': "export * as lab from './kit/index.ts'\n",
      'packages/client/ui-primitives/src/avatar/Avatar.tsx': 'export const Avatar = () => null\n',
      'packages/client/ui-primitives/src/kit/Button.tsx': 'export const Button = () => null\n',
    })
    symlinkSync('../ui-v3/lab', join(root, 'packages/client/ui-widget/bad-link'))
    const result = checkU0Ownership(root, { allowlist: [] })
    const g03 = result.violations.filter(v => v.rule === 'U0-G03').map(v => v.key)
    expect(g03).toContain('tracked-pyc:memory-system/scripts/foo.pyc')
    expect(g03).toContain('lab-dir:packages/client/ui-primitives/src/lab')
    expect(g03).toContain('lab-import:packages/client/ui-widget/src/index.ts')
    expect(g03).toContain('forbidden-import:packages/core/bad-proto/src/index.ts')
    expect(g03).toContain('forbidden-import:packages/core/bad-mem/src/index.ts')
    expect(g03).toContain('lab-export:packages/client/ui-primitives/src/index.ts')
    expect(g03).toContain('dup-primitive:packages/client/ui-primitives/src/avatar/Avatar.tsx')
    expect(g03).toContain('dup-primitive:packages/client/ui-primitives/src/kit/Button.tsx')
    expect(g03).toContain('forbidden-symlink:packages/client/ui-widget/bad-link')
  })

  it('U0-G04 rejects legacy CSS token prefixes in product stylesheets', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/client/ui-sample/src/style.css': '.row { color: var(--lab-ink); background: var(--dsh-bg); }\n',
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    expect(result.violations.some(v =>
      v.rule === 'U0-G04' && v.key === 'css-legacy-prefix:packages/client/ui-sample/src/style.css')).toBe(true)
  })

  it('U0-G05 rejects duplicate inbox surfaces and duplicate spaces navigation ids', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/client-ui-comms/src/inbox/InboxPage.tsx': 'export const InboxPage = () => null\n',
      'packages/client/a/src/index.ts': "register({ id: 'spaces' })\n",
      'packages/client/b/src/index.ts': "register({ id: 'spaces' })\n",
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g05 = result.violations.filter(v => v.rule === 'U0-G05').map(v => v.key)
    expect(g05).toContain('duplicate-inbox:packages/experimental/client-ui-comms/src/inbox')
    expect(g05).toContain('duplicate-spaces-nav:packages/client/a/src/index.ts')
    expect(g05).toContain('duplicate-spaces-nav:packages/client/b/src/index.ts')
  })

  it('U0-G06 rejects retired memory-sqlite imports and duplicate domain writers', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/consumer/src/index.ts': "import '@moonweaveai/orsus-experimental-memory-sqlite'\n",
      'packages/experimental/workspace-work/src/automations.ts': 'export const run = (metaByRule: Map<string, string>, id: string) => metaByRule.delete(id)\n',
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g06 = result.violations.filter(v => v.rule === 'U0-G06').map(v => v.key)
    expect(g06).toContain('retired-engine-ref:packages/experimental/consumer/src/index.ts')
    expect(g06).not.toContain('duplicate-writer:packages/experimental/workspace-work/src/automations.ts')

    const dirtyAutomations = [
      'const x = new Changes(domain)\n',
      'const y = localPlan()\n',
      'const z = ACCESS.schedule\n',
      'table.put(k, v)\n',
      'other.delete(k)\n',
    ]
    for (const snippet of dirtyAutomations) {
      const bad = makeTempRepo({
        ...baseRepo(),
        'packages/experimental/workspace-work/src/automations.ts': snippet,
      })
      const badResult = checkU0Ownership(bad, { allowlist: [] })
      expect(badResult.violations.map(v => v.key))
        .toContain('duplicate-writer:packages/experimental/workspace-work/src/automations.ts')
    }

    const badLegacy = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/automations/src/legacy.ts': 'export const write = (m: Map<string, string>) => m.set("a", "b")\n',
      'packages/experimental/workspace-comms/src/swarm-history.ts': 'export const sql = "INSERT INTO messages VALUES (1)"\n',
    })
    const badLegacyG06 = checkU0Ownership(badLegacy, { allowlist: [] })
      .violations.filter(v => v.rule === 'U0-G06').map(v => v.key)
    expect(badLegacyG06).toContain('duplicate-writer:packages/experimental/automations/src/legacy.ts')
    expect(badLegacyG06).toContain('duplicate-writer:packages/experimental/workspace-comms/src/swarm-history.ts')

    const cleanGuards = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/automations/src/legacy.ts': '// cache.set("x", 1) never runs\nexport const adapt = () => ({})\n',
      'packages/experimental/workspace-comms/src/swarm-history.ts': 'export const read = () => "SELECT id FROM messages"\n',
    })
    const cleanG06 = checkU0Ownership(cleanGuards, { allowlist: [] })
      .violations.filter(v => v.rule === 'U0-G06').map(v => v.key)
    expect(cleanG06).toEqual([])
  })

  it('U0-G07 rejects unmanaged standalone package-lock.json services', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'services/evil-worker/package-lock.json': '{"lockfileVersion":3}\n',
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    expect(result.violations.some(v =>
      v.rule === 'U0-G07' && v.key === 'standalone-lockfile:services/evil-worker/package-lock.json')).toBe(true)
  })

  it('U0-G08 rejects legacy dsh keys, unauthorized bins, script fallbacks, and machine-absolute paths', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/core/legacy/package.json': JSON.stringify({
        name: '@moonweaveai/legacy',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        bin: { rogue: './bin.js' },
      }),
      'packages/core/legacy/config.json': JSON.stringify({ home: '/Users/alice/secret' }),
      'scripts/bad-reader.ts': `${['export const read = (m: any) => m.orsus ?? m', 'dsh'].join('.')}\n`,
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g08 = result.violations.filter(v => v.rule === 'U0-G08').map(v => v.key)
    expect(g08).toContain('legacy-dsh-manifest-key:packages/core/legacy/package.json')
    expect(g08).toContain('unauthorized-bin:packages/core/legacy/package.json')
    expect(g08).toContain('machine-abs-path:packages/core/legacy/config.json')
    expect(g08).toContain('script-dsh-fallback:scripts/bad-reader.ts')
  })

  it('U0-G09 rejects runnable or mutating mandatory historical migrations', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/session/session-format-v3-to-v4/package.json': JSON.stringify({
        name: '@moonweaveai/orsus-session-format-v3-to-v4',
        bin: { migrate: './lib/bin.js' },
        orsus: { sessionFormatMigration: { from: 3, to: 4 } },
      }),
      'packages/session/session-format-v3-to-v4/src/index.ts': [
        "import { writeFileSync } from 'node:fs'",
        'export function apply() { writeFileSync("session.v2.jsonl", "") }',
      ].join('\n'),
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g09 = result.violations.filter(v => v.rule === 'U0-G09').map(v => v.key)
    expect(g09).toContain('hist-migration-bin:packages/session/session-format-v3-to-v4/package.json')
    expect(g09).toContain('hist-migration-runnable:packages/session/session-format-v3-to-v4/src/index.ts')
    expect(g09).toContain('hist-migration-writes:packages/session/session-format-v3-to-v4/src/index.ts')
  })

  it('U0-G10 rejects self-approval and Escape-to-approve ReviewCard while allowing safe comments', () => {
    const root = makeTempRepo({
      ...baseRepo(),
      'packages/experimental/capability-catalog/src/plugin-installer.ts':
        "await inbox.decide(posted.id, 'approved', human)\n",
      'packages/experimental/ui-bad/src/ReviewCard.tsx':
        "function k(event) { if (event.key === 'Escape') { onApprove(id) } }\n",
      'packages/experimental/ui-good/src/ReviewCard.tsx':
        "// Escape never approves\nfunction k(event) { if (event.key === 'Escape') { event.preventDefault(); return } }\n",
    })
    const result = checkU0Ownership(root, { allowlist: [] })
    const g10 = result.violations.filter(v => v.rule === 'U0-G10').map(v => v.key)
    expect(g10).toContain('self-approve:packages/experimental/capability-catalog/src/plugin-installer.ts')
    expect(g10).toContain('review-card-escape-approve:packages/experimental/ui-bad/src/ReviewCard.tsx')
    expect(g10).not.toContain('review-card-escape-approve:packages/experimental/ui-good/src/ReviewCard.tsx')
  })

  it('enforces shrinking allowlist hygiene: stale, duplicate, and unknown deleteInTask fail', () => {
    const root = makeTempRepo(baseRepo())
    const result = checkU0Ownership(root, {
      allowlist: [
        { rule: 'U0-G04', key: 'css-legacy-prefix:gone.css', deleteInTask: 'L01', reason: 'stale test' },
        { rule: 'U0-G04', key: 'css-legacy-prefix:gone.css', deleteInTask: 'L01', reason: 'dup test' },
        { rule: 'U0-G04', key: 'css-legacy-prefix:bad.css', deleteInTask: 'FAKE99', reason: 'invalid task' },
      ],
    })
    expect(result.staleAllowlist.length).toBeGreaterThan(0)
    expect(result.violations.some(v => v.key === 'duplicate-allowlist-entry:css-legacy-prefix:gone.css')).toBe(true)
    expect(result.violations.some(v => v.key === 'invalid-allowlist-task:css-legacy-prefix:bad.css')).toBe(true)
  })
})
