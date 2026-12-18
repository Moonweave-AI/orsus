/** `cua` operations over a scripted desktop: AT-SPI replies, xdotool geometry, and input command lines. */
import { describe, expect, it } from 'vitest'
import { NativeError } from '@moonweaveai/orsus-cua/native-client'
import { Request } from '@moonweaveai/orsus-cua/protocol'
import type { CuaOperation } from '@moonweaveai/orsus-cua/api'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { AgentOperations, pngSize } from '../src/operations.ts'
import type { Config } from '../src/config.ts'
import { pngHeader, type Reply } from './support/fake-world.ts'
import { createRig, drive, ENVIRONMENT, type Rig } from './support/rig.ts'

const never = new AbortController().signal
const request = (method: string, params: Record<string, unknown>): CuaOperation => Request.parse({ method, params })

const TREE = {
  status: 'tree',
  elements: [
    { index: 0, depth: 0, reference: ':1.2:/app', role: 'application', name: 'Writer', text: null, states: [], actions: [], bounds: [0, 0, 800, 600] },
    { index: 1, depth: 1, reference: ':1.2:/save', role: 'push button', name: 'Save', text: null, states: ['enabled', 'showing'], actions: ['click'], bounds: [100, 200, 40, 20] },
    { index: 3, depth: 1, reference: ':1.2:/hidden', role: 'push button', name: 'Hidden', text: null, states: ['enabled'], actions: ['click'], bounds: [1, 2, 3, 4] },
    { index: 2, depth: 1, reference: ':1.2:/body', role: 'text', name: 'Body', text: 'hello', states: ['editable'], actions: [], bounds: null },
  ],
  truncated: false,
}

interface Script {
  apps: { pid: number; name: string }[]
  tree: object
  ok: boolean
  windows: string
  geometry: string
  frameExtents: string
  active: string
  /** Pointer position the fake X server reports; `mousemove` updates it unless `pointerStuck`. */
  pointer: { x: number; y: number }
  pointerStuck: boolean
}

function script(): Script {
  return {
    apps: [{ pid: 42, name: 'Writer' }], tree: TREE, ok: true, windows: '100\n',
    geometry: 'WINDOW=100\nX=10\nY=20\nWIDTH=800\nHEIGHT=600\n',
    frameExtents: '_NET_FRAME_EXTENTS:  not found.\n', active: '100\n',
    pointer: { x: 0, y: 0 }, pointerStuck: false,
  }
}

const X_WINDOW_INFO = `xwininfo: Window id: 0x64 "Doc - Writer"

  Absolute upper-left X:  10
  Absolute upper-left Y:  20
  Relative upper-left X:  4
  Relative upper-left Y:  22
  Width: 800
  Height: 600
  Depth: 24
  Visual: 0x21
  Visual Class: TrueColor
  Border width: 0
`

function replyFor(state: Script): (argv: readonly string[]) => Reply {
  return (argv) => {
    const [program, ...rest] = argv
    if (program === '/usr/bin/python3') {
      switch (argv[3]) {
        case 'apps': return { stdout: JSON.stringify({ apps: state.apps }) }
        case 'tree': return { stdout: JSON.stringify(state.tree) }
        case 'inspect': return { stdout: JSON.stringify({ status: 'element', element: TREE.elements.find(element => element.reference === argv[9]) }) }
        case 'set-value':
        case 'do-action': return { stdout: JSON.stringify({ status: 'action', ok: state.ok }) }
      }
    }
    if (program === 'xwininfo') return { stdout: X_WINDOW_INFO }
    if (program === 'xprop') return { stdout: state.frameExtents }
    if (program === 'xdotool' && !state.pointerStuck) {
      const move = rest.lastIndexOf('mousemove')
      if (move >= 0) state.pointer = { x: Number(rest[move + 1]), y: Number(rest[move + 2]) }
    }
    if (program === 'xdotool' && rest[0] === 'getmouselocation') return { stdout: `X=${state.pointer.x}\nY=${state.pointer.y}\nSCREEN=0\nWINDOW=100\n` }
    if (program === 'xdotool' || program === 'grim') {
      if (rest[0] === 'search') return { exitCode: state.windows === '' ? 1 : 0, stdout: state.windows }
      if (rest[0] === 'getwindowgeometry') return { stdout: state.geometry }
      if (rest[0] === 'getwindowname') return { stdout: 'Doc - Writer\n' }
      if (rest[0] === 'getactivewindow') return { stdout: state.active }
    }
    if (program === 'import' || program === 'grim') return { stdout: pngHeader(800, 600) }
    return {}
  }
}

interface Harness {
  readonly rig: Rig
  readonly state: Script
  readonly ops: AgentOperations
  run(req: CuaOperation, native?: Record<string, JsonValue>): Promise<JsonValue>
  commands(): string[]
}

function harness(overrides: Partial<Config> = {}): Harness {
  const rig = createRig(overrides)
  const state = script()
  rig.hooks.onWorld = (world) => { world.respond = replyFor(state) }
  const ops = new AgentOperations(rig.config, rig.clock)
  return {
    rig, state, ops,
    run: (req, native = {}) => drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop, signal) => ops.dispatch(desktop, req, native, signal))),
    commands: () => rig.worlds.flatMap(world => world.commands()),
  }
}

async function select(h: Harness): Promise<string> {
  const app = await h.run(request('getApp', { selector: 'writer' }))
  return (app as { appHandle: string }).appHandle
}

describe('observation', () => {
  it('lists and finds applications', async () => {
    const h = harness()
    expect(await h.run(request('listApps', {}))).toEqual([{ pid: 42, name: 'Writer' }])
    expect(await h.run(request('findApps', { query: 'WRIT' }))).toEqual([{ id: 'Writer', displayName: 'Writer', path: '/proc/42', isRunning: true, pid: 42 }])
    expect(await h.run(request('findApps', { query: 'nothing' }))).toEqual([])
    await h.rig.pool.dispose()
  })

  it('reports capabilities with X-only methods on an X display', async () => {
    const x = harness()
    const capabilities = await x.run(request('getCapabilities', {})) as { methods: string[] }
    expect(capabilities).toMatchObject({ platform: 'linux', coordinateSpace: 'screenshot-pixels', browser: false, fullDisplay: true })
    expect(capabilities.methods).toEqual(expect.arrayContaining(['activate', 'show', 'annotate']) as string[])
    const wayland = harness({ display: 'wayland', displayName: 'wayland-1' })
    const waylandCapabilities = await wayland.run(request('getCapabilities', {})) as { methods: string[] }
    expect(waylandCapabilities.methods).not.toContain('activate')
    expect(waylandCapabilities.methods).toContain('annotate')
    expect(waylandCapabilities).toMatchObject({ fullDisplay: false })
    await x.rig.pool.dispose()
    await wayland.rig.pool.dispose()
  })

  it('echoes annotate marks without running desktop commands', async () => {
    const h = harness()
    await h.run(request('getCapabilities', {}))
    const before = h.commands().length
    const marks = [{ x: 10, y: 20, w: 80, h: 30, label: 'Save', n: 1 }]
    expect(await h.run(request('annotate', { marks }))).toEqual({ marks })
    expect(h.commands().slice(before)).toEqual([])
    await h.rig.pool.dispose()
  })

  it('captures the whole X display and moves the pointer to display coordinates without an application', async () => {
    const h = harness()
    expect(await h.run(request('screenshot', {}))).toMatchObject({
      pixelWidth: 800, pixelHeight: 600, bounds: { x: 0, y: 0, width: 800, height: 600 }, coordinateSpace: 'display-points',
    })
    expect(h.commands().at(-1)).toBe('import -window root png:-')
    expect(await h.run(request('click', { x: 10, y: 20 }), { x: 10, y: 20 })).toEqual({ dispatched: true, verified: false, pointerAtTarget: true })
    expect(h.commands().slice(-2)).toEqual(['xdotool mousemove 10 20 click --repeat 1 --delay 80 1', 'xdotool getmouselocation --shell'])
    expect(h.ops.lastPointer()).toEqual({ x: 10, y: 20 })
    await h.run(request('pressKey', { key: 'Return' }))
    expect(h.commands().at(-1)).toBe('xdotool key -- Return')
    await h.rig.pool.dispose()
  })

  it('glides the pointer from the read-back position of the previous pointer input', async () => {
    const h = harness({ pointerGlideMs: 32, pointerGlideStepMs: 16 })
    await h.run(request('click', { x: 10, y: 20 }), { x: 10, y: 20 })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 10 20 click --repeat 1 --delay 80 1')
    expect(await h.run(request('hover', { x: 110, y: 20 }), { x: 110, y: 20 })).toMatchObject({ pointerAtTarget: true })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 60 20 sleep 0.016 mousemove 110 20')
    await h.rig.pool.dispose()
  })

  it('reports a pointer that did not reach the target', async () => {
    const h = harness()
    h.state.pointerStuck = true
    expect(await h.run(request('hover', { x: 50, y: 60 }), { x: 50, y: 60 })).toMatchObject({ pointerAtTarget: false, systemPointerMoved: false })
    await h.rig.pool.dispose()
  })

  it('refuses display-scoped operations on a Wayland desktop with the corrective call', async () => {
    const h = harness({ display: 'wayland', displayName: 'wayland-1' })
    await expect(h.run(request('screenshot', {}))).rejects.toMatchObject({ code: 'FULL_DISPLAY_UNSUPPORTED', message: expect.stringContaining('getApp') as string })
    await expect(h.run(request('click', { x: 10, y: 20 }), { x: 10, y: 20 })).rejects.toMatchObject({ code: 'FULL_DISPLAY_UNSUPPORTED' })
    await h.rig.pool.dispose()
  })

  it('never launches a pid or window id that matches no running application', async () => {
    const h = harness()
    await expect(h.run(request('getApp', { selector: '283' }))).rejects.toMatchObject({ code: 'APP_NOT_FOUND', message: expect.stringContaining('listApps') as string })
    expect(h.commands().filter(command => command.startsWith('gtk-launch'))).toEqual([])
    await h.rig.pool.dispose()
  })

  it('reports an unknown desktop entry as a missing application instead of a command failure', async () => {
    const h = harness()
    h.rig.hooks.onWorld = (world) => {
      const base = replyFor(h.state)
      world.respond = argv => argv[0] === 'gtk-launch' ? { exitCode: 2, stderr: 'gtk-launch: no such application chromium-browser' } : base(argv)
    }
    await expect(h.run(request('getApp', { selector: 'chromium-browser' }))).rejects.toMatchObject({ code: 'APP_NOT_FOUND' })
    await h.rig.pool.dispose()
  })

  it('selects a running application by name or pid and rejects unknown handles', async () => {
    const h = harness()
    expect(await h.run(request('getApp', { selector: 'Writer' }))).toEqual({ appHandle: 'app:1:42', pid: 42, name: 'Writer' })
    expect(await h.run(request('getApp', { selector: 'rit' }))).toMatchObject({ pid: 42 })
    expect(await h.run(request('getApp', { selector: '42' }))).toMatchObject({ pid: 42 })
    await expect(h.run(request('listWindows', { appHandle: 'app:9:42' }))).rejects.toMatchObject({ code: 'STALE_APP' })
    await expect(h.run(request('listWindows', { appHandle: 'nonsense' }))).rejects.toBeInstanceOf(NativeError)
    await h.rig.pool.dispose()
  })

  it('launches an application that is not running and waits for it to appear', async () => {
    const h = harness()
    h.state.apps = []
    const reply = replyFor(h.state)
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        const out = reply(argv)
        if (argv[0] === 'gtk-launch') h.state.apps = [{ pid: 7, name: 'soffice' }]
        return out
      }
    }
    expect(await h.run(request('getApp', { selector: 'soffice' }))).toEqual({ appHandle: 'app:1:7', pid: 7, name: 'soffice' })
    expect(h.commands()).toContain('gtk-launch soffice')
    await h.rig.pool.dispose()
  })

  it('accepts the one new application when its name differs from the launched entry id', async () => {
    const h = harness()
    const reply = replyFor(h.state)
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[0] === 'gtk-launch') h.state.apps = [{ pid: 42, name: 'Writer' }, { pid: 8, name: 'mousepad' }]
        return reply(argv)
      }
    }
    expect(await h.run(request('getApp', { selector: 'org.xfce.mousepad' }))).toEqual({ appHandle: 'app:1:8', pid: 8, name: 'mousepad' })
    await h.rig.pool.dispose()
  })

  it('does not guess when several applications appear', async () => {
    const h = harness()
    const reply = replyFor(h.state)
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[0] === 'gtk-launch') h.state.apps = [{ pid: 42, name: 'Writer' }, { pid: 8, name: 'a' }, { pid: 9, name: 'b' }]
        return reply(argv)
      }
    }
    await expect(h.run(request('getApp', { selector: 'org.entry' }))).rejects.toMatchObject({ code: 'APP_NOT_FOUND' })
    await h.rig.pool.dispose()
  })

  it('gives up when a launched application never appears', async () => {
    const h = harness()
    h.state.apps = []
    await expect(h.run(request('getApp', { selector: 'ghost' }))).rejects.toMatchObject({ code: 'APP_NOT_FOUND' })
    await h.rig.pool.dispose()
  })

  it('lists windows from xdotool and skips empty ones', async () => {
    const h = harness()
    const handle = await select(h)
    h.state.windows = '100\nnoise\n'
    expect(await h.run(request('listWindows', { appHandle: handle }))).toHaveLength(1)
    h.state.windows = ''
    expect(await h.run(request('listWindows', { appHandle: handle }))).toEqual([])
    h.state.windows = '100\nnoise\n'
    h.state.geometry = 'X=0\nY=0\nWIDTH=0\nHEIGHT=0\n'
    expect(await h.run(request('listWindows', { appHandle: handle }))).toEqual([])
    h.state.geometry = 'WINDOW=100\nX=10\nY=20\nWIDTH=800\nHEIGHT=600\n'
    expect(await h.run(request('listWindows', { appHandle: handle }))).toEqual([{
      windowId: 100, pid: 42, appName: 'Writer', title: 'Doc - Writer', bounds: { x: 10, y: 20, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true,
    }])
    await h.rig.pool.dispose()
  })

  it('reports one full-screen window on Wayland', async () => {
    const h = harness({ display: 'wayland', displayName: 'wayland-1', width: 640, height: 480 })
    const handle = await select(h)
    expect(await h.run(request('listWindows', { appHandle: handle }))).toMatchObject([{ windowId: 1, bounds: { x: 0, y: 0, width: 640, height: 480 } }])
    await h.rig.pool.dispose()
  })

  it('reads state as an indented tree with a snapshot id', async () => {
    const h = harness()
    const handle = await select(h)
    const state = await h.run(request('getState', { appHandle: handle })) as Record<string, JsonValue>
    expect(state).toMatchObject({ appHandle: handle, pid: 42, windowId: null, focusedWindowId: 100, snapshotId: 'snapshot-1', truncated: false })
    expect(state.tree).toBe('[0] application "Writer"\n  [1] push button "Save"\n  [3] push button "Hidden"\n  [2] text "Body" = "hello"')
    const detailed = await h.run(request('getState', { appHandle: handle, details: true })) as { tree: string }
    expect(detailed.tree).toContain('[1] push button "Save" {enabled,showing} actions: click @100,200,40,20')
    await h.rig.pool.dispose()
  })

  it('rejects a window that no longer exists and tolerates an unfocused desktop', async () => {
    const h = harness()
    const handle = await select(h)
    await expect(h.run(request('getState', { appHandle: handle, windowId: 5 }))).rejects.toMatchObject({ code: 'STALE_WINDOW' })
    h.state.active = 'garbage'
    expect(await h.run(request('getState', { appHandle: handle }))).toMatchObject({ focusedWindowId: null })
    await h.rig.pool.dispose()
  })

  it('does not ask a Wayland desktop for the active window', async () => {
    const h = harness({ display: 'wayland', displayName: 'wayland-1' })
    const handle = await select(h)
    expect(await h.run(request('getState', { appHandle: handle }))).toMatchObject({ focusedWindowId: 1 })
    expect(h.commands().some(line => line.includes('getactivewindow'))).toBe(false)
    await h.rig.pool.dispose()
  })

  it('forgets handles and snapshots after a reset', async () => {
    const h = harness()
    const handle = await select(h)
    await h.run(request('getState', { appHandle: handle }))
    h.ops.reset()
    await expect(h.run(request('click', { appHandle: handle, snapshotId: 'snapshot-1', elementIndex: 1 }))).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
    await h.rig.pool.dispose()
  })
})

describe('input', () => {
  const snapshotted = async (h: Harness): Promise<{ appHandle: string; snapshotId: string }> => {
    const appHandle = await select(h)
    const state = await h.run(request('getState', { appHandle })) as { snapshotId: string }
    return { appHandle, snapshotId: state.snapshotId }
  }

  it('clicks the center of an element', async () => {
    const h = harness()
    const target = await snapshotted(h)
    expect(await h.run(request('click', { ...target, elementIndex: 1, mouseButton: 'right', clickCount: 2 }))).toEqual({ dispatched: true, verified: false, pointerAtTarget: true })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 120 210 click --repeat 2 --delay 80 3')
    await h.rig.pool.dispose()
  })

  it('refuses elements without bounds and unknown element indices', async () => {
    const h = harness()
    const target = await snapshotted(h)
    await expect(h.run(request('click', { ...target, elementIndex: 2 }))).rejects.toMatchObject({ code: 'ELEMENT_NOT_VISIBLE' })
    await expect(h.run(request('click', { ...target, elementIndex: 3 }))).rejects.toMatchObject({ code: 'ELEMENT_NOT_VISIBLE' })
    await expect(h.run(request('click', { ...target, elementIndex: 9 }))).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
    await h.rig.pool.dispose()
  })

  it('offsets window coordinates by the window origin', async () => {
    const h = harness({ pointerGlideMs: 0 })
    const appHandle = await select(h)
    await h.run(request('click', { appHandle, windowId: 100, x: 30, y: 40 }), { windowId: 100, x: 30, y: 40 })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 40 60 click --repeat 1 --delay 80 1')
    await h.run(request('hover', { appHandle, windowId: 100, x: 1, y: 2 }), { windowId: 100, x: 1, y: 2 })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 11 22')
    await h.rig.pool.dispose()
  })

  it('hovers an element with the system pointer', async () => {
    const h = harness()
    const target = await snapshotted(h)
    expect(await h.run(request('hover', { ...target, elementIndex: 1 }))).toMatchObject({ hoverRoute: 'system-pointer', systemPointerMoved: true })
    await h.rig.pool.dispose()
  })

  it('scrolls at a window point and drags between two', async () => {
    const h = harness({ pointerGlideMs: 0 })
    const appHandle = await select(h)
    await h.run(request('scroll', { appHandle, windowId: 100, x: 5, y: 6, deltaLinesX: 0, deltaLinesY: 2 }), { windowId: 100, x: 5, y: 6 })
    expect(h.commands().slice(-3, -1)).toEqual(['xdotool mousemove 15 26', 'xdotool click --repeat 2 5'])
    await h.run(request('drag', { appHandle, windowId: 100, fromX: 1, fromY: 2, toX: 3, toY: 4 }), { fromX: 1, fromY: 2, toX: 3, toY: 4 })
    expect(h.commands().at(-2)).toBe('xdotool mousemove 11 22 mousedown 1 mousemove 13 24 mouseup 1')
    await h.rig.pool.dispose()
  })

  it('types, pastes text, and presses keys for the selected application', async () => {
    const h = harness()
    const appHandle = await select(h)
    await h.run(request('typeText', { appHandle, text: 'hello' }))
    await h.run(request('paste', { appHandle, text: 'pasted' }))
    await h.run(request('pressKey', { appHandle, key: 's', modifiers: ['control'] }))
    expect(h.commands().slice(-3)).toEqual(['xdotool type --delay 8 -- hello', 'xdotool type --delay 8 -- pasted', 'xdotool key -- ctrl+s'])
    await h.rig.pool.dispose()
  })

  it('refuses HTML paste, selectText, and input for a stale handle', async () => {
    const h = harness()
    const appHandle = await select(h)
    await expect(h.run(request('paste', { appHandle, text: '<b>x</b>', format: 'html' }))).rejects.toMatchObject({ code: 'UNSUPPORTED' })
    await expect(h.run(request('selectText', { appHandle, snapshotId: 's', elementIndex: 0, text: 'x' }))).rejects.toMatchObject({ code: 'UNSUPPORTED' })
    await expect(h.run(request('typeText', { appHandle: 'app:7:42', text: 'x' }))).rejects.toMatchObject({ code: 'STALE_APP' })
    await h.rig.pool.dispose()
  })

  it('writes values and runs actions through AT-SPI and reports refusals', async () => {
    const h = harness()
    const target = await snapshotted(h)
    expect(await h.run(request('setValue', { ...target, elementIndex: 2, value: 'new' }))).toEqual({ dispatched: true, verified: false })
    expect(await h.run(request('performSecondaryAction', { ...target, elementIndex: 1, action: 'click' }))).toEqual({ dispatched: true, verified: false })
    h.state.ok = false
    await expect(h.run(request('setValue', { ...target, elementIndex: 2, value: 'new' }))).rejects.toMatchObject({ code: 'ACTION_REFUSED' })
    await expect(h.run(request('performSecondaryAction', { ...target, elementIndex: 1, action: 'nope' }))).rejects.toThrow('the action "nope"')
    await h.rig.pool.dispose()
  })

  it('sends the observed window scope and AT-SPI references on retained element calls', async () => {
    const h = harness()
    const reply = replyFor(h.state)
    const seen: (readonly string[])[] = []
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[3] === 'tree' || argv[3] === 'set-value') seen.push(argv.slice(3))
        if (argv[3] === 'set-value') return { stdout: JSON.stringify({ status: 'stale-element' }) }
        return reply(argv)
      }
    }
    const appHandle = await select(h)
    const { snapshotId, tree } = await h.run(request('getState', { appHandle, windowId: 100 })) as { snapshotId: string; tree: string }
    expect(tree).not.toContain(':1.2:')
    await expect(h.run(request('setValue', { appHandle, snapshotId, elementIndex: 2, value: 'new' })))
      .rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
    const scope = JSON.stringify({ title: 'Doc - Writer', bounds: [[10, 20, 800, 600]] })
    expect(seen).toEqual([
      ['tree', '42', '2000', '25', scope],
      ['set-value', '42', '2000', '25', scope, ':1.2:/app', ':1.2:/body', 'new'],
    ])
    await h.rig.pool.dispose()
  })

  it('matches decorated GTK windows using the frame bounds on reads and retained actions', async () => {
    const h = harness()
    h.state.geometry = 'WINDOW=100\nX=14\nY=42\nWIDTH=800\nHEIGHT=600\n'
    h.state.frameExtents = '_NET_FRAME_EXTENTS(CARDINAL) = 4, 5, 22, 6\n'
    const reply = replyFor(h.state)
    const scope = JSON.stringify({ title: 'Doc - Writer', bounds: [[10, 20, 800, 600], [6, -2, 809, 628]] })
    const seen: string[] = []
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[3] === 'tree' || argv[3] === 'set-value') {
          seen.push(argv[3])
          if (argv[7] !== scope) return { stdout: JSON.stringify({ status: 'stale-scope' }) }
        }
        return reply(argv)
      }
    }
    const appHandle = await select(h)
    const state = await h.run(request('getState', { appHandle, windowId: 100 })) as { snapshotId: string }
    await expect(h.run(request('setValue', { appHandle, snapshotId: state.snapshotId, elementIndex: 2, value: 'new' })))
      .resolves.toEqual({ dispatched: true, verified: false })
    expect(seen).toEqual(['tree', 'set-value'])
    await h.rig.pool.dispose()
  })

  it('refuses window scoping when a same-title sibling shares the frame bounds', async () => {
    const h = harness()
    h.state.windows = '100\n101\n'
    h.state.frameExtents = '_NET_FRAME_EXTENTS(CARDINAL) = 4, 5, 22, 6\n'
    const reply = replyFor(h.state)
    h.rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[2] === '101' && argv[0] === 'xwininfo') return {
          stdout: X_WINDOW_INFO.replace('0x64', '0x65').replace('X:  10', 'X:  6').replace('Y:  20', 'Y:  -2')
            .replace('Width: 800', 'Width: 809').replace('Height: 600', 'Height: 628'),
        }
        if (argv[2] === '101' && argv[0] === 'xprop') return { stdout: '_NET_FRAME_EXTENTS:  not found.\n' }
        if (argv[3] === '101' && argv[1] === 'getwindowgeometry') return { stdout: 'WINDOW=101\nX=6\nY=-2\nWIDTH=809\nHEIGHT=628\n' }
        return reply(argv)
      }
    }
    const appHandle = await select(h)
    await expect(h.run(request('getState', { appHandle, windowId: 100 }))).rejects.toMatchObject({ code: 'STALE_WINDOW' })
    await h.rig.pool.dispose()
  })

  it.each([
    ['client geometry', 'xwininfo', X_WINDOW_INFO.replace('Width: 800', 'Width: invalid')],
    ['frame extents', 'xprop', '_NET_FRAME_EXTENTS(CARDINAL) = 4, 5, 22\n'],
  ])('fails a scoped read when X11 returns malformed %s', async (_field, command, stdout) => {
    const h = harness()
    const reply = replyFor(h.state)
    h.rig.hooks.onWorld = (world) => {
      world.respond = argv => argv[0] === command ? { stdout } : reply(argv)
    }
    const appHandle = await select(h)
    await expect(h.run(request('getState', { appHandle, windowId: 100 })))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_COMMAND' })
    await h.rig.pool.dispose()
  })

  it('activates and shows windows on an X display only', async () => {
    const h = harness()
    const appHandle = await select(h)
    expect(await h.run(request('activate', { appHandle }))).toEqual({ dispatched: true, verified: false })
    expect(await h.run(request('show', { appHandle, windowId: 100 }))).toEqual({ dispatched: true, verified: false, windowId: 100, foregroundChanged: null })
    expect(await h.run(request('show', { appHandle }))).toMatchObject({ windowId: null })
    expect(h.commands().filter(line => line.startsWith('xdotool windowactivate'))).toHaveLength(3)
    h.state.windows = ''
    await expect(h.run(request('activate', { appHandle }))).rejects.toMatchObject({ code: 'STALE_WINDOW' })
    const wayland = harness({ display: 'wayland', displayName: 'wayland-1' })
    const waylandHandle = await select(wayland)
    await expect(wayland.run(request('activate', { appHandle: waylandHandle }))).rejects.toMatchObject({ code: 'UNSUPPORTED' })
    await h.rig.pool.dispose()
    await wayland.rig.pool.dispose()
  })

  it('maps wayland input to ydotool', async () => {
    const h = harness({ display: 'wayland', displayName: 'wayland-1' })
    const appHandle = await select(h)
    await h.run(request('pressKey', { appHandle, key: 'Return' }))
    expect(h.commands().at(-1)).toBe('ydotool key 28:1 28:0')
    await h.rig.pool.dispose()
  })
})

describe('screenshot', () => {
  it('captures one window as PNG with its bounds', async () => {
    const h = harness()
    const appHandle = await select(h)
    const shot = await h.run(request('screenshot', { appHandle, windowId: 100 })) as Record<string, JsonValue>
    expect(shot).toMatchObject({ mimeType: 'image/png', pixelWidth: 800, pixelHeight: 600, windowId: 100, coordinateSpace: 'window-points', bounds: { x: 10, y: 20, width: 800, height: 600 } })
    expect(Buffer.from(shot.data as string, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(h.commands().at(-1)).toBe('import -window 100 png:-')
    await h.rig.pool.dispose()
  })

  it('captures the region of a Wayland output with grim', async () => {
    const h = harness({ display: 'wayland', displayName: 'wayland-1', width: 640, height: 480 })
    const appHandle = await select(h)
    await h.run(request('screenshot', { appHandle, windowId: 1 }))
    expect(h.commands().at(-1)).toBe('grim -g 0,0 640x480 -')
    await h.rig.pool.dispose()
  })

  it('rejects output that is not a PNG', async () => {
    const h = harness()
    const appHandle = await select(h)
    const world = h.rig.worlds[0]
    if (world === undefined) throw new Error('no world')
    const reply = replyFor(h.state)
    world.respond = argv => argv[0] === 'import' ? { stdout: 'not an image at all, definitely not' } : reply(argv)
    await expect(h.run(request('screenshot', { appHandle, windowId: 100 }))).rejects.toMatchObject({ code: 'COMPUTER_ENV_COMMAND' })
    await h.rig.pool.dispose()
  })
})

describe('pngSize', () => {
  it('reads the header dimensions', () => {
    expect(pngSize(pngHeader(3, 4))).toEqual({ width: 3, height: 4 })
  })
})
