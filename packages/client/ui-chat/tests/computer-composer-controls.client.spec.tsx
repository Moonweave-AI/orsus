// @vitest-environment jsdom
/** Tests for CU-16 composer screen controls, takeover bar, unverified-input stop notice, and DK-5 native browser/computer tool groups. */

import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import {
  makeTranslate, SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages,
} from '@moonweaveai/orsus-client-test-runtime'
import { apply as applyConversation, inject as injectConversation } from '@moonweaveai/orsus-client-ui-conversation/client'
import { apply as applyChat, inject as injectChat, type ChatNode } from '../src/client/index.ts'
import { CHAT_SETTINGS_NAMESPACE, type ChatSettings } from '../src/chat-settings.ts'
import { en as chatEn, zh as chatZh } from '../src/client/locale.ts'
import { processActivity } from '../src/client/conversation-nodes/process-activity.ts'
import { processTitle } from '../src/client/chat/step-process.ts'
import {
  CHAT_SCREEN_OPEN_EVENT, COMPUTER_TAKEOVER_HAND_BACK_EVENT, COMPUTER_TAKEOVER_STAY_PAUSED_EVENT,
  deriveTakeoverState, deriveUnverifiedStopNotice,
} from '../src/client/chat/computer-control-state.ts'
import { ScreenComposerAction } from '../src/client/chat/ScreenComposerAction.tsx'
import { TakeoverComposerBar } from '../src/client/chat/TakeoverComposerBar.tsx'
import { UnverifiedInputStopNotice } from '../src/client/chat/UnverifiedInputStopNotice.tsx'

usePinnedBrowserLanguages('en-US')

const tEn = makeTranslate(chatEn, commonEn)
const tZh = makeTranslate(chatZh, commonZh)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function toolCallNode(name: string, callId: string): ChatNode {
  return {
    kind: 'tool-call',
    anchorSeq: 1 as never,
    location: { kind: 'step', turn: {} as never, step: 1 },
    data: {
      root: {
        kind: 'tool-result',
        seq: 1,
        time: 1_000,
        callId,
        name,
        args: PartialArguments.EMPTY,
        call: { name, argsRaw: '{}' },
        callTime: 900,
        content: [],
        isError: false,
        subCalls: [],
      },
    },
  } as never
}

describe('DK-5 native browser and computer process-group summaries', () => {
  it('collapses browser and computer tool runs into readable EN and ZH step summaries while keeping web tools separate', () => {
    const browserSummary = processActivity([
      toolCallNode('browser_navigate', 'b1'),
      toolCallNode('browser_click', 'b2'),
      toolCallNode('mcp__playwright__browser_type', 'b3'),
    ])
    expect(browserSummary.counts).toEqual([{ kind: 'browser', count: 3 }])
    expect(processTitle(browserSummary, tEn)).toBe('Used the browser · 3 steps')
    expect(processTitle(browserSummary, tZh)).toBe('使用了浏览器 · 3 步')

    const singleBrowser = processActivity([toolCallNode('browser_snapshot', 'b0')])
    expect(processTitle(singleBrowser, tEn)).toBe('Used the browser · 1 step')
    expect(processTitle(singleBrowser, tZh)).toBe('使用了浏览器 · 1 步')

    const computerSummary = processActivity([
      toolCallNode('cua', 'c1'),
      toolCallNode('computer_click', 'c2'),
    ])
    expect(computerSummary.counts).toEqual([{ kind: 'computer', count: 2 }])
    expect(processTitle(computerSummary, tEn)).toBe('Used this computer · 2 steps')
    expect(processTitle(computerSummary, tZh)).toBe('使用了这台电脑 · 2 步')

    const webSummary = processActivity([
      toolCallNode('web_search', 'w1'),
      toolCallNode('web_fetch', 'w2'),
    ])
    expect(webSummary.counts.map(entry => entry.kind)).toEqual(['webSearch', 'webFetch'])
  })
})

describe('CU-16 pure computer-control event derivation', () => {
  it('derives active takeover on phase active/started and clears on returned or screen/closed', () => {
    const active = deriveTakeoverState([
      {
        type: 'computer/takeover',
        seq: 5,
        time: 1_000,
        data: { phase: 'active', takeoverId: 'tk-1', target: 'host', reason: 'signin', startedAt: 1_000 },
      },
    ])
    expect(active).toEqual({
      takeoverId: 'tk-1',
      target: 'host',
      reason: 'signin',
      startedAt: 1_000,
      pinned: false,
    })

    const returned = deriveTakeoverState([
      { type: 'computer/takeover', seq: 5, time: 1_000, data: { phase: 'started', takeoverId: 'tk-1', target: 'host', reason: 'manual' } },
      { type: 'computer/takeover', seq: 6, time: 2_000, data: { phase: 'returned', takeoverId: 'tk-1', target: 'host', reason: 'manual' } },
    ])
    expect(returned).toBeNull()

    const closed = deriveTakeoverState([
      { type: 'computer/takeover', seq: 5, time: 1_000, data: { phase: 'active', takeoverId: 'tk-2', target: 'host', reason: 'mouse' } },
      { type: 'screen/closed', seq: 7, time: 3_000, data: { screenSessionId: 'scr-1', outcome: 'stopped' } },
    ])
    expect(closed).toBeNull()
  })

  it('derives unverified-input stop notices for secure fields, drifted targets, elevation blocks, and clears on new turn', () => {
    const secure = deriveUnverifiedStopNotice([
      {
        type: 'tool/result',
        seq: 10,
        time: 5_000,
        data: { callId: 'c1', isError: true, error: { code: 'SECURE_FIELD_REFUSED', message: 'Password field focused' } },
      },
    ])
    expect(secure?.reason).toBe('secureField')
    expect(secure?.detail).toBe('Password field focused')

    const drifted = deriveUnverifiedStopNotice([
      {
        type: 'tool/result',
        seq: 11,
        time: 5_100,
        data: { callId: 'c2', isError: true, error: { code: 'TARGET_DRIFTED', message: 'Button moved 120px' } },
      },
    ])
    expect(drifted?.reason).toBe('targetDrifted')

    const elevation = deriveUnverifiedStopNotice([
      {
        type: 'screen/closed',
        seq: 12,
        time: 5_200,
        data: {
          screenSessionId: 'scr-2',
          outcome: 'stopped',
          stopReason: 'elevation_blocked',
          unverifiedInputNotice: 'macOS admin authorization dialog blocked input',
        },
      },
    ])
    expect(elevation?.reason).toBe('elevationBlocked')
    expect(elevation?.detail).toBe('macOS admin authorization dialog blocked input')

    const cleared = deriveUnverifiedStopNotice([
      {
        type: 'screen/closed',
        seq: 12,
        time: 5_200,
        data: { screenSessionId: 'scr-2', outcome: 'stopped', unverifiedInputNotice: 'Input could not be verified' },
      },
      { type: 'turn/start', seq: 13, time: 6_000, data: {} },
    ])
    expect(cleared).toBeNull()
  })
})

describe('CU-16 composer components & slot wiring', () => {
  it('renders ScreenComposerAction only when desktop-capable and toggles active indicator', () => {
    const openScreen = vi.fn()
    const unavailable = render(
      <ScreenComposerAction
        {...({
          openScreen,
          useScreenComposer: (sel: (v: { available: boolean; active: boolean }) => unknown) => sel({ available: false, active: false }),
          t: tEn,
        } as ComponentProps<typeof ScreenComposerAction>)}
      />,
    )
    expect(unavailable.container.querySelector('[data-composer-screen-action]')).toBeNull()
    cleanup()

    const available = render(
      <ScreenComposerAction
        {...({
          openScreen,
          useScreenComposer: (sel: (v: { available: boolean; active: boolean }) => unknown) => sel({ available: true, active: false }),
          t: tEn,
        } as ComponentProps<typeof ScreenComposerAction>)}
      />,
    )
    const btn = available.container.querySelector('[data-composer-screen-action]')!
    expect(btn.textContent).toContain('Do it on my screen')
    fireEvent.click(btn)
    expect(openScreen).toHaveBeenCalledTimes(1)
    cleanup()

    const activeZh = render(
      <ScreenComposerAction
        {...({
          openScreen,
          useScreenComposer: (sel: (v: { available: boolean; active: boolean }) => unknown) => sel({ available: true, active: true }),
          t: tZh,
        } as ComponentProps<typeof ScreenComposerAction>)}
      />,
    )
    expect(activeZh.container.querySelector('[data-composer-screen-action]')?.textContent).toContain('正在使用你的屏幕')
    expect(activeZh.container.querySelector('[data-screen-active-dot="true"]')).not.toBeNull()
  })

  it('renders TakeoverComposerBar with Hand back and Stay paused controls in EN and ZH', () => {
    const handBack = vi.fn()
    const setStayPaused = vi.fn()

    const view = render(
      <TakeoverComposerBar
        {...({
          handBack,
          setStayPaused,
          useTakeover: (sel: (v: unknown) => unknown) => sel({
            takeoverId: 'tk-1',
            target: 'host',
            reason: 'signin',
            startedAt: 1_000,
            pinned: false,
          }),
          t: tEn,
        } as ComponentProps<typeof TakeoverComposerBar>)}
      />,
    )

    expect(view.container.textContent).toContain("You're in control")
    fireEvent.click(view.container.querySelector('[data-takeover-stay-paused]')!)
    expect(setStayPaused).toHaveBeenCalledWith(true)
    fireEvent.click(view.container.querySelector('[data-takeover-hand-back]')!)
    expect(handBack).toHaveBeenCalledTimes(1)
    cleanup()

    const zhView = render(
      <TakeoverComposerBar
        {...({
          handBack,
          setStayPaused,
          useTakeover: (sel: (v: unknown) => unknown) => sel({
            takeoverId: 'tk-1',
            target: 'host',
            reason: 'manual',
            startedAt: 1_000,
            pinned: true,
          }),
          t: tZh,
        } as ComponentProps<typeof TakeoverComposerBar>)}
      />,
    )
    expect(zhView.container.textContent).toContain('由你操作')
    expect(zhView.container.querySelector('[data-takeover-stay-paused]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('renders UnverifiedInputStopNotice with Take over, Retry, and Dismiss actions', () => {
    const takeOver = vi.fn()
    const retry = vi.fn()
    const dismiss = vi.fn()

    const view = render(
      <UnverifiedInputStopNotice
        {...({
          takeOver,
          retry,
          dismiss,
          useUnverifiedNotice: (sel: (v: unknown) => unknown) => sel({
            id: 'n-1',
            reason: 'secureField',
            detail: 'Keychain password field active',
            time: 5_000,
          }),
          t: tEn,
        } as ComponentProps<typeof UnverifiedInputStopNotice>)}
      />,
    )

    expect(view.container.querySelector('[data-unverified-stop-notice="secureField"]')).not.toBeNull()
    expect(view.container.textContent).toContain('Stopped at a secure input field')
    expect(view.container.querySelector('[data-unverified-detail]')?.textContent).toBe('Keychain password field active')

    fireEvent.click(view.container.querySelector('[data-unverified-take-over]')!)
    expect(takeOver).toHaveBeenCalledTimes(1)
    fireEvent.click(view.container.querySelector('[data-unverified-retry]')!)
    expect(retry).toHaveBeenCalledTimes(1)
    fireEvent.click(view.container.querySelector('[data-unverified-dismiss]')!)
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('wires composer screen button, takeover bar, and unverified stop notice through applyChat slots', async () => {
    const SID = 'sess-cu16' as SessionId
    const open = vi.fn()
    const handBack = vi.fn()
    const setStayPaused = vi.fn()
    const pauseForTakeover = vi.fn()
    const activeStore = createSnapshotStore(false)

    const runtime = await SlotTestRuntime.create()
    const chatSettings = stubConfigForm<ChatSettings>()
    runtime.ctx.provide('configForms', {
      developerTools: { enabled: createSnapshotStore(true) },
      get: (namespace: string) => namespace === CHAT_SETTINGS_NAMESPACE ? chatSettings.scope : stubConfigForm().scope,
    } as never)
    runtime.ctx.provide('layout', { openRightbar: vi.fn(), closeRightbar: vi.fn() } as never)
    runtime.ctx.provide('sidebarRight', { openResource: vi.fn(), openTab: vi.fn() } as never)
    runtime.ctx.provide('uiWorkspace', { openWorkspace: vi.fn(), openSession: vi.fn() } as never)
    runtime.ctx.provide('screenSessionEntry' as never, {
      available: true,
      active: activeStore,
      open,
      handBack,
      setStayPaused,
      pauseForTakeover,
    } as never)
    runtime.remote.provideNamespaces({
      session: { openWorkspacePath: vi.fn(async () => ({ ok: true, value: { opened: true } })) },
    })

    const locale = new LocaleRuntime(runtime.ctx)
    locale.register('common', { zh: commonZh, en: commonEn })
    locale.setLocale('en')
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    await runtime.sessions.add({
      id: SID,
      summary: { title: 'CU16', displayTitle: 'CU16', cwd: '/proj' },
      events: [
        {
          type: 'event',
          event: {
            type: 'computer/takeover',
            seq: 1,
            time: 1_000,
            data: { phase: 'active', takeoverId: 'tk-live', target: 'host', reason: 'manual', startedAt: 1_000 },
          },
        } as never,
        {
          type: 'event',
          event: {
            type: 'tool/result',
            seq: 2,
            time: 2_000,
            data: { callId: 'c-drift', isError: true, error: { code: 'TARGET_DRIFTED', message: 'Element shifted' } },
          },
        } as never,
      ],
    })
    await runtime.sessions.retainFor(runtime.ctx, SID, { source: 'mainView' }).ready
    const ResizeObserverStub = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
    Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
    await runtime.root.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'conversation.approval.detail': { kind: 'single', scope: 'session' },
      'settings.general.item': { kind: 'list', scope: 'root' },
    }, ({ renderSlot }: { renderSlot: (slot: 'main', owner: object, opts: { entryKey: string }) => unknown }) => (
      <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
    ))

    await runtime.mount({ inject: [...injectConversation], apply: applyConversation })
    await runtime.mount({ inject: [...injectChat], apply: applyChat })

    const openEvents: unknown[] = []
    const handBackEvents: unknown[] = []
    const pauseEvents: unknown[] = []
    const onOpen = (e: Event) => { openEvents.push((e as CustomEvent).detail) }
    const onHandBack = (e: Event) => { handBackEvents.push((e as CustomEvent).detail) }
    const onPause = (e: Event) => { pauseEvents.push((e as CustomEvent).detail) }
    window.addEventListener(CHAT_SCREEN_OPEN_EVENT, onOpen)
    window.addEventListener(COMPUTER_TAKEOVER_HAND_BACK_EVENT, onHandBack)
    window.addEventListener(COMPUTER_TAKEOVER_STAY_PAUSED_EVENT, onPause)

    try {
      const view = runtime.renderRoot()
      const screenBtn = view.container.querySelector('[data-composer-screen-action]')!
      expect(screenBtn.textContent).toContain('Do it on my screen')
      fireEvent.click(screenBtn)
      expect(open).toHaveBeenCalledWith({ source: 'composer', sessionId: SID })
      expect(openEvents).toEqual([{ source: 'composer', sessionId: SID }])

      expect(view.container.querySelector('[data-computer-takeover-bar]')).not.toBeNull()
      expect(view.container.querySelector('[data-unverified-stop-notice="targetDrifted"]')).not.toBeNull()

      fireEvent.click(view.container.querySelector('[data-takeover-stay-paused]')!)
      expect(setStayPaused).toHaveBeenCalledWith({ sessionId: SID, takeoverId: 'tk-live', pinned: true })
      expect(pauseEvents).toEqual([{ sessionId: SID, takeoverId: 'tk-live', pinned: true }])

      fireEvent.click(view.container.querySelector('[data-takeover-hand-back]')!)
      expect(handBack).toHaveBeenCalledWith({ sessionId: SID, takeoverId: 'tk-live' })
      expect(handBackEvents).toEqual([{ sessionId: SID, takeoverId: 'tk-live' }])
      await waitFor(() => {
        expect(view.container.querySelector('[data-computer-takeover-bar]')).toBeNull()
      })

      fireEvent.click(view.container.querySelector('[data-unverified-take-over]')!)
      expect(pauseForTakeover).toHaveBeenCalledWith({ source: 'notice', sessionId: SID })
      await waitFor(() => {
        expect(view.container.querySelector('[data-unverified-stop-notice]')).toBeNull()
      })

      act(() => { activeStore.set(true) })
      await waitFor(() => {
        expect(view.container.querySelector('[data-composer-screen-action] [data-screen-active-dot="true"]')).not.toBeNull()
      })
    } finally {
      window.removeEventListener(CHAT_SCREEN_OPEN_EVENT, onOpen)
      window.removeEventListener(COMPUTER_TAKEOVER_HAND_BACK_EVENT, onHandBack)
      window.removeEventListener(COMPUTER_TAKEOVER_STAY_PAUSED_EVENT, onPause)
      if (originalFonts === undefined) Reflect.deleteProperty(document, 'fonts')
      else Object.defineProperty(document, 'fonts', originalFonts)
      await runtime.dispose()
    }
  })
})
