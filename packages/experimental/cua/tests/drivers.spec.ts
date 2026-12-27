/** L2 cross-platform non-intrusive Windows and Linux Host CUA drivers. */
import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import Subprocess from '@moonweaveai/orsus-subprocess'
import { Request } from '../src/protocol.ts'
import { CuaConfig } from '../src/index.ts'
import {
  WIN32_MESSAGES,
  WINDOWS_UIA_HELPER_SCRIPT,
  buildWindowsHelperArgv,
  buildWindowsOperationPayload,
  buildWindowsPostMessageSequence,
  packWin32Point,
  registerWindowsCuaDriver,
} from '../src/drivers/windows-driver.ts'
import {
  LINUX_HOST_HELPER_SCRIPT,
  buildLinuxWindowCommand,
  detectLinuxDisplayBackend,
  registerLinuxCuaDriver,
} from '../src/drivers/linux-driver.ts'

describe('Windows non-intrusive Host CUA driver', () => {
  it('generates targeted PostMessageW packets, UIA patterns, and PrintWindow capture without SendInput', () => {
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('InvokePattern')
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('ValuePattern')
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('PrintWindow')
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('PostMessageW')
    expect(WINDOWS_UIA_HELPER_SCRIPT).not.toContain('SendInput')

    expect(buildWindowsHelperArgv()).toEqual([
      'powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_UIA_HELPER_SCRIPT,
    ])
    // Windows refuses a command line of 32767 characters or more, quoting included.
    const quoted = WINDOWS_UIA_HELPER_SCRIPT.replaceAll(/(\\*)"/gu, '$1$1\\"')
    expect(quoted.length).toBeLessThan(32_000)
    // Constrained Language Mode is answered before the first statement it would refuse.
    expect(WINDOWS_UIA_HELPER_SCRIPT.indexOf("-ne 'FullLanguage'")).toBeGreaterThan(0)
    expect(WINDOWS_UIA_HELPER_SCRIPT.indexOf("-ne 'FullLanguage'")).toBeLessThan(WINDOWS_UIA_HELPER_SCRIPT.indexOf('[Console]::'))
    // Windows PowerShell started below PowerShell 7 must still find its own security and utility modules.
    const ownModules = WINDOWS_UIA_HELPER_SCRIPT.indexOf('$env:PSModulePath = "$PSHOME\\Modules;$env:PSModulePath"')
    expect(ownModules).toBeGreaterThan(0)
    expect(ownModules).toBeLessThan(WINDOWS_UIA_HELPER_SCRIPT.indexOf('Write-Output'))
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('OpenInputDesktop(0, $false, 0x0100)')
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('sessionLocked = [bool]$locked')
    expect(WINDOWS_UIA_HELPER_SCRIPT).not.toContain('sessionLocked = $false')
    // A lasting identity is the signer or file content of a protected file, or a system-installed package.
    for (const step of ['Get-AuthenticodeSignature', 'Get-FileHash', 'Test-SharedLocation', 'GetFinalPathNameByHandleW',
      'GetPackageFamilyName', "throw 'STALE_APP' }\n      if ($null -ne $p.windowId)"]) {
      expect(WINDOWS_UIA_HELPER_SCRIPT).toContain(step)
    }
    expect(WINDOWS_UIA_HELPER_SCRIPT).toContain('UNSUPPORTED_METHOD')
    // A helper whose assemblies do not load keeps answering, with the cause, instead of exiting.
    expect(WINDOWS_UIA_HELPER_SCRIPT).toMatch(/try \{\nAdd-Type[^]*\} catch \{ \$startupFailure = [^]*code = 'HELPER_UNAVAILABLE'/u)
    expect(packWin32Point(120, 45)).toBe((45 << 16) | 120)

    const coordClick = Request.parse({
      method: 'click',
      params: { appHandle: 'app-1', windowId: 1024, x: 120, y: 45, mouseButton: 'left', clickCount: 1 },
    })
    const packets = buildWindowsPostMessageSequence(coordClick)
    expect(packets).toEqual([
      { hwnd: 1024, msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 0, lParam: packWin32Point(120, 45) },
      { hwnd: 1024, msg: WIN32_MESSAGES.WM_LBUTTONDOWN, wParam: 1, lParam: packWin32Point(120, 45) },
      { hwnd: 1024, msg: WIN32_MESSAGES.WM_LBUTTONUP, wParam: 0, lParam: packWin32Point(120, 45) },
    ])

    const axClick = Request.parse({
      method: 'click',
      params: { appHandle: 'app-1', snapshotId: 'snap-1', elementIndex: 3 },
    })
    expect(buildWindowsOperationPayload(axClick)).toMatchObject({ mechanism: 'uia-pattern', pattern: 'InvokePattern' })

    const setVal = Request.parse({
      method: 'setValue',
      params: { appHandle: 'app-1', snapshotId: 'snap-1', elementIndex: 2, value: 'hello' },
    })
    expect(buildWindowsOperationPayload(setVal)).toMatchObject({ mechanism: 'uia-pattern', pattern: 'ValuePattern' })

    const toggle = Request.parse({
      method: 'performSecondaryAction',
      params: { appHandle: 'app-1', snapshotId: 'snap-1', elementIndex: 4, action: 'toggle' },
    })
    expect(buildWindowsOperationPayload(toggle)).toMatchObject({ mechanism: 'uia-pattern', pattern: 'TogglePattern' })

    const shot = Request.parse({ method: 'screenshot', params: { appHandle: 'app-1', windowId: 1024 } })
    expect(buildWindowsOperationPayload(shot)).toMatchObject({ mechanism: 'print-window' })
  })

  it('registers with scope host on win32 and skips on non-Windows platforms', async () => {
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(ComputerUseRegistry)
      await ctx.plugin(Subprocess, [])
      const cfg = CuaConfig({})
      expect(registerWindowsCuaDriver(ctx, cfg, { platform: 'darwin' })).toBe(false)
      expect(ctx.computerUse.hasHostProvider()).toBe(false)

      expect(registerWindowsCuaDriver(ctx, cfg, { platform: 'win32' })).toBe(true)
      expect(ctx.computerUse.hasHostProvider()).toBe(true)
      expect(ctx.computerUse.resolveFor('same-world')?.scope).toBe('host')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Linux Host non-intrusive CUA driver', () => {
  it('detects Wayland wlroots virtual pointer vs X11 targeted window delivery', () => {
    expect(LINUX_HOST_HELPER_SCRIPT).toContain('Atspi')
    expect(LINUX_HOST_HELPER_SCRIPT).toContain('application_identity(match[\'pid\'])')
    expect(LINUX_HOST_HELPER_SCRIPT).toContain('UNSUPPORTED_METHOD')

    const wayland = detectLinuxDisplayBackend({ WAYLAND_DISPLAY: 'wayland-1', SWAYSOCK: '/run/sway.sock' })
    expect(wayland).toMatchObject({
      protocol: 'wayland',
      compositorSeat: 'sway',
      hasWlrVirtualPointer: true,
      captureTool: 'grim',
      inputTool: 'zwlr_virtual_pointer',
    })
    const waylandShot = buildLinuxWindowCommand(wayland, Request.parse({ method: 'screenshot', params: { appHandle: 'a', windowId: 1 } }))
    expect(waylandShot).toEqual({ mode: 'wayland-grim', commands: [['grim', '-t', 'png', '-']], nonIntrusive: true })

    const x11 = detectLinuxDisplayBackend({ DISPLAY: ':0' })
    expect(x11).toMatchObject({ protocol: 'x11', displayName: ':0', captureTool: 'import', inputTool: 'xdotool' })
    const x11Click = buildLinuxWindowCommand(x11, Request.parse({
      method: 'click',
      params: { appHandle: 'a', windowId: 77, x: 15, y: 25, mouseButton: 'left', clickCount: 1 },
    }))
    expect(x11Click.mode).toBe('x11-window')
    expect(x11Click.commands).toEqual([
      ['xdotool', 'mousemove', '--window', '77', '15', '25'],
      ['xdotool', 'click', '--window', '77', '--repeat', '1', '1'],
    ])
    const x11Shot = buildLinuxWindowCommand(x11, Request.parse({ method: 'screenshot', params: { appHandle: 'a', windowId: 77 } }))
    expect(x11Shot.commands).toEqual([['import', '-window', '77', 'png:-']])

    expect(detectLinuxDisplayBackend({}).protocol).toBe('unavailable')
  })

  it('registers with scope host on linux when a display backend is active', async () => {
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(ComputerUseRegistry)
      await ctx.plugin(Subprocess, [])
      const cfg = CuaConfig({})
      expect(registerLinuxCuaDriver(ctx, cfg, { platform: 'darwin', env: { DISPLAY: ':0' } })).toBe(false)
      expect(registerLinuxCuaDriver(ctx, cfg, { platform: 'linux', env: {} })).toBe(false)
      expect(registerLinuxCuaDriver(ctx, cfg, { platform: 'linux', env: { DISPLAY: ':0' } })).toBe(true)
      expect(ctx.computerUse.hasHostProvider()).toBe(true)
      expect(ctx.computerUse.resolveFor('same-world')?.scope).toBe('host')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
