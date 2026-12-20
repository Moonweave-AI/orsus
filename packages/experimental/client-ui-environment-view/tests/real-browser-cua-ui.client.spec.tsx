// @vitest-environment jsdom
/**
 * Client-face rendering verification for live browser CUA screencast frames, omnibox metadata,
 * `trycua/cua` trajectory & corner-bracket target pill, Antigravity Control Glow, and OpenAI Operator Step-In banner.
 */

import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EnvironmentTab } from '../src/client/EnvironmentTab.tsx'
import { en } from '../src/client/locales.ts'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { FakeRemote, SESSION, VIEW } from './support/client-fakes.client.ts'

afterEach(() => { cleanup() })

describe('In-browser CUA live viewport rendering (Control Glow + Trajectory + Step-In)', () => {
  it('renders live JPEG frames, omnibox URL, trajectory overlay, Control Glow, and Step-In handover cycle', async () => {
    const remote = new FakeRemote()
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const view = render(createElement(EnvironmentTab, {
      model,
      useView: bindSnapshotSelector(model.state),
      t: makeTranslate(en),
      sessionId: SESSION,
      createViewer: () => Promise.resolve({ viewOnly: true, disconnect: vi.fn() }),
    } as Parameters<typeof EnvironmentTab>[0]))
    await view.findByRole('button', { name: en['header.moreActions'] })
    const sampleJpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({ type: 'frame', data: sampleJpeg, width: 1280, height: 800 })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'http://127.0.0.1:4321/page2',
        title: 'Orsus CUA Page 2',
        canGoBack: true,
        canGoForward: false,
        tabs: [{ targetId: 't-1', title: 'Orsus CUA Page 2', url: 'http://127.0.0.1:4321/page2', active: true }],
      })
      remote.handle.emit({
        type: 'cursor',
        cursor: {
          agentName: 'Navigator',
          status: 'clicking',
          x: 140,
          y: 70,
          prevX: 600,
          prevY: 420,
          viewportWidth: 1280,
          viewportHeight: 800,
          targetBounds: { x: 40, y: 40, width: 240, height: 64 },
          targetLabel: 'Click Me',
          targetRole: 'button',
          clickSeq: 1,
          tier: 'L0',
          updatedAt: Date.now(),
        },
      })
    })
    await view.findByRole('button', { name: en['action.takeover'] })

    await waitFor(() => {
      const img = view.container.querySelector('img')
      expect(img?.getAttribute('src')).toBe(`data:image/jpeg;base64,${sampleJpeg}`)
    })
    expect((view.getByLabelText(en['omnibox.urlLabel']) as HTMLInputElement).value).toBe('http://127.0.0.1:4321/page2')
    expect(view.container.querySelector('[data-control-glow]')?.getAttribute('data-control-glow')).toBe('agent')
    expect(view.container.querySelector('[data-cursor-trajectory]')).not.toBeNull()
    expect(view.container.querySelector('[data-cursor-highlight]')).not.toBeNull()
    expect(view.container.querySelector('[data-cursor-target-pill]')?.textContent).toBe('Click Me · button')

    act(() => {
      remote.handle.emit({ type: 'step-in', active: true, reason: 'Approve SSO sign-in on Page 2' })
    })
    await view.findByText('Approve SSO sign-in on Page 2')
    expect(view.container.querySelector('[data-control-glow]')?.getAttribute('data-control-glow')).toBe('step-in')

    fireEvent.click(view.getByRole('button', { name: en['stepIn.takeOver'] }))
    await view.findByRole('button', { name: en['stepIn.complete'] })
    fireEvent.click(view.getByRole('button', { name: en['stepIn.complete'] }))
    await waitFor(() => { expect(view.container.querySelector('[data-step-in-banner]')).toBeNull() })
    expect(view.container.querySelector('[data-control-glow]')?.getAttribute('data-control-glow')).toBe('agent')
  })

  it('auto-steps in on direct omnibox search submission and survives close/reopen lifecycle cleanly', async () => {
    const remote = new FakeRemote()
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const onClose = vi.fn()
    const view = render(createElement(EnvironmentTab, {
      model,
      useView: bindSnapshotSelector(model.state),
      t: makeTranslate(en),
      sessionId: SESSION,
      onClose,
      createViewer: () => Promise.resolve({ viewOnly: true, disconnect: vi.fn() }),
    } as Parameters<typeof EnvironmentTab>[0]))
    await view.findByRole('button', { name: en['header.moreActions'] })
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'http://127.0.0.1:8080/',
        title: 'SearXNG',
        canGoBack: false,
        canGoForward: false,
        tabs: [{ targetId: 't-1', title: 'SearXNG', url: 'http://127.0.0.1:8080/', active: true }],
      })
    })
    await view.findByRole('button', { name: en['action.takeover'] })

    // Wait for async ready + browser-meta frames to attach viewId before interacting.
    await waitFor(() => {
      expect((view.getByLabelText(en['omnibox.urlLabel']) as HTMLInputElement).value).toBe('http://127.0.0.1:8080/')
    })

    // Type natural search query directly while agent is controlling -> Auto-Step-In acquires control and sends navigate.
    const urlInput = view.getByLabelText(en['omnibox.urlLabel']) as HTMLInputElement
    fireEvent.focus(urlInput)
    fireEvent.change(urlInput, { target: { value: 'weather tokyo' } })
    fireEvent.submit(urlInput.closest('form')!)

    await waitFor(() => {
      expect(remote.startTakeover).toHaveBeenCalledOnce()
      expect(remote.handle.sent).toContainEqual({ type: 'navigate', url: 'weather tokyo' })
    })

    // The surrounding tab strip owns closing the view.
    expect(view.queryByRole('button', { name: en['header.close'] })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // Even if unmounted (disposing the view), reopening via selectOnOpen wakes the model back up.
    view.unmount()
    model.selectOnOpen('browser')
    await waitFor(() => { expect(model.state.getSnapshot().phase).toBe('ready') })
    model.dispose()
  })
})
