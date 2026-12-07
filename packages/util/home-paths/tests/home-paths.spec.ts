import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS_HOME_DIR_NAME,
  AGENTS_HOME_ENV,
  CANTILUNE_AGENTS_HOME_ENV,
  CANTILUNE_HOME_DIR_NAME,
  CANTILUNE_HOME_ENV,
  DEFAULT_AGENTS_HOME_DISPLAY,
  DEFAULT_CANTILUNE_HOME_DISPLAY,
  DEFAULT_DSH_HOME_DISPLAY,
  DSH_HOME_DIR_NAME,
  DSH_HOME_ENV,
  LEGACY_AGENTS_HOME_ENV,
  LEGACY_DSH_HOME_DIR_NAME,
  LEGACY_DSH_HOME_DISPLAY,
  LEGACY_DSH_HOME_ENV,
  agentsHomeDisplay,
  canonicalizeWatchPath,
  cantiluneCachePath,
  cantiluneHomeDisplay,
  cantiluneHomePath,
  defaultAgentsHome,
  defaultCantiluneHome,
  defaultDshHome,
  dshCachePath,
  dshHomeDisplay,
  dshHomePath,
  expandHomePath,
  legacyDshHome,
  resolveAgentsHome,
  resolveCantiluneHome,
  resolveDshHome,
} from '@moonweaveai/cantilune-home-paths'

const isolatedHome = await mkdtemp(join(tmpdir(), 'cantilune-home-paths-'))

beforeEach(() => {
  vi.stubEnv('HOME', isolatedHome)
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', isolatedHome)
  vi.stubEnv('CANTILUNE_HOME', undefined)
  vi.stubEnv('DSH_HOME', undefined)
  vi.stubEnv('CANTILUNE_AGENTS_HOME', undefined)
  vi.stubEnv('DSH_AGENTS_HOME', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(async () => {
  await rm(isolatedHome, { recursive: true, force: true })
})

describe('cantilune / dsh path helpers', () => {
  it('owns the shared default home constants and compatibility aliases', () => {
    expect(CANTILUNE_HOME_DIR_NAME).toBe('.cantilune')
    expect(DSH_HOME_DIR_NAME).toBe('.cantilune')
    expect(LEGACY_DSH_HOME_DIR_NAME).toBe('.dsh')
    expect(DEFAULT_CANTILUNE_HOME_DISPLAY).toBe('~/.cantilune')
    expect(DEFAULT_DSH_HOME_DISPLAY).toBe('~/.cantilune')
    expect(LEGACY_DSH_HOME_DISPLAY).toBe('~/.dsh')
    expect(CANTILUNE_HOME_ENV).toBe('CANTILUNE_HOME')
    expect(DSH_HOME_ENV).toBe('CANTILUNE_HOME')
    expect(LEGACY_DSH_HOME_ENV).toBe('DSH_HOME')
    expect(CANTILUNE_AGENTS_HOME_ENV).toBe('CANTILUNE_AGENTS_HOME')
    expect(AGENTS_HOME_ENV).toBe('CANTILUNE_AGENTS_HOME')
    expect(LEGACY_AGENTS_HOME_ENV).toBe('DSH_AGENTS_HOME')
    expect(defaultCantiluneHome()).toBe(join(homedir(), '.cantilune'))
    expect(defaultDshHome()).toBe(join(homedir(), '.cantilune'))
    expect(legacyDshHome()).toBe(join(homedir(), '.dsh'))
    expect(defaultCantiluneHome('/custom-home')).toBe(join('/custom-home', '.cantilune'))
    expect(legacyDshHome('/custom-home')).toBe(join('/custom-home', '.dsh'))
    expect(resolveCantiluneHome).toBe(resolveDshHome)
    expect(cantiluneHomePath).toBe(dshHomePath)
    expect(cantiluneCachePath).toBe(dshCachePath)
    expect(cantiluneHomeDisplay).toBe(dshHomeDisplay)
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/.cantilune')).toBe(join(homedir(), '.cantilune'))
    expect(expandHomePath('~\\.cantilune')).toBe(join(homedir(), '.cantilune'))
    expect(expandHomePath('/tmp/.cantilune')).toBe('/tmp/.cantilune')
    expect(expandHomePath('~other/.cantilune')).toBe('~other/.cantilune')
  })

  it('resolves explicit path before CANTILUNE_HOME, DSH_HOME, and the default', () => {
    const cantiluneEnvHome = join(homedir(), 'env-cantilune')
    const dshEnvHome = join(homedir(), 'env-dsh')

    expect(resolveDshHome('/tmp/explicit-home', { CANTILUNE_HOME: '~/env-cantilune', DSH_HOME: '~/env-dsh' }))
      .toBe(resolve('/tmp/explicit-home'))
    expect(resolveDshHome(undefined, { CANTILUNE_HOME: '~/env-cantilune', DSH_HOME: '~/env-dsh' }))
      .toBe(cantiluneEnvHome)
    expect(resolveDshHome(undefined, { CANTILUNE_HOME: '  ', DSH_HOME: '~/env-dsh' }))
      .toBe(dshEnvHome)
    expect(resolveDshHome(undefined, { DSH_HOME: '~/env-dsh' })).toBe(dshEnvHome)
    expect(resolveDshHome(undefined, {})).toBe(resolve(defaultCantiluneHome()))
  })

  it('treats empty or whitespace-only CANTILUNE_HOME and DSH_HOME as unset', () => {
    expect(resolveDshHome(undefined, { CANTILUNE_HOME: '', DSH_HOME: '' })).toBe(resolve(defaultCantiluneHome()))
    expect(resolveDshHome(undefined, { CANTILUNE_HOME: '   ', DSH_HOME: '   ' })).toBe(resolve(defaultCantiluneHome()))
  })

  it('falls back from ~/.cantilune to ~/.dsh only when ~/.cantilune is absent and ~/.dsh exists', async () => {
    const tempOsHome = await mkdtemp(join(tmpdir(), 'cantilune-fallback-'))
    const envWithHome = process.platform === 'win32' ? { USERPROFILE: tempOsHome } : { HOME: tempOsHome }
    try {
      // 1. Neither exists -> .cantilune
      expect(resolveDshHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.cantilune')))

      // 2. Only .dsh exists -> .dsh
      await mkdir(join(tempOsHome, '.dsh'))
      expect(resolveDshHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.dsh')))

      // 3. Both exist -> .cantilune
      await mkdir(join(tempOsHome, '.cantilune'))
      expect(resolveDshHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.cantilune')))

      // 4. Only .cantilune exists -> .cantilune
      await rm(join(tempOsHome, '.dsh'), { recursive: true, force: true })
      expect(resolveDshHome(undefined, envWithHome)).toBe(resolve(join(tempOsHome, '.cantilune')))
    } finally {
      await rm(tempOsHome, { recursive: true, force: true })
    }
  })

  it('joins child segments onto the resolved home', () => {
    vi.stubEnv('CANTILUNE_HOME', '~/env-cantilune')
    expect(dshHomePath()).toBe(join(homedir(), 'env-cantilune'))
    expect(cantiluneHomePath('storages', 'cache')).toBe(join(homedir(), 'env-cantilune', 'storages', 'cache'))
  })

  it('labels a resolved home by whether it is the default, legacy, or custom root', () => {
    expect(dshHomeDisplay(resolve(defaultCantiluneHome()))).toBe('~/.cantilune')
    expect(dshHomeDisplay(resolve(legacyDshHome()))).toBe('~/.dsh')
    expect(dshHomeDisplay('/some/other/root')).toBe('$CANTILUNE_HOME')
  })

  it('owns the shared default agents home directory name', () => {
    expect(AGENTS_HOME_DIR_NAME).toBe('.agents')
    expect(DEFAULT_AGENTS_HOME_DISPLAY).toBe('~/.agents')
    expect(defaultAgentsHome()).toBe(join(homedir(), '.agents'))
  })

  it('resolves an explicit agents home before CANTILUNE_AGENTS_HOME, DSH_AGENTS_HOME, and the default', () => {
    const cantiluneEnvAgents = join(homedir(), 'env-cantilune-agents')
    const dshEnvAgents = join(homedir(), 'env-dsh-agents')

    expect(resolveAgentsHome('/tmp/explicit-agents', {
      CANTILUNE_AGENTS_HOME: '~/env-cantilune-agents',
      DSH_AGENTS_HOME: '~/env-dsh-agents',
    })).toBe(resolve('/tmp/explicit-agents'))
    expect(resolveAgentsHome(undefined, {
      CANTILUNE_AGENTS_HOME: '~/env-cantilune-agents',
      DSH_AGENTS_HOME: '~/env-dsh-agents',
    })).toBe(cantiluneEnvAgents)
    expect(resolveAgentsHome(undefined, { DSH_AGENTS_HOME: '~/env-dsh-agents' })).toBe(dshEnvAgents)
    expect(resolveAgentsHome(undefined, {})).toBe(resolve(defaultAgentsHome()))
  })

  it('treats empty or whitespace-only agents home overrides as unset', () => {
    expect(resolveAgentsHome(undefined, { CANTILUNE_AGENTS_HOME: '', DSH_AGENTS_HOME: '' })).toBe(resolve(defaultAgentsHome()))
    expect(resolveAgentsHome(undefined, { CANTILUNE_AGENTS_HOME: '   ', DSH_AGENTS_HOME: '   ' })).toBe(resolve(defaultAgentsHome()))
  })

  it('labels a resolved agents home by whether it is the default root', () => {
    expect(agentsHomeDisplay(resolve(defaultAgentsHome()))).toBe('~/.agents')
    expect(agentsHomeDisplay('/some/other/root')).toBe('$CANTILUNE_AGENTS_HOME')
  })

  it.each([
    [undefined, () => join(homedir(), '.cantilune')],
    ['', () => join(homedir(), '.cantilune')],
    ['   ', () => join(homedir(), '.cantilune')],
    ['~/env-dsh', () => join(homedir(), 'env-dsh')],
    ['./relative-dsh', () => resolve('./relative-dsh')],
  ] as const)('resolves cache paths with DSH_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('DSH_HOME', home)
    const expected = expectedHome()
    expect(dshCachePath()).toBe(join(expected, 'cache'))
    expect(dshCachePath('models', 'index.json')).toBe(join(expected, 'cache', 'models', 'index.json'))
  })

  it('resolves configured cache homes before the environment', () => {
    vi.stubEnv('CANTILUNE_HOME', '~/env-cantilune')
    expect(dshCachePath({ dshHome: '~/explicit-dsh' })).toBe(join(homedir(), 'explicit-dsh', 'cache'))
    expect(dshCachePath({ dshHome: './explicit-dsh' }, 'attachments', 'request-images'))
      .toBe(resolve('./explicit-dsh/cache/attachments/request-images'))
    expect(cantiluneCachePath({}, 'attachments')).toBe(join(homedir(), 'env-cantilune', 'cache', 'attachments'))
  })

  it('canonicalizes a watcher ancestor while preserving a missing suffix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-watch-path-'))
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
})
