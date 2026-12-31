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
const rfb = vi.hoisted(() => ({ instances: [] as RfbInstance[], wrapped: false }))
vi.mock('@novnc/novnc/lib/rfb.js', () => {
  class Viewer {
    viewOnly = false
    scaleViewport = false
    focusOnClick = false
    constructor(public target: HTMLElement, public channel: RfbChannel) { rfb.instances.push(this) }
    disconnect(): void {}
    addEventListener(): void {}
  }
  return { get default() { return rfb.wrapped ? { default: Viewer } : Viewer } }
})

afterEach(() => {
  rfb.instances.length = 0
  rfb.wrapped = false
  cleanup()
})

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

  it('ignores clicks outside the frame, releases captured drags at its edge and preserves native paste', () => {
    const { send, surface } = mountScreencast(true)
    fireEvent.pointerDown(surface, { clientX: 2, clientY: 2, button: 0 })
    fireEvent.wheel(surface, { clientX: 520, clientY: 80, deltaY: 5 })
    expect(fireEvent.keyDown(surface, { key: 'v', code: 'KeyV', metaKey: true })).toBe(true)
    expect(send).not.toHaveBeenCalled()
    surface.hasPointerCapture = () => true
    fireEvent.pointerCancel(surface, { clientX: 800, clientY: 80, button: 0 })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'pointer', action: 'up', x: 999, y: 120 }))
  })

  it('commits Chinese IME candidates once and accepts native paste in the focused viewport', () => {
    const { send, surface } = mountScreencast(true)
    fireEvent.pointerDown(surface, { clientX: 120, clientY: 90, button: 0 })
    const input = surface.querySelector('textarea')!
    expect(document.activeElement).toBe(input)
    send.mockClear()
    fireEvent.keyDown(input, { code: 'KeyN', key: 'Process', keyCode: 229 })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { code: 'KeyI', key: 'i', isComposing: true })
    fireEvent.input(input, { target: { value: 'ni' }, inputType: 'insertCompositionText', isComposing: true })
    fireEvent.compositionUpdate(input, { data: '你' })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input, { data: '你好' })
    fireEvent.input(input, { target: { value: '你好' }, inputType: 'insertFromComposition' })
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter' })
    expect(send.mock.calls).toEqual([[{ type: 'text', text: '你好' }]])
    expect(input.value).toBe('')
    fireEvent.compositionStart(input)
    fireEvent.compositionEnd(input, { data: '' })
    expect(send).toHaveBeenCalledOnce()
    expect(fireEvent.keyDown(input, { ctrlKey: true, code: 'KeyV', key: 'v' })).toBe(true)
    fireEvent.paste(input, { clipboardData: { getData: () => '粘贴内容' } })
    fireEvent.keyUp(input, { code: 'KeyV', key: 'v' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({ type: 'text', text: '粘贴内容' })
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

  it('places the agent cursor layer over the letterboxed remote canvas, not the whole surface', async () => {
    const viewer = viewerOf()
    const create: VncViewerFactory = (target) => {
      const canvas = document.createElement('canvas')
      canvas.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 20, width: 640, height: 400 })
      target.append(canvas)
      return Promise.resolve(viewer)
    }
    const cursor = { x: 640, y: 400, viewportWidth: 1280, viewportHeight: 800, status: 'clicking' as const, agentName: 'Orsus', at: 1 }
    const labels = { ariaLabel: 'Agent cursor', status: { thinking: 't', clicking: 'c', typing: 'ty', scrolling: 's', dragging: 'd', hovering: 'h', idle: 'i' } }
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,cGlj')
    const kept = vi.fn()
    const press = vi.fn()
    const view = render(<VncSurface pipe={pipeOf()} label="D" controlling={false} createViewer={create} onFailed={vi.fn()} onLastPicture={kept} onPress={press} cursor={cursor as never} cursorLabels={labels as never} />)
    const host = view.container.firstElementChild as HTMLElement
    host.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 840, height: 440 })
    await vi.waitFor(() => {
      const frame = view.container.querySelector<HTMLElement>('[data-cursor-frame]')
      expect(frame?.style.left).toBe('100px')
      expect(frame?.style.top).toBe('20px')
      expect(frame?.style.width).toBe('640px')
      expect(frame?.style.height).toBe('400px')
    })
    fireEvent.pointerDown(host)
    expect(press).toHaveBeenCalledOnce()
    view.unmount()
    expect(kept).toHaveBeenCalledWith({ data: 'cGlj', width: 300, height: 150 })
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

  it.each([false, true])('loads a scaled, view-only noVNC viewer with a wrapped export of %s', async (wrapped) => {
    rfb.wrapped = wrapped
    const target = document.createElement('div')
    const channel = new (await import('../src/client/vnc-channel.ts')).PipeChannel(pipeOf())
    const viewer = await loadNoVnc(target, channel, vi.fn(), vi.fn())
    expect(rfb.instances[0]).toMatchObject({ target, channel, viewOnly: true, scaleViewport: true, focusOnClick: true })
    expect(viewer.viewOnly).toBe(true)
  })
})
