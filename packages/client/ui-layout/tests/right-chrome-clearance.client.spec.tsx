// @vitest-environment jsdom
/** Regression tests for dynamic top-right chrome clearance and SidePeek overlap prevention in AppFrame. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { AppFrame, type AppFrameProps } from '../src/client/AppFrame.tsx'
import { BreadcrumbRegistry, type Crumb } from '../src/client/breadcrumbs.ts'
import { NavigationTrail } from '../src/client/navigation-trail.ts'
import { RightPanelCoordinator } from '../src/client/right-panel.ts'
import { SidePeekController, type PeekId, type PeekKind } from '../src/client/side-peek.ts'
import { createLayoutStore } from '../src/client/stores.ts'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
const frameCss = readFileSync(resolve(process.cwd(), 'packages/client/ui-layout/src/client/AppFrame.module.css'), 'utf8')

let resizeCallbacks: Array<() => void> = []

class StubResizeObserver {
  private readonly cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
    resizeCallbacks.push(() => { this.cb([], this) })
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  resizeCallbacks = []
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AppFrame top-right chrome clearance and SidePeek non-overlap', () => {
  it('measures [data-sidebar-right-chrome] dynamically and publishes data-side-peek-open', () => {
    const instance = createLayoutStore().create()
    const trail = new NavigationTrail()
    const panelInfoSource = {
      getSnapshot: () => instance.getSnapshot().panelInfo,
      subscribe: (listener: () => void) => instance.subscribe(listener),
    }
    const breadcrumbs = new BreadcrumbRegistry(panelInfoSource)
    const rightPanel = new RightPanelCoordinator()
    const sidePeek = new SidePeekController(rightPanel, () => true)
    const docKind = 'doc' as PeekKind
    sidePeek.register(docKind, {
      crumbs: () => createSnapshotStore<readonly Crumb[]>([{ id: 'doc:1', label: 'Architecture' }]),
      expand: () => {},
    })
    const localeStore = createSnapshotStore<{ active: 'en' | 'zh' }>({ active: 'zh' })

    let measuredChromeWidth = 162
    const renderSlot: AppFrameProps['renderSlot'] = (key) => {
      if (key === 'shell.overlay') {
        return (
          <div
            data-sidebar-right-chrome=""
            ref={(node) => {
              if (node !== null) {
                Object.defineProperty(node, 'getBoundingClientRect', {
                  configurable: true,
                  value: () => ({
                    width: measuredChromeWidth,
                    height: 30,
                    top: 15,
                    left: 1200 - 16 - measuredChromeWidth,
                    right: 1200 - 16,
                    bottom: 45,
                    x: 1200 - 16 - measuredChromeWidth,
                    y: 15,
                    toJSON: () => ({}),
                  }),
                })
              }
            }}
          >
            <div data-sidebar-right-chrome-leading="">
              <button type="button">Activity</button>
              <button type="button">Presence</button>
            </div>
            <button type="button" data-sidebar-right-toggle="">Toggle</button>
          </div>
        )
      }
      if (key === 'shell.topbar') {
        return <button type="button">✨ 助手 ⌘J</button>
      }
      if (key === 'shell.peek') {
        return <div data-testid="peek-body">Preview</div>
      }
      return null
    }

    const { container } = render(
      <AppFrame
        useStore={bindSnapshotSelector(instance)}
        useConnectionState={sel => sel('connected')}
        reconnectHost={vi.fn()}
        actions={instance.actions}
        renderSlot={renderSlot}
        useSessions={sel => sel({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })}
        usePanelInfo={bindSnapshotSelector(panelInfoSource)}
        useSessionStatus={sel => sel(new Map())}
        useSessionRetainInfo={() => undefined}
        useResource={useResource}
        useWorkspaces={sel => sel({ items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null })}
        useTrail={bindSnapshotSelector(trail)}
        returnTo={id => trail.returnTo(id)}
        useDialogTrail={bindSnapshotSelector(trail.dialogTrail)}
        returnFromDialog={target => trail.returnFromDialog(target)}
        dialogCommands={{ register: trail.registerDialog.bind(trail), rename: trail.renameDialog.bind(trail) }}
        getPanelTrailLabel={() => undefined}
        useBreadcrumbs={bindSnapshotSelector(breadcrumbs.current)}
        useSidePeek={bindSnapshotSelector(sidePeek.view)}
        useLocale={bindSnapshotSelector(localeStore)}
        backPeek={() => sidePeek.back()}
        closePeek={() => sidePeek.close()}
        expandPeek={() => sidePeek.expand()}
        guardPeek={requestClose => sidePeek.guard(requestClose)}
        rightPanelHost={{
          occupied: () => rightPanel.holder() !== undefined,
          claim: requestClose => rightPanel.claim('sheet', requestClose),
        }}
        trailText={key => key}
        {...allowAllAccess}
        t={key => key}
      />,
    )

    const frame = container.firstElementChild as HTMLElement
    // Right chrome width measured immediately on layout mount -> 162px (+ 16px buffer = 178px clearance in CSS)
    expect(frame.style.getPropertyValue('--dsh-right-chrome-measured')).toBe('162px')
    expect(frame.dataset.rightbarCollapsed).toBe('true')
    expect(frame.dataset.sidePeekOpen).toBeUndefined()

    // Dynamic chrome growth (e.g. an extra leading badge) updates the measured CSS custom property
    measuredChromeWidth = 176
    act(() => { for (const fire of resizeCallbacks) fire() })
    expect(frame.style.getPropertyValue('--dsh-right-chrome-measured')).toBe('176px')

    // Opening SidePeek publishes data-side-peek-open so collapsed right chrome yields cleanly to SidePeek's header
    act(() => { sidePeek.open({ kind: docKind, id: 'd1' as PeekId }) })
    expect(frame.dataset.sidePeekOpen).toBe('true')

    act(() => { sidePeek.close() })
    expect(frame.dataset.sidePeekOpen).toBeUndefined()

    // Verify CSS rules guard pre-paint clearance (>= 164px) and suppress collapsed chrome while SidePeek is open
    expect(frameCss).toContain('max(44px, calc(var(--dsh-right-chrome-measured, 148px) + 16px))')
    expect(frameCss).toContain('.frame[data-side-peek-open][data-rightbar-collapsed]:not([data-rightbar-fullscreen]) :global([data-sidebar-right-chrome])')
  })
})
