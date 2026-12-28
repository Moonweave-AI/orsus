/**
 * The Windows host-screen driver on a real Windows: koffi, the Win32 bindings and UI Automation. A build machine may
 * have no usable desktop, so every truthful state passes as long as the flags and the explanation belong together.
 * Where there is a desktop, one test takes a picture and clicks and types into windows it opens itself.
 */
import { spawn } from 'node:child_process'
import { release } from 'node:os'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { createLiveWin32Backend, createWindowsHostScreenDriver } from '../src/drivers/windows/index.ts'

const windows = process.platform === 'win32'
const TIMEOUT = { timeout: 60_000 }

/** A window of another process with one button that prints each click it gets. */
async function openButton(): Promise<{ readonly pid: number; clicks(): number }> {
  const script = `
    Add-Type -AssemblyName System.Windows.Forms
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'button window'
    $form.StartPosition = 'Manual'
    $form.Location = New-Object System.Drawing.Point(120, 120)
    $form.Size = New-Object System.Drawing.Size(320, 240)
    $form.TopMost = $true
    $button = New-Object System.Windows.Forms.Button
    $button.Dock = 'Fill'
    $button.add_Click({ [Console]::Out.WriteLine('clicked') })
    $form.Controls.Add($button)
    $form.add_Shown({ $form.Activate(); [Console]::Out.WriteLine('ready') })
    [System.Windows.Forms.Application]::Run($form)
  `
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-Command', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  onTestFinished(() => { child.kill() })
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => { output += chunk })
  await vi.waitFor(() => { expect(output).toContain('ready') }, { timeout: 60_000 })
  return { pid: child.pid!, clicks: () => [...output.matchAll(/clicked/gu)].length }
}

/** A window of another process that prints what is typed into its text box. */
async function openWindow(title: string, left: number): Promise<{ readonly pid: number; typed(): string }> {
  const script = `
    Add-Type -AssemblyName System.Windows.Forms
    $form = New-Object System.Windows.Forms.Form
    $form.Text = '${title}'
    $form.StartPosition = 'Manual'
    $form.Location = New-Object System.Drawing.Point(${String(left)}, 40)
    $form.Size = New-Object System.Drawing.Size(320, 240)
    $form.TopMost = $true
    $box = New-Object System.Windows.Forms.TextBox
    $box.Multiline = $true
    $box.Dock = 'Fill'
    $box.add_TextChanged({ [Console]::Out.WriteLine('typed:' + $box.Text) })
    $form.Controls.Add($box)
    $form.add_Shown({ $form.Activate(); [Console]::Out.WriteLine('ready') })
    [System.Windows.Forms.Application]::Run($form)
  `
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-Command', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  onTestFinished(() => { child.kill() })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => { output += chunk })
  }
  await vi.waitFor(() => { expect(output).toContain('ready') }, { timeout: 60_000 })
  return { pid: child.pid!, typed: () => [...output.matchAll(/typed:(.*)/gu)].at(-1)?.[1]?.trim() ?? '' }
}

describe.skipIf(!windows)('Windows host screen on real Windows (skipped: needs the Win32 system libraries)', () => {
  function driver() {
    const backend = createLiveWin32Backend()
    const created = createWindowsHostScreenDriver(resolveConfig(), { backend })
    onTestFinished(() => created.dispose())
    return { backend, created }
  }

  it('loads koffi, reads the Windows version and answers the lock state and permissions truthfully', TIMEOUT, async () => {
    const { backend, created } = driver()
    expect(created.getBuildInfo().build).toBe(Number(release().split('.')[2]))
    const locked = await backend.isSessionLocked()
    const permissions = await created.checkPermissions()
    console.log('[windows-real] host screen', JSON.stringify({ build: release(), locked, permissions }))
    expect(JSON.stringify(permissions)).not.toContain('PERMISSION_DENIED')
    expect(permissions.sessionLocked).toBe(locked)

    const flags = [permissions.screenRecording, permissions.accessibility, permissions.listenEvent]
    const code = permissions.problem?.code
    // A build machine is new enough and its bindings load, so those two causes would be faults.
    expect(code).not.toBe('CAPTURE_UNSUPPORTED')
    if (locked === true) {
      expect(code).toBe('SCREEN_LOCKED')
      expect(flags).toEqual([false, false, false])
    } else if (!permissions.screenRecording) {
      expect(code).toBe('DISPLAY_UNAVAILABLE')
    } else if (flags.includes(false)) {
      expect(code).toBe('HELPER_UNAVAILABLE')
    } else {
      expect(permissions.problem).toBeUndefined()
    }
    // UI Automation is part of every Windows, with or without a person at the screen.
    if (locked !== true) expect(permissions.accessibility).toBe(true)
  })

  it('lists monitors consistently with what it reported', TIMEOUT, async () => {
    const { backend } = driver()
    const access = await backend.probeAccess!()
    if (access.screenRecording) {
      const monitors = await backend.enumerateMonitors()
      console.log('[windows-real] monitors', JSON.stringify(monitors, (_, value: unknown) => typeof value === 'bigint' ? String(value) : value))
      expect(monitors.length).toBeGreaterThan(0)
      expect(monitors.filter(monitor => monitor.primary)).toHaveLength(1)
      for (const monitor of monitors) {
        expect(monitor.pixelBounds.width).toBeGreaterThan(0)
        expect(monitor.pixelBounds.height).toBeGreaterThan(0)
        expect(monitor.dpiX).toBeGreaterThan(0)
      }
      // A second call proves that the thread's DPI setting was put back.
      expect(await backend.enumerateMonitors()).toEqual(monitors)
    } else {
      console.log('[windows-real] no usable display:', access.displayFailure ?? 'no monitor reported')
    }
  })

  it('calls UI Automation, the pointer and the window list without a fault', TIMEOUT, async () => {
    const { backend } = driver()
    // Each call goes through function addresses read from COM tables; a wrong one ends the test process.
    const focused = await backend.getFocusedElement()
    const atPoint = await backend.inspectElementAtPoint(1, 1)
    const pointer = await backend.getCursorPosition()
    const own = (await backend.listWindows()).filter(window => window.pid === process.pid)
    console.log('[windows-real] automation', JSON.stringify({ focused: focused?.pid, atPoint: atPoint?.pid, pointer, own: own.length }))
    for (const element of [focused, atPoint]) {
      if (element !== undefined) expect(typeof element.isPassword).toBe('boolean')
    }
    expect(Array.isArray(own)).toBe(true)
  })

  // Two PowerShell windows load .NET first, which alone can take most of a minute on a busy build machine.
  it('takes a picture with another process\'s Orsus window on screen and works in an ordinary window', { timeout: 180_000 }, async () => {
    const state = await driver().created.checkPermissions()
    if (state.problem?.stopsCapture === true || !state.screenRecording) {
      console.log('[windows-real] no usable desktop, picture and input not tried:', JSON.stringify(state.problem))
      expect(['SCREEN_LOCKED', 'DISPLAY_UNAVAILABLE']).toContain(state.problem?.code)
      return
    }
    const orsus = await openWindow('orsus window', 40)
    const target = await openWindow('target window', 480)
    const backend = createLiveWin32Backend()
    const screen = createWindowsHostScreenDriver(resolveConfig({ orsusProcessPids: [orsus.pid], captureFormat: 'png' }), { backend })
    onTestFinished(() => screen.dispose())
    const windowOf = async (pid: number) => (await backend.listWindows()).find(window => window.pid === pid)!
    const hidden = await windowOf(orsus.pid)

    const frame = await screen.captureDisplay()
    const [monitor] = (await backend.enumerateMonitors()).filter(item => item.id === frame.displayId)
    const area = monitor!.pixelBounds
    const { data, info } = await sharp(frame.bytes).raw().toBuffer({ resolveWithObject: true })
    const middle = {
      x: Math.round(hidden.bounds.x + hidden.bounds.width / 2 - area.x),
      y: Math.round(hidden.bounds.y + hidden.bounds.height / 2 - area.y),
    }
    const at = (middle.y * info.width + middle.x) * info.channels
    expect([...data.subarray(at, at + 3)]).toEqual([128, 128, 128])

    const open = await windowOf(target.pid)
    const scale = monitor!.dpiX / 96
    const x = Math.round((open.bounds.x + open.bounds.width / 2 - area.x) / scale)
    const y = Math.round((open.bounds.y + open.bounds.height / 2 - area.y) / scale)
    await screen.dispatchInput(frame.displayId, { kind: 'hover', x, y })
    await screen.dispatchInput(frame.displayId, { kind: 'click', x, y })
    await screen.dispatchInput(frame.displayId, { kind: 'typeText', text: 'orsus check' })
    await vi.waitFor(() => { expect(target.typed()).toBe('orsus check') }, { timeout: 15_000 })
    await screen.releaseHeldInputs()
    console.log('[windows-real] picture, pointer and typing worked')
  })

  it('clicks a button of another process by posted messages and by SendInput', { timeout: 120_000 }, async () => {
    const state = await driver().created.checkPermissions()
    if (state.problem?.stopsCapture === true || !state.screenRecording) return
    const button = await openButton()
    const { backend, created } = driver()
    const open = (await backend.listWindows()).find(window => window.pid === button.pid)!
    const center = { x: open.bounds.x + open.bounds.width / 2, y: open.bounds.y + open.bounds.height / 2 }
    const monitor = (await backend.enumerateMonitors()).find(({ pixelBounds: area }) =>
      center.x >= area.x && center.x < area.x + area.width && center.y >= area.y && center.y < area.y + area.height)!
    const scale = monitor.dpiX / 96
    const click = {
      kind: 'click', x: (center.x - monitor.pixelBounds.x) / scale, y: (center.y - monitor.pixelBounds.y) / scale,
    } as const
    const posted = await created.dispatchInput(monitor.id, { ...click, preferredTier: 2 })
    await vi.waitFor(() => { expect(button.clicks()).toBe(1) }, { timeout: 15_000 })
    const sent = await created.dispatchInput(monitor.id, { ...click, preferredTier: 3 })
    await vi.waitFor(() => { expect(button.clicks()).toBe(2) }, { timeout: 15_000 })
    console.log('[windows-real] button clicked with tiers', posted.tier, sent.tier)
  })
})
