// @vitest-environment jsdom
/** The screencast surface forwards scaled input while controlled; the VNC surface drives a viewer. */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { ScreencastSurface } from '../src/client/ScreencastSurface.tsx'
import { loadNoVnc, VncSurface, type VncViewer, type VncViewerFactory } from '../src/client/VncSurface.tsx'
import type { VncPipe } from '../src/client/model.ts'
import type { ViewInput } from '../src/types.ts'

type RfbChannel = Parameters<VncViewerFactory>[1]

interface RfbInstance {
  target: HTMLElement
  channel: RfbChannel
  viewOnly: boolean
  scaleViewport: boolean
  focusOnClick: boolean
}
const rfb = vi.hoisted(() => ({ instances: [] as RfbInstance[] }))
vi.mock('@novnc/novnc/lib/rfb.js', () => ({
  default: class {
    viewOnly = false
    scaleViewport = false
    focusOnClick = false
    constructor(public target: HTMLElement, public channel: RfbChannel) { rfb.instances.push(this) }
    disconnect(): void {}
    addEventListener(): void {}
  },
}))

afterEach(cleanup)

const screen = { data: 'IMG', width: 1000, height: 500 }

function mountScreencast(controlling: boolean) {
  const send = vi.fn<(input: ViewInput) => void>()
  const blocked = vi.fn()
  const view = render(<ScreencastSurface screen={screen} label="Live browser" controlling={controlling} send={send} blocked={blocked} />)
  const surface = view.getByRole('application')
  const image = view.container.querySelector('img')!
  image.getBoundingClientRect = () => ({
    left: 10, top: 20, width: 500, height: 250, right: 510, bottom: 270, x: 10, y: 20, toJSON: () => ({}),
  })
  return { send, blocked, surface, image, view }
}

describe('ScreencastSurface', () => {
  it('draws the frame and nothing without one', () => {
    const { image } = mountScreencast(false)
    expect(image.getAttribute('src')).toBe('data:image/jpeg;base64,IMG')
    cleanup()
    const empty = render(<ScreencastSurface screen={undefined} label="x" controlling={false} send={vi.fn()} blocked={vi.fn()} />)
    expect(empty.container.querySelector('img')).toBeNull()
  })

  it('asks for a takeover instead of sending input while the agent has control', () => {
    const { send, blocked, surface } = mountScreencast(false)
    fireEvent.pointerMove(surface, { clientX: 20, clientY: 30 })
    fireEvent.pointerDown(surface, { clientX: 20, clientY: 30 })
    fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' })
    fireEvent.keyUp(surface, { key: 'a', code: 'KeyA' })
    fireEvent.wheel(surface, { deltaY: 10 })
    fireEvent.paste(surface, { clipboardData: { getData: () => 'x' } })
    expect(send).not.toHaveBeenCalled()
    expect(blocked).toHaveBeenCalledTimes(2)
    expect(fireEvent.contextMenu(surface)).toBe(true)
  })

  it('scales pointer positions to the frame and sends press, release, and held-button moves', async () => {
    const { send, surface } = mountScreencast(true)
    const capture = vi.fn()
    surface.setPointerCapture = capture
    fireEvent.pointerDown(surface, { clientX: 260, clientY: 145, button: 2, buttons: 2, detail: 2, ctrlKey: true })
    expect(send).toHaveBeenLastCalledWith({ type: 'pointer', action: 'down', x: 500, y: 250, clicks: 2, button: 'right', modifiers: 2 })
    expect(capture).toHaveBeenCalled()
    fireEvent.pointerUp(surface, { clientX: 10, clientY: 20, button: 0, detail: 0, shiftKey: true, altKey: true, metaKey: true })
    expect(send).toHaveBeenLastCalledWith({ type: 'pointer', action: 'up', x: 0, y: 0, clicks: 1, button: 'left', modifiers: 13 })
    fireEvent.pointerUp(surface, { clientX: 10, clientY: 20, button: 9 })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ button: 'left' }))
    for (const [buttons, expected] of [[1, 'left'], [4, 'middle'], [2, 'right'], [0, 'none']] as const) {
      send.mockClear()
      await new Promise(resolve => setTimeout(resolve, 20))
      fireEvent.pointerMove(surface, { clientX: 20, clientY: 30, buttons })
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: 'move', button: expected, clicks: 0 }))
    }
  })

  it('throttles moves, skips input without a measurable frame, and handles a missing pointer capture API', () => {
    const { send, surface, image } = mountScreencast(true)
    fireEvent.pointerMove(surface, { clientX: 20, clientY: 30 })
    fireEvent.pointerMove(surface, { clientX: 21, clientY: 31 })
    expect(send).toHaveBeenCalledTimes(1)
    send.mockClear()
    fireEvent.pointerDown(surface, { clientX: 20, clientY: 30 })
    expect(send).toHaveBeenCalledTimes(1)
    image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) })
    send.mockClear()
    fireEvent.pointerDown(surface, { clientX: 20, clientY: 30 })
    fireEvent.wheel(surface, { deltaY: 3 })
    expect(send).not.toHaveBeenCalled()
  })

  it('does nothing for pointer input when there is no frame yet', () => {
    const send = vi.fn()
    const view = render(<ScreencastSurface screen={undefined} label="x" controlling send={send} blocked={vi.fn()} />)
    fireEvent.pointerDown(view.getByRole('application'), { clientX: 1, clientY: 1 })
    fireEvent.wheel(view.getByRole('application'), { deltaY: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('sends wheel, keys with their text, Enter as a carriage return, and pasted text', () => {
    const { send, surface } = mountScreencast(true)
    fireEvent.wheel(surface, { clientX: 260, clientY: 145, deltaX: 1, deltaY: 40, ctrlKey: true })
    expect(send).toHaveBeenLastCalledWith({ type: 'wheel', x: 500, y: 250, deltaX: 1, deltaY: 40, modifiers: 2 })
    fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' })
    expect(send).toHaveBeenLastCalledWith({ type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 0, text: 'a' })
    fireEvent.keyDown(surface, { key: 'Enter', code: 'Enter' })
    expect(send).toHaveBeenLastCalledWith({ type: 'key', action: 'down', key: 'Enter', code: 'Enter', modifiers: 0, text: '\r' })
    fireEvent.keyDown(surface, { key: 'c', code: 'KeyC', ctrlKey: true })
    expect(send).toHaveBeenLastCalledWith({ type: 'key', action: 'down', key: 'c', code: 'KeyC', modifiers: 2 })
    fireEvent.keyUp(surface, { key: 'ArrowLeft', code: 'ArrowLeft' })
    expect(send).toHaveBeenLastCalledWith({ type: 'key', action: 'up', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 0 })
    fireEvent.paste(surface, { clipboardData: { getData: () => 'pasted' } })
    expect(send).toHaveBeenLastCalledWith({ type: 'text', text: 'pasted' })
    send.mockClear()
    fireEvent.paste(surface, { clipboardData: { getData: () => '' } })
    expect(send).not.toHaveBeenCalled()
    expect(fireEvent.contextMenu(surface)).toBe(false)
  })
})

function pipeOf(): VncPipe {
  return { onBytes: () => () => {}, send: () => {} }
}

describe('VncSurface', () => {
  const viewerOf = (): VncViewer & { disconnect: Mock<() => void> } => ({ viewOnly: true, disconnect: vi.fn<() => void>() })

  it('starts a viewer over the pipe, follows control, and disconnects on unmount', async () => {
    const viewer = viewerOf()
    const create = vi.fn(() => Promise.resolve(viewer))
    const pipe = pipeOf()
    const view = render(<VncSurface pipe={pipe} label="Desktop" controlling={false} createViewer={create} onFailed={vi.fn()} />)
    await vi.waitFor(() => { expect(create).toHaveBeenCalledOnce() })
    expect(view.getByRole('application').getAttribute('aria-label')).toBe('Desktop')
    await act(async () => { await Promise.resolve() })
    expect(viewer.viewOnly).toBe(true)
    view.rerender(<VncSurface pipe={pipe} label="Desktop" controlling createViewer={create} onFailed={vi.fn()} />)
    expect(viewer.viewOnly).toBe(false)
    expect(create).toHaveBeenCalledOnce()
    view.unmount()
    expect(viewer.disconnect).toHaveBeenCalledOnce()
  })

  it('starts the viewer in the current control state', async () => {
    const viewer = viewerOf()
    render(<VncSurface pipe={pipeOf()} label="D" controlling createViewer={() => Promise.resolve(viewer)} onFailed={vi.fn()} />)
    await vi.waitFor(() => { expect(viewer.viewOnly).toBe(false) })
  })

  it('disconnects a viewer that started after the surface left, and reports a viewer that cannot start', async () => {
    const late = Promise.withResolvers<VncViewer>()
    const viewer = viewerOf()
    const view = render(<VncSurface pipe={pipeOf()} label="D" controlling={false} createViewer={() => late.promise} onFailed={vi.fn()} />)
    view.unmount()
    late.resolve(viewer)
    await vi.waitFor(() => { expect(viewer.disconnect).toHaveBeenCalledOnce() })
    const onFailed = vi.fn()
    render(<VncSurface pipe={pipeOf()} label="D" controlling={false} createViewer={() => Promise.reject(new Error('no noVNC'))} onFailed={onFailed} />)
    await vi.waitFor(() => { expect(onFailed).toHaveBeenCalledOnce() })
    const quiet = Promise.withResolvers<VncViewer>()
    const stale = render(<VncSurface pipe={pipeOf()} label="D" controlling={false} createViewer={() => quiet.promise} onFailed={onFailed} />)
    stale.unmount()
    quiet.reject(new Error('late'))
    await act(async () => { await Promise.resolve() })
    expect(onFailed).toHaveBeenCalledOnce()
  })

  it('loads noVNC lazily as a scaled, view-only viewer', async () => {
    const target = document.createElement('div')
    const channel = new (await import('../src/client/vnc-channel.ts')).PipeChannel(pipeOf())
    const viewer = await loadNoVnc(target, channel, vi.fn(), vi.fn())
    expect(rfb.instances[0]).toMatchObject({ target, channel, viewOnly: true, scaleViewport: true, focusOnClick: true })
    expect(viewer.viewOnly).toBe(true)
  })
})
