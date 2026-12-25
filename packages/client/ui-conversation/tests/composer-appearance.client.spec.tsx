// @vitest-environment jsdom
/**
 * Focused regression tests for P1-30 (composer seat height tracking above approval + composer)
 * and P1-35 (live full-width and compact message display CSS rules in ConversationRoot).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { allowAllAccess, bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationContentProps } from '../src/client/contract/slots.ts'
import { ConversationContent } from '../src/client/skeleton/ConversationContent.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SID = 's-metrics' as SessionId

describe('P1-30 & P1-35: ConversationContent composer height and appearance CSS', () => {
  it('publishes --dsw-composer-height immediately on mount and updates on ResizeObserver resize', () => {
    let resizeCallback: (() => void) | undefined
    let seatHeight = 168
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { resizeCallback = cb }
      observe = observe
      disconnect = disconnect
    })

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-composer-seat') ? seatHeight : 0
      },
    })

    try {
      const sessionsStore = createSnapshotStore({ ids: [], byId: {}, phase: 'ready' as const, projectionsBySession: {} })
      const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map())
      const workspacesStore = createSnapshotStore({
        items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle' as const, phase: 'ready' as const, error: null,
      })
      const blockStore = createSnapshotStore(undefined)
      const localeStore = createSnapshotStore({ active: 'en' as const, requested: 'en' as const })

      const props: ConversationContentProps = {
        variant: 'main',
        sessionId: SID,
        phase: 'active',
        hero: false,
        SessionProvider: ({ children }) => children,
        useSession: () => undefined,
        useConversation: () => undefined,
        useSessions: bindSnapshotSelector(sessionsStore),
        usePanelInfo: selector => selector({ activePanelId: null }),
        useResource: () => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} }),
        useSessionStatus: bindSnapshotSelector(statusStore),
        useSessionRetainInfo: () => undefined,
        useWorkspaces: bindSnapshotSelector(workspacesStore),
        ...allowAllAccess,
        useProjection: () => undefined,
        useInput: () => undefined,
        inputActions: undefined,
        useComposerBlock: bindSnapshotSelector(blockStore),
        useUnfiledSession: selector => selector({}),
        useSessionUnavailable: selector => selector(false),
        useHeroLocale: bindSnapshotSelector(localeStore),
        renderSlot: () => null,
        renderSlotChain: (_name, _props, options) => options?.fallback ?? null,
        renderFactorySlot: () => null,
        selectWorkspace: async () => {},
        restoreSession: async () => {},
        openWorkspace: async () => {},
        openRecent: () => {},
        t: (key: string) => key,
        useFactorySlot: () => () => null,
      }

      const view = render(<ConversationContent {...props} />)
      const scroller = view.container.querySelector<HTMLElement>('[data-conversation-scroll]')!
      expect(scroller.style.getPropertyValue('--dsw-composer-height')).toBe('168px')
      expect(observe).toHaveBeenCalled()

      // Simulate ApprovalPanel opening above composer, doubling seat height.
      seatHeight = 342
      act(() => { resizeCallback?.() })
      expect(scroller.style.getPropertyValue('--dsw-composer-height')).toBe('342px')

      view.unmount()
      expect(disconnect).toHaveBeenCalled()
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
    }
  })

  it('wires full-width and compact message display rules in ConversationRoot.module.css', () => {
    const css = readFileSync(
      join(import.meta.dirname, '../src/client/skeleton/ConversationRoot.module.css'),
      'utf8',
    )
    expect(css).toContain(":global(body[data-layout-full-width='true']) .body")
    expect(css).toContain('--dsw-chat-default-width: 100%;')
    expect(css).toContain(":global(body[data-message-display='compact']) .composerStack")
  })

  it('keeps the Session header on one row at every width and pads its start by the frame clearance', () => {
    const css = readFileSync(
      join(import.meta.dirname, '../src/client/skeleton/ConversationRoot.module.css'),
      'utf8',
    )
    expect(css).toMatch(/\.titleRow\s*\{[^}]*flex-wrap:\s*nowrap;/s)
    expect(css).not.toMatch(/\.titleRow\s*\{[^}]*flex-wrap:\s*wrap;/s)
    expect(css).not.toContain('@container (width < 860px)')
    expect(css).toMatch(/\.header\s*\{[^}]*padding:[^;}]*max\(20px, var\(--dsw-frame-leading-clearance, 0px\)\)/s)
    expect(css).toMatch(/\.headerLeading:has\(button, a\)\s*\{[^}]*padding-inline-end:\s*4px;/s)
    expect(css).not.toMatch(/\.titleDeck\s*\{[^}]*overflow:\s*hidden;/s)
    expect(css).not.toMatch(/\.deckTop\s*\{[^}]*overflow:\s*hidden;/s)
    expect(css).toMatch(/\.crumbs\s*\{[^}]*min-width:\s*48px;[^}]*overflow:\s*hidden;/s)
    expect(css).toMatch(/\.deckMeta\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow:\s*hidden;/s)
  })
})
