// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IframeImpl } from '../src/client/browser/IframeImpl.ts'
import { IframePresentation } from '../src/client/view/IframePresentation.ts'

const frames: IframeImpl[] = []

afterEach(async () => {
  await Promise.all(frames.splice(0).map(frame => frame.dispose()))
})

describe('a browser tab that moves to another window', () => {
  it('loads the known address again instead of taking the reload for a navigation it cannot observe', () => {
    const viewport = document.body.appendChild(document.createElement('div'))
    viewport.id = 'moving-viewport'
    const presentation: IframePresentation = new IframePresentation({
      loaded: (revision) => { frame.handleLoaded(revision) },
      failed: (revision) => { frame.handleLoadFailed(revision) },
      remounted: () => { frame.reload() },
    })
    const frame: IframeImpl = new IframeImpl({ initial: undefined, persist: vi.fn(), openRequested: vi.fn() }, presentation)
    frames.push(frame)
    presentation.mount('moving-viewport')
    frame.loadUrl({ kind: 'https', url: 'https://example.test/', title: 'example.test' })
    const first = viewport.querySelector('iframe')!
    first.dispatchEvent(new Event('load'))
    expect(frame.getSnapshot().address).toBe('requested')

    // The same element, adopted by the other window's document.
    const other = document.body.appendChild(document.createElement('iframe')).contentDocument!
    other.body.append(viewport)
    first.dispatchEvent(new Event('load'))
    const next = viewport.querySelector('iframe')!
    expect(next).not.toBe(first)
    next.dispatchEvent(new Event('load'))
    expect(frame.getSnapshot()).toMatchObject({ address: 'requested', loading: false })
    document.body.replaceChildren()
  })
})

describe('IframeImpl', () => {
  it('keeps magnification and revision-scoped load state', async () => {
    const persist = vi.fn()
    const presentation = new IframePresentation({ loaded: vi.fn(), failed: vi.fn(), remounted: vi.fn() })
    const frame = new IframeImpl({ initial: undefined, persist, openRequested: vi.fn() }, presentation)
    frames.push(frame)
    const listener = vi.fn()
    const unsubscribe = frame.subscribe(listener)
    try {
      frame.handleLoaded(0)
      expect(frame.getSnapshot().address).toBe('empty')
      frame.setZoom(2)
      expect(frame.getSnapshot().zoom).toBe(2)
      expect(frame.getSnapshot().target).toBeUndefined()

      const target = { kind: 'https' as const, url: 'https://example.test/', title: 'example.test' }
      frame.handleLoadFailed(1)
      expect(frame.getSnapshot().error).toBeUndefined()
      frame.loadUrl(target)
      frame.handleLoadFailed(0)
      expect(frame.getSnapshot().error).toBeUndefined()
      frame.handleLoadFailed(1)
      frame.handleLoadFailed(1)
      expect(frame.getSnapshot()).toMatchObject({ target, error: { code: undefined, description: undefined }, loading: false })
      frame.handleLoaded(1)
      expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ navigation: { status: 'known', revision: 1 } }))
      frame.reload()
      expect(frame.getSnapshot()).toMatchObject({ target, error: undefined, loading: true })
      frame.handleLoadFailed(1)
      expect(frame.getSnapshot().error).toBeUndefined()
      expect(listener).toHaveBeenCalled()

      await frame.dispose()
      const stopped = frame.getSnapshot()
      frame.handleLoadFailed(2)
      frame.handleLoaded(2)
      frame.reload()
      frame.loadUrl(target)
      frame.goBack()
      frame.goForward()
      frame.setZoom(1)
      frame.stop()
      expect(frame.getSnapshot()).toBe(stopped)
    } finally {
      unsubscribe()
    }
  })
})

it('never embeds an HTTP page in an HTTPS application, and keeps a page it could not check', async () => {
  const viewport = document.body.appendChild(document.createElement('div'))
  viewport.id = 'mixed-viewport'
  const presentation = new IframePresentation({ loaded: vi.fn(), failed: vi.fn(), remounted: vi.fn() })
  const unchecked = { reason: 'unchecked' as const, title: '', description: '', text: [] }
  const inspect = vi.fn(async () => unchecked)
  const frame = new IframeImpl({ initial: undefined, persist: vi.fn(), openRequested: vi.fn() }, presentation, inspect, true)
  frames.push(frame)
  presentation.mount('mixed-viewport')
  frame.loadUrl({ kind: 'http', url: 'http://old.example/', title: 'old.example' })
  expect(viewport.querySelector('iframe')).toBeNull()
  await vi.waitFor(() => { expect(inspect).toHaveBeenCalledWith('http://old.example/', true) })
  expect(frame.getSnapshot()).toMatchObject({ preview: { reason: 'insecure' }, loading: false })

  frame.loadUrl({ kind: 'https', url: 'https://intranet.example/', title: 'intranet.example' })
  await vi.waitFor(() => { expect(frame.getSnapshot().preview?.reason).toBe('unchecked') })
  expect(viewport.querySelector('iframe')?.src).toBe('https://intranet.example/')

  // Loopback HTTP is not mixed content.
  frame.loadUrl({ kind: 'http', url: 'http://localhost:3000/', title: 'localhost' })
  expect(viewport.querySelector('iframe')?.src).toBe('http://localhost:3000/')
  document.body.replaceChildren()
})
