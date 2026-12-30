import { describe, expect, it } from 'vitest'
import {
  compareSemverVersions,
  findAllExecutables,
  findExecutable,
  launchArgv,
  selectBestBinaryCandidate,
  type HarnessPlatform,
} from '../src/harness-detect.ts'

function windows(files: Readonly<Record<string, string>>, env: Record<string, string> = {}): HarnessPlatform {
  return {
    platform: 'win32',
    home: 'C:\\Users\\li',
    env: { Path: 'C:\\tools', PATHEXT: '.EXE;.CMD', ...env },
    isExecutable: path => path in files,
    readText: path => files[path],
  }
}

describe('CLI detection', () => {
  it('finds a Windows shim by PATHEXT and in the npm global folder, ignoring the case of the variable name', () => {
    expect(findExecutable(['codex'], windows({ 'C:\\tools\\codex.exe': '' }))).toBe('C:\\tools\\codex.exe')
    const npm = 'C:\\Users\\li\\AppData\\Roaming\\npm\\gemini.cmd'
    expect(findExecutable(['gemini'], windows({ [npm]: '', 'C:\\Users\\li\\AppData\\Roaming\\npm\\gemini': '' }))).toBe(npm)
  })

  it('searches the install folders after PATH on POSIX', () => {
    const at: HarnessPlatform = {
      platform: 'darwin', home: '/Users/li', env: { PATH: '/usr/bin' }, isExecutable: path => path === '/Users/li/.local/bin/agy',
    }
    expect(findExecutable(['agy'], at)).toBe('/Users/li/.local/bin/agy')
    expect(findExecutable(['amp'], at)).toBeUndefined()
  })

  it('starts the script of an npm shim with Node and any other batch file through cmd.exe', () => {
    const shim = 'C:\\npm\\gemini.cmd'
    const extensionlessShim = 'C:\\npm\\amp.cmd'
    const at = windows({
      [shim]: '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\gemini\\index.js" %*\r\n',
      [extensionlessShim]: '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@sourcegraph\\amp\\bin\\amp" %*\r\n',
      'C:\\npm\\gemini': '#!/bin/sh\n',
      'C:\\x\\a.bat': 'echo',
    })
    expect(findExecutable(['C:\\npm\\gemini'], at)).toBe(shim)
    expect(launchArgv(shim, ['--acp'], at)).toEqual([process.execPath, 'C:\\npm\\node_modules\\gemini\\index.js', '--acp'])
    expect(launchArgv(extensionlessShim, ['-x', 'line 1\n"line 2" & 100%'], at)).toEqual([
      process.execPath, 'C:\\npm\\node_modules\\@sourcegraph\\amp\\bin\\amp', '-x', 'line 1\n"line 2" & 100%',
    ])
    expect(launchArgv('C:\\x\\a.bat', ['run'], at)).toEqual(['cmd.exe', '/d', '/c', 'call', 'C:\\x\\a.bat', 'run'])
    expect(() => launchArgv('C:\\x\\a.bat', ['say "hi"'], at)).toThrow(/batch file/u)
    expect(() => launchArgv('C:\\x\\a.bat', ['fn(1)'], at)).toThrow(/batch file/u)
  })

  it('starts the program an npm shim names and refuses what cmd.exe would read as syntax', () => {
    const shim = 'C:\\npm\\claude.cmd'
    const at = windows({
      [shim]: 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%dp0%\\node_modules\\c\\bin\\claude.exe"   %*\r\n',
      'C:\\x\\a.bat': 'echo',
    })
    expect(launchArgv(shim, ['a & calc'], at)).toEqual(['C:\\npm\\node_modules\\c\\bin\\claude.exe', 'a & calc'])
    for (const argument of ['a&calc', 'a|b', '50%', 'x^y', 'two\nlines']) {
      expect(() => launchArgv('C:\\x\\a.bat', [argument], at)).toThrow(/batch file/u)
    }
    expect(launchArgv('C:\\x\\a.bat', ['R&D report'], at).at(-1)).toBe('R&D report')
  })

  it.each([
    ['win32', 'C:\\Users\\li', 'C:\\Users\\li\\AppData\\Local\\Microsoft\\WinGet\\Links\\agy.EXE'],
    ['darwin', '/Users/li', '/Users/li/Library/pnpm/agy'],
    ['linux', '/home/li', '/home/linuxbrew/.linuxbrew/bin/agy'],
  ] as const)('finds a program outside a short PATH on %s', (platform, home, file) => {
    const at: HarnessPlatform = { platform, home, env: { PATH: '', PATHEXT: '.EXE' }, listDir: () => [], isExecutable: path => path.toLowerCase() === file.toLowerCase() }
    expect(findExecutable(['agy'], at)?.toLowerCase()).toBe(file.toLowerCase())
  })

  it('takes the newest nvm Node and skips Windows folders inside WSL', () => {
    const at: HarnessPlatform = {
      platform: 'linux', home: '/home/li', env: { PATH: '/mnt/c/Users/li/npm', WSL_DISTRO_NAME: 'Ubuntu' },
      listDir: () => ['v9.0.0', 'v22.1.0'],
      isExecutable: path => path === '/mnt/c/Users/li/npm/codex' || path === '/home/li/.nvm/versions/node/v22.1.0/bin/codex',
    }
    expect(findExecutable(['codex'], at)).toBe('/home/li/.nvm/versions/node/v22.1.0/bin/codex')
  })
})

describe('a CLI agent on a Windows desktop', () => {
  const home = 'C:\\Users\\Li Lei'
  const at = (files: Readonly<Record<string, string>>): HarnessPlatform => ({
    platform: 'win32',
    home,
    env: { Path: 'C:\\Windows\\system32', USERPROFILE: home },
    isExecutable: path => Object.hasOwn(files, path),
    readText: path => files[path],
  })

  it('is found in the npm prefix that PATH does not list, and its shim starts without a shell', () => {
    const shim = `${home}\\tools dir\\codex.cmd`
    const platform = at({
      [`${home}\\.npmrc`]: 'registry=https://registry.npmmirror.com\nprefix="${USERPROFILE}\\tools dir"\n',
      [shim]: '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n)',
    })
    expect(findExecutable(['codex'], platform)).toBe(shim)
    expect(launchArgv(shim, ['app-server', '--stdio'], platform))
      .toEqual([process.execPath, `${home}\\tools dir\\node_modules\\@openai\\codex\\bin\\codex.js`, 'app-server', '--stdio'])
  })

  it('is found beside a conda base Node', () => {
    const shim = `${home}\\miniconda3\\codex.cmd`
    expect(findExecutable(['codex'], at({ [shim]: '' }))).toBe(shim)
  })

  it('discovers Windows Codex Desktop from CODEX_CLI_PATH, config.toml WindowsApps paths, and WindowsApps scan', () => {
    const winAppsBin = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'
    const npmBin = `${home}\\AppData\\Roaming\\npm\\codex.cmd`
    const platform: HarnessPlatform = {
      platform: 'win32',
      home,
      env: { Path: 'C:\\Windows\\system32', APPDATA: `${home}\\AppData\\Roaming` },
      listDir: () => [],
      isExecutable: path => path === winAppsBin || path === npmBin,
      readText: path => path === `${home}\\.codex\\config.toml`
        ? '[mcp_servers.node_repl]\ncommand = \'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\resources\\cua_node\\bin\\node_repl.exe\'\n'
        : undefined,
    }
    expect(findAllExecutables(['codex'], platform)).toEqual([winAppsBin, npmBin])
  })

  it('compares semver versions and prefers newest working binary, breaking ties in favor of native .exe', () => {
    expect(compareSemverVersions('0.180.0-alpha.5.1', '0.133.0')).toBeGreaterThan(0)
    expect(compareSemverVersions('0.180.0', '0.180.0-alpha.5.1')).toBeGreaterThan(0)
    expect(compareSemverVersions('0.180.0-alpha.10', '0.180.0-alpha.5')).toBeGreaterThan(0)

    const best = selectBestBinaryCandidate([
      { path: 'C:\\Users\\li\\AppData\\Roaming\\npm\\codex.cmd', version: '0.133.0', working: true },
      { path: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26\\app\\resources\\codex.exe', version: '0.180.0-alpha.5.1', working: true },
    ], 'win32')
    expect(best?.path).toContain('WindowsApps')

    const tie = selectBestBinaryCandidate([
      { path: 'C:\\Users\\li\\AppData\\Roaming\\npm\\codex.cmd', version: '0.180.0', working: true },
      { path: 'C:\\tools\\codex.exe', version: '0.180.0', working: true },
    ], 'win32')
    expect(tie?.path).toBe('C:\\tools\\codex.exe')
  })
})
