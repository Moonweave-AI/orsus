import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodePtyRedirectSource, resolveLinuxNodePtyAddon, resolveWindowsNodePtyAddons, SSH_HELPER_PTY_ADDON } from './executable-native-pty.ts'
import { runtimeBootstrap } from './build-exe-for-ssh-helper.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('packaged SSH helper node-pty addon', () => {
  /** Run the redirect statements against a fake `process` and report the file the addon load was sent to. */
  function loadedFile(execPath: string, requested: string): string | undefined {
    let loaded: string | undefined
    const fake = { execPath, dlopen: (_module: unknown, filename: string): void => { loaded = filename } }
    runInNewContext(nodePtyRedirectSource(), { process: fake, join, dirname })
    fake.dlopen({}, requested)
    return loaded
  }

  it('sends a node-pty addon load from the embedded snapshot to the payload beside the executable', () => {
    const expected = join('/opt/cantilune', SSH_HELPER_PTY_ADDON)
    expect(loadedFile('/opt/cantilune/helper', '/snapshot/work/staging/node_modules/node-pty/build/Release/pty.node')).toBe(expected)
    expect(loadedFile('/opt/cantilune/helper', '/snapshot/work/staging/node_modules/node-pty/prebuilds/linux-arm64/pty.node')).toBe(expected)
  })

  it('leaves other addons alone', () => {
    expect(loadedFile('/opt/cantilune/helper', '/opt/cantilune/native/system/bin/glibc/system.node')).toBe('/opt/cantilune/native/system/bin/glibc/system.node')
  })

  it('installs the redirect before the runtime is imported on Linux only', () => {
    const linux = runtimeBootstrap('linux')
    expect(linux.indexOf('process.dlopen')).toBeLessThan(linux.indexOf('import("./lib/index.js")'))
    expect(linux).not.toMatch(/^import \{ runSshHelperRuntime/m)
    expect(runtimeBootstrap('darwin')).not.toContain('dlopen')
  })
})

describe('resolveLinuxNodePtyAddon', () => {
  it('prefers the manylinux build produced by the release workflow', () => {
    const root = temporaryPackage()
    const built = createAddon(root, 'build', 'Release', 'pty.node')
    createAddon(root, 'prebuilds', 'linux-x64', 'pty.node')

    expect(resolveLinuxNodePtyAddon(root, 'x64')).toBe(built)
  })

  it('uses the target prebuild after an ordinary beta install', () => {
    const root = temporaryPackage()
    const prebuilt = createAddon(root, 'prebuilds', 'linux-arm64', 'pty.node')

    expect(resolveLinuxNodePtyAddon(root, 'arm64')).toBe(prebuilt)
  })

  it('reports both expected locations when no addon is installed', () => {
    const root = temporaryPackage()

    expect(() => resolveLinuxNodePtyAddon(root, 'x64')).toThrow(
      `node-pty addon is absent from both ${join(root, 'build', 'Release', 'pty.node')} and ${join(root, 'prebuilds', 'linux-x64', 'pty.node')}`,
    )
  })
})

describe('resolveWindowsNodePtyAddons', () => {
  it('requires both ConPTY addons from the x64 prebuild', () => {
    const root = temporaryPackage()
    const conpty = createAddon(root, 'prebuilds', 'win32-x64', 'conpty.node')
    const consoleList = createAddon(root, 'prebuilds', 'win32-x64', 'conpty_console_list.node')

    expect(resolveWindowsNodePtyAddons(root, 'x64')).toEqual([conpty, consoleList])
  })

  it('names every missing Windows addon', () => {
    const root = temporaryPackage()

    expect(() => resolveWindowsNodePtyAddons(root, 'x64')).toThrow(
      `Windows node-pty addons are missing: ${join(root, 'prebuilds', 'win32-x64', 'conpty.node')}, ${join(root, 'prebuilds', 'win32-x64', 'conpty_console_list.node')}`,
    )
  })
})

function temporaryPackage(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-node-pty-addon-'))
  roots.push(root)
  return root
}

function createAddon(root: string, ...segments: string[]): string {
  const path = join(root, ...segments)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  return path
}
