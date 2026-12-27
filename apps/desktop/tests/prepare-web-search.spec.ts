import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import yaml from 'js-yaml'
import { c as createTar } from 'tar'
import { patchSearxngCrossPlatform, prepareSearxngRuntime, SEARXNG_COMMIT } from '../scripts/prepare-searxng-runtime.ts'
import { DESKTOP_SEARXNG_SETTINGS, desktopSearxngPortOpen, migrateDesktopWebSearchSettings, migrateWebSearchDocument, migrateWebSearchPatchText, startDesktopSearxng } from '../src/searxng-service.ts'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('migrateWebSearchDocument', () => {
  it('replaces a retired search provider and drops the Messages search row', () => {
    const migrated = migrateWebSearchDocument([
      { id: 'web', config: { searchProvider: 'orsus-official', fetchProvider: 'http' } },
      { id: 'web-search-orsus', config: { baseURL: 'https://api.example.test' } },
      { insert: [{ id: 'web', config: { searchProvider: 'orsus-search-api' } }] },
      { id: 'other', config: { searchProvider: 'kept' } },
    ])
    expect(migrated.changed).toBe(true)
    expect(migrated.document).toEqual([
      { id: 'web', config: { searchProvider: 'searxng', fetchProvider: 'http' } },
      { insert: [{ id: 'web', config: { searchProvider: 'searxng' } }] },
      { id: 'other', config: { searchProvider: 'kept' } },
    ])
  })

  it('leaves a document that already uses SearXNG unchanged', () => {
    const document = [{ id: 'web', config: { searchProvider: 'searxng' } }]
    expect(migrateWebSearchDocument(document)).toEqual({ changed: false, document })
    expect(migrateWebSearchDocument({ id: 'web' })).toEqual({ changed: false, document: { id: 'web' } })
  })

  it('round-trips a patch that contains a JavaScript expression', () => {
    const migrated = migrateWebSearchPatchText([
      '- id: web',
      '  config:',
      '    searchProvider: orsus-search-api',
      '    fetchProvider: !!js "\'http\'"',
      '- id: web-search-orsus',
      '  config:',
      '    maxUses: 5',
      '',
    ].join('\n'))
    expect(migrated.changed).toBe(true)
    expect(migrated.text).toContain('searchProvider: searxng')
    expect(migrated.text).toContain('!!js')
    expect(migrated.text).not.toContain('web-search-orsus')
  })
})

describe('migrateDesktopWebSearchSettings', () => {
  it('rewrites a profile patch and ignores a home with no profiles', async () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-web-search-'))
    homes.push(home)
    expect(await migrateDesktopWebSearchSettings(home)).toBe(0)
    const profile = join(home, 'profiles', 'desktop')
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'cordis.patch.yml'), [
      '- id: web',
      '  config:',
      '    searchProvider: orsus-official',
      '',
    ].join('\n'))
    expect(await migrateDesktopWebSearchSettings(home)).toBe(1)
    expect(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')).toContain('searchProvider: searxng')
    expect(await migrateDesktopWebSearchSettings(home)).toBe(0)
  })
})

/** Write the two upstream modules that preparation patches. */
function writeUpstreamModules(searxDir: string): void {
  mkdirSync(join(searxDir, 'network'), { recursive: true })
  writeFileSync(join(searxDir, 'valkeydb.py'), [
    'import os',
    'import pwd',
    'import logging',
    'def initialize():',
    '    try:',
    '        pass',
    '    except Exception:',
    '        _pw = pwd.getpwuid(os.getuid())',
    '        logger.exception("[%s (%s)] can\'t connect valkey DB ...", _pw.pw_name, _pw.pw_uid)',
    '',
  ].join('\n'))
  writeFileSync(join(searxDir, 'network', 'client.py'), [
    'import asyncio',
    'import os',
    'def loop_thread():',
    '    LOOP = asyncio.new_event_loop()',
    '',
  ].join('\n'))
}

describe('prepareSearxngRuntime', () => {
  it('skips another platform and an install that is already present', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-searxng-'))
    homes.push(root)
    const other = process.platform === 'win32' ? 'darwin' : 'win32'
    await prepareSearxngRuntime(root, other, process.arch)
    const packages = join(root, 'searxng', 'packages', 'searx')
    mkdirSync(packages, { recursive: true })
    writeFileSync(join(packages, 'webapp.py'), '')
    await prepareSearxngRuntime(root, process.platform, process.arch)
  })

  it('fails when the bundled interpreter is missing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-searxng-'))
    homes.push(root)
    await expect(prepareSearxngRuntime(root, process.platform, process.arch)).rejects.toThrow('cannot install SearXNG')
  })

  // The stand-in interpreter is a shell script.
  it.skipIf(process.platform === 'win32')('installs only dependencies locked by version and checksum', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-searxng-'))
    homes.push(root)
    const upstream = join(root, 'archive', 'searxng')
    writeUpstreamModules(join(upstream, 'searx'))
    writeFileSync(join(upstream, 'searx', 'webapp.py'), '')
    writeFileSync(join(upstream, 'requirements.txt'), 'flask\n')
    mkdirSync(join(root, 'downloads'))
    await createTar({ file: join(root, 'downloads', `searxng-${SEARXNG_COMMIT}.tar.gz`), gzip: true, cwd: join(root, 'archive') }, ['searxng'])
    const bin = join(root, 'runtime', 'primary-runtime', 'dependencies', 'python', 'bin')
    mkdirSync(bin, { recursive: true })
    const calls = join(root, 'calls.txt')
    writeFileSync(join(bin, 'python3'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`, { mode: 0o755 })

    await prepareSearxngRuntime(join(root, 'runtime'), process.platform, process.arch)

    expect(existsSync(join(root, 'runtime', 'searxng', 'packages', 'searx', 'webapp.py'))).toBe(true)
    const args = readFileSync(calls, 'utf8').trimEnd().split('\n')
    expect(args).toContain('--require-hashes')
    const locked = readFileSync(args[args.indexOf('-r') + 1] ?? '', 'utf8').split('\n')
      .filter(line => line !== '' && !line.startsWith('#') && !line.startsWith('    --hash=sha256:'))
    expect(locked.length).toBeGreaterThan(0)
    expect(locked.filter(line => !/^[a-z0-9-]+==[\w.]+(?: ; [^\\]+)? \\$/u.test(line))).toEqual([])
  })

  it('patches upstream valkeydb pwd import and Windows SelectorEventLoop for cross-platform boot', () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-searxng-patch-'))
    homes.push(root)
    const searxDir = join(root, 'searx')
    writeUpstreamModules(searxDir)
    patchSearxngCrossPlatform(searxDir)
    const valkey = readFileSync(join(searxDir, 'valkeydb.py'), 'utf8')
    expect(valkey).toContain('except ImportError:\n    pwd = None')
    expect(valkey).toContain('if pwd is not None and hasattr(os, "getuid"):')
    const client = readFileSync(join(searxDir, 'network', 'client.py'), 'utf8')
    expect(client).toContain('LOOP = asyncio.SelectorEventLoop() if os.name == "nt" else asyncio.new_event_loop()')
    expect(() => { patchSearxngCrossPlatform(searxDir) }).toThrow('expected Unix pwd import')
  })
})

describe('startDesktopSearxng', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('does nothing when desktop search is disabled', async () => {
    vi.stubEnv('ORSUS_DESKTOP_SEARXNG', '0')
    const started = await startDesktopSearxng({ home: '/missing', dataDirectory: '/missing', primaryRuntime: '/missing' })
    await started.stop()
  })

  it('reports a runtime that was not prepared', async () => {
    vi.stubEnv('ORSUS_DESKTOP_SEARXNG', '')
    const root = mkdtempSync(join(tmpdir(), 'desktop-searxng-'))
    homes.push(root)
    if (await desktopSearxngPortOpen()) {
      const started = await startDesktopSearxng({ home: root, dataDirectory: root, primaryRuntime: root })
      await started.stop()
      return
    }
    await expect(startDesktopSearxng({ home: root, dataDirectory: root, primaryRuntime: root })).rejects.toThrow('bundled SearXNG runtime is missing')
  })

  it('enables reliable search engines and disables broken defaults in DESKTOP_SEARXNG_SETTINGS', () => {
    const parsed = yaml.load(DESKTOP_SEARXNG_SETTINGS) as {
      use_default_settings: { engines: { remove: string[] } }
      engines?: Array<{ name: string; disabled: boolean }>
    }
    const byName = new Map((parsed.engines ?? []).map(engine => [engine.name, engine.disabled]))
    expect(byName.get('yahoo')).toBe(false)
    expect(byName.get('360search')).toBe(false)
    expect(parsed.use_default_settings.engines.remove).toEqual(['ahmia', 'torch'])
    for (const removed of parsed.use_default_settings.engines.remove) expect(byName.has(removed)).toBe(false)
    for (const disabledEngine of ['duckduckgo', 'brave', 'google cse', 'wikidata']) {
      expect(byName.get(disabledEngine)).toBe(true)
    }
  })
})
