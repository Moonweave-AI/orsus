import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS_HOME_DIR_NAME,
  AGENTS_HOME_ENV,
  ORSUS_AGENTS_HOME_ENV,
  ORSUS_HOME_DIR_NAME,
  ORSUS_HOME_ENV,
  DEFAULT_AGENTS_HOME_DISPLAY,
  DEFAULT_ORSUS_HOME_DISPLAY,
  LEGACY_AGENTS_HOME_ENV,
  LEGACY_CANTILUNE_HOME_DIR_NAME,
  LEGACY_CANTILUNE_HOME_DISPLAY,
  LEGACY_ORSUS_HOME_DIR_NAME,
  LEGACY_ORSUS_HOME_DISPLAY,
  LEGACY_ORSUS_HOME_ENV,
  ORSUS_USER_DATA_DIR_NAMES,
  agentsHomeDisplay,
  assertUserDataDecoupledFromRuntime,
  canonicalizeWatchPath,
  orsusBackupsPath,
  orsusCachePath,
  orsusHomeDisplay,
  orsusHomePath,
  defaultAgentsHome,
  defaultOrsusHome,
  expandHomePath,
  hasOrsusUserData,
  isPathInsideDirectory,
  legacyCantiluneHome,
  legacyDshHome,
  mergeLegacyHomeIntoOrsusHome,
  mergeLegacyHomeOnce,
  resolveAgentsHome,
  resolveOrsusHome,
} from '@moonweaveai/orsus-home-paths'

const isolatedHome = await mkdtemp(join(tmpdir(), 'orsus-home-paths-'))

beforeEach(() => {
  vi.stubEnv('HOME', isolatedHome)
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', isolatedHome)
  vi.stubEnv('ORSUS_HOME', undefined)
  vi.stubEnv('DSH_HOME', undefined)
  vi.stubEnv('ORSUS_AGENTS_HOME', undefined)
  vi.stubEnv('DSH_AGENTS_HOME', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(async () => {
  await rm(isolatedHome, { recursive: true, force: true })
})

describe('Orsus path helpers', () => {
  it('owns the shared default home constants and compatibility aliases', () => {
    expect(ORSUS_HOME_DIR_NAME).toBe('.orsus')
    expect(LEGACY_ORSUS_HOME_DIR_NAME).toBe('.dsh')
    expect(DEFAULT_ORSUS_HOME_DISPLAY).toBe('~/.orsus')
    expect(LEGACY_ORSUS_HOME_DISPLAY).toBe('~/.dsh')
    expect(ORSUS_HOME_ENV).toBe('ORSUS_HOME')
    expect(LEGACY_ORSUS_HOME_ENV).toBe('DSH_HOME')
    expect(ORSUS_AGENTS_HOME_ENV).toBe('ORSUS_AGENTS_HOME')
    expect(AGENTS_HOME_ENV).toBe('ORSUS_AGENTS_HOME')
    expect(LEGACY_AGENTS_HOME_ENV).toBe('DSH_AGENTS_HOME')
    expect(defaultOrsusHome()).toBe(join(homedir(), '.orsus'))
    expect(legacyDshHome()).toBe(join(homedir(), '.dsh'))
    expect(defaultOrsusHome('/custom-home')).toBe(join('/custom-home', '.orsus'))
    expect(legacyDshHome('/custom-home')).toBe(join('/custom-home', '.dsh'))
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/.orsus')).toBe(join(homedir(), '.orsus'))
    expect(expandHomePath('~\\.orsus')).toBe(join(homedir(), '.orsus'))
    expect(expandHomePath('/tmp/.orsus')).toBe('/tmp/.orsus')
    expect(expandHomePath('~other/.orsus')).toBe('~other/.orsus')
  })

  it('resolves explicit path before ORSUS_HOME, DSH_HOME, and the default', () => {
    const orsusEnvHome = join(homedir(), 'env-orsus')
    const dshEnvHome = join(homedir(), 'env-dsh')

    expect(resolveOrsusHome('/tmp/explicit-home', { ORSUS_HOME: '~/env-orsus', DSH_HOME: '~/env-dsh' }))
      .toBe(resolve('/tmp/explicit-home'))
    expect(resolveOrsusHome(undefined, { ORSUS_HOME: '~/env-orsus', DSH_HOME: '~/env-dsh' }))
      .toBe(orsusEnvHome)
    expect(resolveOrsusHome(undefined, { ORSUS_HOME: '  ', DSH_HOME: '~/env-dsh' }))
      .toBe(dshEnvHome)
    expect(resolveOrsusHome(undefined, { DSH_HOME: '~/env-dsh' })).toBe(dshEnvHome)
    expect(resolveOrsusHome(undefined, {})).toBe(resolve(defaultOrsusHome()))
  })

  it('treats empty or whitespace-only ORSUS_HOME and DSH_HOME as unset', () => {
    expect(resolveOrsusHome(undefined, { ORSUS_HOME: '', DSH_HOME: '' })).toBe(resolve(defaultOrsusHome()))
    expect(resolveOrsusHome(undefined, { ORSUS_HOME: '   ', DSH_HOME: '   ' })).toBe(resolve(defaultOrsusHome()))
  })

  it('falls back from ~/.orsus to ~/.dsh only when ~/.orsus is absent and ~/.dsh exists', async () => {
    const tempOsHome = await mkdtemp(join(tmpdir(), 'orsus-fallback-'))
    const envWithHome = process.platform === 'win32' ? { USERPROFILE: tempOsHome } : { HOME: tempOsHome }
    try {
      // 1. Neither exists -> .orsus
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.orsus')))

      // 2. Only .dsh exists -> .dsh
      await mkdir(join(tempOsHome, '.dsh'))
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.dsh')))

      // 3. Both exist -> .orsus
      await mkdir(join(tempOsHome, '.orsus'))
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.orsus')))

      // 4. Only .orsus exists -> .orsus
      await rm(join(tempOsHome, '.dsh'), { recursive: true, force: true })
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.orsus')))
    } finally {
      await rm(tempOsHome, { recursive: true, force: true })
    }
  })

  it('joins child segments onto the resolved home', () => {
    vi.stubEnv('ORSUS_HOME', '~/env-orsus')
    expect(orsusHomePath()).toBe(join(homedir(), 'env-orsus'))
    expect(orsusHomePath('storages', 'cache')).toBe(join(homedir(), 'env-orsus', 'storages', 'cache'))
  })

  it('labels a resolved home by whether it is the default, legacy, or custom root', () => {
    expect(orsusHomeDisplay(resolve(defaultOrsusHome()))).toBe('~/.orsus')
    expect(orsusHomeDisplay(resolve(legacyDshHome()))).toBe('~/.dsh')
    expect(orsusHomeDisplay(resolve(legacyCantiluneHome()))).toBe('~/.cantilune')
    expect(orsusHomeDisplay('/some/other/root')).toBe('$ORSUS_HOME')
    expect(LEGACY_CANTILUNE_HOME_DIR_NAME).toBe('.cantilune')
    expect(LEGACY_CANTILUNE_HOME_DISPLAY).toBe('~/.cantilune')
    expect(ORSUS_USER_DATA_DIR_NAMES).toContain('backups')
  })

  it('prevents an empty or stub ~/.orsus from orphaning populated ~/.dsh or ~/.cantilune', async () => {
    const tempOsHome = await mkdtemp(join(tmpdir(), 'orsus-orphan-guard-'))
    const envWithHome = process.platform === 'win32' ? { USERPROFILE: tempOsHome } : { HOME: tempOsHome }
    try {
      const orsusDir = join(tempOsHome, '.orsus')
      const dshDir = join(tempOsHome, '.dsh')
      const cantiluneDir = join(tempOsHome, '.cantilune')

      // Empty .orsus + populated .cantilune -> resolves .cantilune
      await mkdir(orsusDir, { recursive: true })
      await mkdir(join(orsusDir, 'cache'), { recursive: true })
      await writeFile(join(orsusDir, 'cache', 'temp.bin'), 'cache-only')
      await mkdir(join(orsusDir, 'profiles', 'desktop'), { recursive: true })
      await writeFile(join(orsusDir, 'profiles', 'desktop', 'lock'), '12345')
      await mkdir(join(cantiluneDir, 'storages'), { recursive: true })
      await writeFile(join(cantiluneDir, 'storages', 'orsus.sqlite'), 'sqlite-data')

      expect(hasOrsusUserData(orsusDir)).toBe(false)
      expect(hasOrsusUserData(cantiluneDir)).toBe(true)
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(cantiluneDir))

      // Empty .orsus + populated .dsh + populated .cantilune -> prefers .dsh over .cantilune
      await mkdir(join(dshDir, 'sessions'), { recursive: true })
      await writeFile(join(dshDir, 'sessions', 'session-1.jsonl'), '{}\n')
      expect(hasOrsusUserData(dshDir)).toBe(true)
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(dshDir))

      // Populated .orsus takes priority over both legacy homes
      await mkdir(join(orsusDir, 'memory'), { recursive: true })
      await writeFile(join(orsusDir, 'memory', 'memory.sqlite'), 'mem-data')
      expect(hasOrsusUserData(orsusDir)).toBe(true)
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(orsusDir))
    } finally {
      await rm(tempOsHome, { recursive: true, force: true })
    }
  })

  it('recognizes root config files and falls back to empty .cantilune when .orsus and .dsh are absent', async () => {
    const tempOsHome = await mkdtemp(join(tmpdir(), 'orsus-cantilune-'))
    const envWithHome = process.platform === 'win32' ? { USERPROFILE: tempOsHome } : { HOME: tempOsHome }
    try {
      const cantiluneDir = join(tempOsHome, '.cantilune')
      await mkdir(cantiluneDir, { recursive: true })
      expect(hasOrsusUserData(cantiluneDir)).toBe(false)
      expect(resolveOrsusHome(undefined, envWithHome)).toBe(resolve(cantiluneDir))

      await writeFile(join(cantiluneDir, 'cordis.yml'), 'plugins: []\n')
      expect(hasOrsusUserData(cantiluneDir)).toBe(true)

      const fileNotDir = join(tempOsHome, 'regular-file')
      await writeFile(fileNotDir, 'plain')
      expect(hasOrsusUserData(fileNotDir)).toBe(false)
      expect(hasOrsusUserData(join(tempOsHome, 'missing'))).toBe(false)
    } finally {
      await rm(tempOsHome, { recursive: true, force: true })
    }
  })

  it('resolves backups paths and enforces user-data separation from immutable runtime', () => {
    vi.stubEnv('ORSUS_HOME', '~/env-orsus')
    expect(orsusBackupsPath()).toBe(join(homedir(), 'env-orsus', 'backups'))
    expect(orsusBackupsPath('pre-update-1')).toBe(join(homedir(), 'env-orsus', 'backups', 'pre-update-1'))
    expect(orsusBackupsPath({ orsusHome: '~/explicit-orsus' }, 'manifest.json'))
      .toBe(join(homedir(), 'explicit-orsus', 'backups', 'manifest.json'))

    expect(isPathInsideDirectory('/opt/orsus/resources/orsus/data', '/opt/orsus/resources/orsus')).toBe(true)
    expect(isPathInsideDirectory('/opt/orsus/resources/orsus', '/opt/orsus/resources/orsus')).toBe(true)
    expect(isPathInsideDirectory('/Users/alice/.orsus', '/opt/orsus/resources/orsus')).toBe(false)
    expect(() =>{  assertUserDataDecoupledFromRuntime('/opt/orsus/resources/orsus/user-data', '/opt/orsus/resources/orsus') })
      .toThrow(/must stay outside immutable runtime/u)
    expect(() =>{  assertUserDataDecoupledFromRuntime('/Users/alice/.orsus', '/opt/orsus/resources/orsus') }).not.toThrow()
  })

  it('owns the shared default agents home directory name', () => {
    expect(AGENTS_HOME_DIR_NAME).toBe('.agents')
    expect(DEFAULT_AGENTS_HOME_DISPLAY).toBe('~/.agents')
    expect(defaultAgentsHome()).toBe(join(homedir(), '.agents'))
  })

  it('resolves an explicit agents home before ORSUS_AGENTS_HOME, DSH_AGENTS_HOME, and the default', () => {
    const orsusEnvAgents = join(homedir(), 'env-orsus-agents')
    const dshEnvAgents = join(homedir(), 'env-dsh-agents')

    expect(resolveAgentsHome('/tmp/explicit-agents', {
      ORSUS_AGENTS_HOME: '~/env-orsus-agents',
      DSH_AGENTS_HOME: '~/env-dsh-agents',
    })).toBe(resolve('/tmp/explicit-agents'))
    expect(resolveAgentsHome(undefined, {
      ORSUS_AGENTS_HOME: '~/env-orsus-agents',
      DSH_AGENTS_HOME: '~/env-dsh-agents',
    })).toBe(orsusEnvAgents)
    expect(resolveAgentsHome(undefined, { DSH_AGENTS_HOME: '~/env-dsh-agents' })).toBe(dshEnvAgents)
    expect(resolveAgentsHome(undefined, {})).toBe(resolve(defaultAgentsHome()))
  })

  it('treats empty or whitespace-only agents home overrides as unset', () => {
    expect(resolveAgentsHome(undefined, { ORSUS_AGENTS_HOME: '', DSH_AGENTS_HOME: '' })).toBe(resolve(defaultAgentsHome()))
    expect(resolveAgentsHome(undefined, { ORSUS_AGENTS_HOME: '   ', DSH_AGENTS_HOME: '   ' })).toBe(resolve(defaultAgentsHome()))
  })

  it('labels a resolved agents home by whether it is the default root', () => {
    expect(agentsHomeDisplay(resolve(defaultAgentsHome()))).toBe('~/.agents')
    expect(agentsHomeDisplay('/some/other/root')).toBe('$ORSUS_AGENTS_HOME')
  })

  it.each([
    [undefined, () => join(homedir(), '.orsus')],
    ['', () => join(homedir(), '.orsus')],
    ['   ', () => join(homedir(), '.orsus')],
    ['~/env-dsh', () => join(homedir(), 'env-dsh')],
    ['./relative-dsh', () => resolve('./relative-dsh')],
  ] as const)('resolves cache paths with ORSUS_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('ORSUS_HOME', home)
    const expected = expectedHome()
    expect(orsusCachePath()).toBe(join(expected, 'cache'))
    expect(orsusCachePath('models', 'index.json')).toBe(join(expected, 'cache', 'models', 'index.json'))
  })

  it('resolves configured cache homes before the environment', () => {
    vi.stubEnv('ORSUS_HOME', '~/env-orsus')
    expect(orsusCachePath({ orsusHome: '~/explicit-home' })).toBe(join(homedir(), 'explicit-home', 'cache'))
    expect(orsusCachePath({ orsusHome: './explicit-home' }, 'attachments', 'request-images'))
      .toBe(resolve('./explicit-home/cache/attachments/request-images'))
    expect(orsusCachePath({}, 'attachments')).toBe(join(homedir(), 'env-orsus', 'cache', 'attachments'))
  })

  it('canonicalizes a watcher ancestor while preserving a missing suffix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(alias)).resolves.toBe(await realpath(target))
      await expect(canonicalizeWatchPath(join(alias, 'later', 'config.yml'))).resolves.toBe(
        join(await realpath(target), 'later', 'config.yml'),
      )
      const file = join(root, 'file')
      await writeFile(file, 'not a directory')
      await expect(canonicalizeWatchPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('merges missing legacy home data into a partial-stub ~/.orsus idempotently without overwriting or deleting legacy files', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'orsus-legacy-merge-'))
    try {
      const orsusDir = join(tempRoot, '.orsus')
      const legacyDir = join(tempRoot, '.dsh')

      // Partial-stub ~/.orsus with spaces/workspaces and one existing settings.json.
      await mkdir(join(orsusDir, 'spaces'), { recursive: true })
      await mkdir(join(orsusDir, 'workspaces'), { recursive: true })
      await writeFile(join(orsusDir, 'spaces', 'local.json'), '{"stub":true}\n')
      await writeFile(join(orsusDir, 'settings.json'), '{"theme":"orsus-current"}\n')

      // Populated legacy ~/.dsh with credentials, storages, memory, sessions, profiles, skills, and cache.
      await mkdir(join(legacyDir, 'storages'), { recursive: true })
      await mkdir(join(legacyDir, 'memory'), { recursive: true })
      await mkdir(join(legacyDir, 'sessions', 'abc'), { recursive: true })
      await mkdir(join(legacyDir, 'profiles', 'desktop'), { recursive: true })
      await mkdir(join(legacyDir, 'skills', 'writer'), { recursive: true })
      await mkdir(join(legacyDir, 'cache'), { recursive: true })
      await writeFile(join(legacyDir, '.credentials.yaml'), 'openai: sk-legacy\n')
      await writeFile(join(legacyDir, 'settings.json'), '{"theme":"legacy-old"}\n')
      await writeFile(join(legacyDir, 'cordis.patch.yml'), '- id: custom\n')
      await writeFile(join(legacyDir, 'storages', 'orsus.sqlite'), 'legacy-sqlite')
      await writeFile(join(legacyDir, 'storages', 'orsus.sqlite-wal'), 'legacy-wal')
      await writeFile(join(legacyDir, 'memory', 'memory.sqlite'), 'legacy-memory')
      await writeFile(join(legacyDir, 'sessions', 'abc', 'manifest.json'), '{"id":"abc"}\n')
      await writeFile(join(legacyDir, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: desk\n')
      await writeFile(join(legacyDir, 'profiles', 'desktop', 'lock'), '999')
      await writeFile(join(legacyDir, 'skills', 'writer', 'SKILL.md'), '# Writer\n')
      await writeFile(join(legacyDir, 'cache', 'discard.bin'), 'ephemeral-cache')

      const first = await mergeLegacyHomeIntoOrsusHome(orsusDir, legacyDir)
      expect(first.merged).toBe(true)
      expect(first.copiedFiles).toEqual(expect.arrayContaining([
        '.credentials.yaml',
        'cordis.patch.yml',
        'storages/orsus.sqlite',
        'storages/orsus.sqlite-wal',
        'memory/memory.sqlite',
        'sessions/abc/manifest.json',
        'profiles/desktop/cordis.patch.yml',
        'skills/writer/SKILL.md',
      ]))
      expect(first.copiedFiles).not.toContain('settings.json')
      expect(first.copiedFiles).not.toContain('profiles/desktop/lock')
      expect(first.copiedFiles).not.toContain('cache/discard.bin')
      expect(first.skippedFiles).toContain('settings.json')

      // Existing ~/.orsus files are untouched and legacy files remain intact.
      expect(await readFile(join(orsusDir, 'settings.json'), 'utf8')).toBe('{"theme":"orsus-current"}\n')
      expect(await readFile(join(orsusDir, '.credentials.yaml'), 'utf8')).toBe('openai: sk-legacy\n')
      expect(await readFile(join(orsusDir, 'storages', 'orsus.sqlite'), 'utf8')).toBe('legacy-sqlite')
      expect(await readFile(join(orsusDir, 'skills', 'writer', 'SKILL.md'), 'utf8')).toBe('# Writer\n')
      expect(existsSync(join(orsusDir, 'cache', 'discard.bin'))).toBe(false)
      expect(existsSync(join(orsusDir, 'profiles', 'desktop', 'lock'))).toBe(false)
      expect(await readFile(join(legacyDir, '.credentials.yaml'), 'utf8')).toBe('openai: sk-legacy\n')

      // Idempotent second run copies nothing.
      const second = await mergeLegacyHomeIntoOrsusHome(orsusDir, legacyDir)
      expect(second.merged).toBe(false)
      expect(second.copiedFiles).toEqual([])
      expect(second.skippedFiles.length).toBeGreaterThanOrEqual(first.copiedFiles.length)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('merges a legacy home once, so a skill deleted afterwards stays deleted', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'orsus-legacy-once-'))
    try {
      const orsusDir = join(tempRoot, '.orsus')
      const legacyDir = join(tempRoot, '.dsh')
      await mkdir(orsusDir)
      await mkdir(join(legacyDir, 'skills', 'writer'), { recursive: true })
      await writeFile(join(legacyDir, 'skills', 'writer', 'SKILL.md'), '# Writer\n')
      expect((await mergeLegacyHomeOnce(orsusDir, legacyDir)).copiedFiles).toEqual(['skills/writer/SKILL.md'])
      await rm(join(orsusDir, 'skills', 'writer'), { recursive: true })
      expect(await mergeLegacyHomeOnce(orsusDir, legacyDir)).toEqual({ merged: false, copiedFiles: [], skippedFiles: [] })
      expect(existsSync(join(orsusDir, 'skills', 'writer'))).toBe(false)
      // Another legacy home has its own marker.
      const older = join(tempRoot, '.cantilune')
      await mkdir(join(older, 'skills', 'reader'), { recursive: true })
      await writeFile(join(older, 'skills', 'reader', 'SKILL.md'), '# Reader\n')
      expect((await mergeLegacyHomeOnce(orsusDir, older)).copiedFiles).toEqual(['skills/reader/SKILL.md'])
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('skips legacy SQLite WAL/SHM sidecars when the target SQLite file already exists and handles no-op roots', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'orsus-legacy-wal-'))
    try {
      const orsusDir = join(tempRoot, '.orsus')
      const legacyDir = join(tempRoot, '.cantilune')
      await mkdir(join(orsusDir, 'storages'), { recursive: true })
      await mkdir(join(legacyDir, 'storages'), { recursive: true })
      await writeFile(join(orsusDir, 'storages', 'orsus.sqlite'), 'fresh-orsus-db')
      await writeFile(join(legacyDir, 'storages', 'orsus.sqlite'), 'old-cantilune-db')
      await writeFile(join(legacyDir, 'storages', 'orsus.sqlite-wal'), 'old-cantilune-wal')
      await writeFile(join(legacyDir, 'storages', 'orsus.sqlite-shm'), 'old-cantilune-shm')

      const result = await mergeLegacyHomeIntoOrsusHome(orsusDir, legacyDir)
      expect(result.merged).toBe(false)
      expect(result.copiedFiles).toEqual([])
      expect(result.skippedFiles).toEqual([
        'storages/orsus.sqlite',
        'storages/orsus.sqlite-shm',
        'storages/orsus.sqlite-wal',
      ])
      expect(existsSync(join(orsusDir, 'storages', 'orsus.sqlite-wal'))).toBe(false)
      expect(existsSync(join(orsusDir, 'storages', 'orsus.sqlite-shm'))).toBe(false)

      // Same path and missing source are clean no-ops.
      expect(await mergeLegacyHomeIntoOrsusHome(orsusDir, orsusDir)).toEqual({
        merged: false, copiedFiles: [], skippedFiles: [],
      })
      expect(await mergeLegacyHomeIntoOrsusHome(orsusDir, join(tempRoot, 'missing'))).toEqual({
        merged: false, copiedFiles: [], skippedFiles: [],
      })
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})
