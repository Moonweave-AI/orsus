/** Cold-start launcher preserves workspace paths without evaluating shell syntax. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { developmentLauncher, prepareDevelopmentApp, resolveDevelopmentLocations } from '../scripts/development-app.ts'

vi.mock('node:child_process', async (importOriginal) => {
  const childProcess = await importOriginal<typeof import('node:child_process')>()
  return { ...childProcess, execFileSync: vi.fn(childProcess.execFileSync) }
})

it.skipIf(process.platform === 'win32')('passes literal workspace paths and cold-start settings to Electron', () => {
  const root = mkdtempSync(join(tmpdir(), 'orsus-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const bundle = join(root, "Harness ' $(false).app")
  const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$ORSUS_HOME" "$ORSUS_DESKTOP_DEV_APP" "$ORSUS_DESKTOP_OPEN_DEVTOOLS" "$ORSUS_DESKTOP_ORSUS_DIR" "$ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR" "$@"\n', { mode: 0o755 })
  const launcher = join(root, 'launcher')
  const home = join(root, "home ' $(false)")
  const runtimeDir = join(root, 'project')
  const primaryRuntime = join(root, 'bundled runtime')
  writeFileSync(launcher, developmentLauncher({ electron: binary, appRoot: root, directory: root,
    home, userData: join(root, 'browser data'), isolated: false, runtimeDir, primaryRuntime,
    mainPort: 9229, rendererPort: 9222, hostPort: 9230, openDevtools: '0' }, bundle))
  const result = execFileSync('/bin/sh', [launcher, '--test-launch-argument'], { encoding: 'utf8' })
  expect(result.trimEnd().split('\n')).toEqual([home, '1', '0', runtimeDir, primaryRuntime, '--inspect=127.0.0.1:9229',
    '--remote-debugging-port=9222', `--user-data-dir=${join(root, 'browser data')}`, root, '--test-launch-argument'])
})

it('uses canonical staging for default paths and isolates the unspecified half of a custom pair', () => {
  const root = mkdtempSync(join(tmpdir(), 'orsus-development-locations-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const home = join(root, 'home')
  const userData = join(root, 'electron-user-data')
  const canonical = { directory: root, home, userData, isolated: false }
  expect(resolveDevelopmentLocations(root, {})).toEqual(canonical)
  expect(resolveDevelopmentLocations(root, { ORSUS_HOME: `${root}/unused/../home`, ORSUS_DESKTOP_USER_DATA_DIR: userData })).toEqual(canonical)

  const alternateHome = join(root, 'acceptance-home')
  const alternateBrowser = join(root, 'acceptance-browser')
  const customHome = resolveDevelopmentLocations(root, { ORSUS_HOME: alternateHome })
  const customBrowser = resolveDevelopmentLocations(root, { ORSUS_DESKTOP_USER_DATA_DIR: alternateBrowser })
  expect(customHome).toEqual({ directory: customHome.directory, home: alternateHome,
    userData: join(customHome.directory, 'electron-user-data'), isolated: true })
  expect(customBrowser).toEqual({ directory: customBrowser.directory, home: join(customBrowser.directory, 'home'),
    userData: alternateBrowser, isolated: true })
  expect(customHome.directory).not.toBe(customBrowser.directory)
  expect(customHome.directory.startsWith(join(root, 'instances'))).toBe(true)
  expect(resolveDevelopmentLocations(root, { ORSUS_HOME: alternateHome })).toEqual(customHome)
})

it('builds the isolated macOS launcher without replacing the canonical app or registering orsus URLs', () => {
  const root = mkdtempSync(join(tmpdir(), 'orsus-development-isolated-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const staging = join(root, 'development')
  const canonicalApp = join(staging, 'Orsus Dev.app')
  mkdirSync(canonicalApp, { recursive: true })
  const canonicalMarker = join(canonicalApp, 'canonical-marker')
  writeFileSync(canonicalMarker, 'existing canonical launch settings\n')
  const electronBundle = join(root, 'Electron.app')
  const electron = join(electronBundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(electronBundle, 'Contents', 'Resources'), { recursive: true })
  mkdirSync(join(electronBundle, 'Contents', 'MacOS'))
  writeFileSync(join(electronBundle, 'Contents', 'Info.plist'), '<fixture/>\n')
  writeFileSync(electron, 'fixture executable\n')

  const exec = vi.mocked(execFileSync)
  exec.mockClear()
  exec.mockImplementation((command, args) => {
    if (command === '/usr/bin/ditto' && Array.isArray(args)) cpSync(String(args[0]), String(args[1]), { recursive: true })
    return Buffer.alloc(0)
  })
  try {
    const locations = resolveDevelopmentLocations(staging, { ORSUS_HOME: join(root, 'acceptance-home') })
    const runtimeDir = join(locations.directory, 'project')
    const executable = prepareDevelopmentApp({ ...locations, electron, appRoot: root, runtimeDir,
      primaryRuntime: join(root, 'bundled runtime'), mainPort: 19229, rendererPort: 19222, hostPort: 19230, openDevtools: '0' })
    expect(executable).toBe(join(locations.directory, 'Orsus Dev (Isolated).app', 'Contents', 'MacOS', 'HarnessDev'))
    expect(readFileSync(canonicalMarker, 'utf8')).toBe('existing canonical launch settings\n')
    expect(readFileSync(executable, 'utf8')).toContain("export ORSUS_DESKTOP_DEV_APP='0'")
    expect(readFileSync(executable, 'utf8')).toContain(`export ORSUS_DESKTOP_ORSUS_DIR='${runtimeDir}'`)
    expect(exec.mock.calls.filter(([command]) => command.endsWith('/lsregister'))).toEqual([])
    expect(exec.mock.calls.find(([, args]) => Array.isArray(args) && args[1] === 'CFBundleURLTypes')?.[1])
      .toEqual(['-replace', 'CFBundleURLTypes', '-json', '[]', join(locations.directory, 'Orsus Dev (Isolated).app', 'Contents', 'Info.plist')])
    expect(exec.mock.calls.find(([, args]) => Array.isArray(args) && args[1] === 'CFBundleIdentifier')?.[1])
      .toEqual(expect.arrayContaining([expect.stringMatching(/^"com\.moonweaveai\.orsus\.dev\.[a-f0-9]{12}\.[a-f0-9]{12}"$/u)]))
  } finally {
    exec.mockReset()
  }
})
