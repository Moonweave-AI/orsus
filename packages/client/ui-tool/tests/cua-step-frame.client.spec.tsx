// @vitest-environment jsdom
/** Tests for DK-5 CUA step frame cards, pure CuaResultMeta derivation, and browser/computer tool-group summaries. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useDisclosure } from '@moonweaveai/orsus-client-ui-chat/src/client/chat/use-disclosure.ts'
import type { ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import type { AttachmentId, ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { en as conversationEn } from '@moonweaveai/orsus-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import { cuaToolEn, cuaToolZh } from '../src/client/locales.ts'
import {
  classifyComputerSurface, COMPUTER_DOCK_BACK_TO_LIVE_EVENT, COMPUTER_DOCK_FOCUS_FRAME_EVENT,
  cuaStepFrameModel, groupComputerToolSteps, type ComputerDockBackToLiveDetail,
  type ComputerDockFocusFrameDetail,
} from '../src/client/tool/models/cua-step-frame-model.ts'
import { CuaStepFrameCard } from '../src/client/tool/components/CuaStepFrameCard.tsx'
import { CuaToolGroupSummary, formatCuaGroupSummary } from '../src/client/tool/components/CuaToolGroupSummary.tsx'
import { CuaStepRow } from '../src/client/tool/toolviews/cua-row.tsx'
import { CUA_REFUSAL_CODES, cuaRefusalCode } from '../src/client/tool/models/cua-refusal.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(conversationEn, commonEn)
const tcEn = makeTranslate(cuaToolEn, commonEn)
const tcZh = makeTranslate(cuaToolZh, commonZh)

function makeCuaResult(
  name: string,
  args: object,
  options: {
    callId?: string
    meta?: object
    payload?: object
    imageRef?: ImageAttachmentRef
    isError?: boolean
    time?: number
  } = {},
): ToolResultNode {
  const argsRaw = JSON.stringify(args)
  const content: Array<ToolResultNode['content'][number]> = []
  if (options.payload !== undefined) {
    content.push({ type: 'text', text: JSON.stringify(options.payload) })
  }
  if (options.imageRef !== undefined) {
    content.push({ type: 'image', attachment: options.imageRef })
  }
  return {
    kind: 'tool-result',
    seq: 10,
    time: options.time ?? 1_730_000_000_000,
    callId: options.callId ?? `call-${name}`,
    name,
    args: PartialArguments.fromText(argsRaw),
    call: { name, argsRaw },
    callTime: (options.time ?? 1_730_000_000_000) - 400,
    content,
    isError: options.isError ?? false,
    ...(options.meta === undefined ? {} : { meta: options.meta }),
    subCalls: [],
  }
}

describe('classifyComputerSurface & cuaStepFrameModel', () => {
  it('classifies browser and computer tools while leaving web_search/web_fetch alone', () => {
    expect(classifyComputerSurface('browser_click')).toBe('browser')
    expect(classifyComputerSurface('mcp__playwright__browser_navigate')).toBe('browser')
    expect(classifyComputerSurface('cua')).toBe('computer')
    expect(classifyComputerSurface('computer_click')).toBe('computer')
    expect(classifyComputerSurface('web_search')).toBeNull()
    expect(classifyComputerSurface('web_fetch')).toBeNull()
    expect(classifyComputerSurface('bash')).toBeNull()
  })

  it('derives pure CuaStepFrameModel from persisted CuaResultMeta without side state', () => {
    const block = makeCuaResult(
      'cua',
      { method: 'click', appHandle: 'Mail', label: 'Send' },
      {
        callId: 'cua-1',
        meta: {
          method: 'click',
          marks: [{ kind: 'target', bounds: { x: 400, y: 120, w: 80, h: 32 }, label: 'Send button', n: 1 }],
          tier: 2,
          intent: 'send',
          frameAttachmentId: 'att-frame-1',
        },
        payload: { verified: false },
      },
    )
    const model = cuaStepFrameModel('cua', block)
    expect(model).not.toBeNull()
    expect(model?.surface).toBe('computer')
    expect(model?.method).toBe('click')
    expect(model?.targetApp).toBe('Mail')
    expect(model?.targetLabel).toBe('Send button')
    expect(model?.tier).toBe(2)
    expect(model?.intent).toBe('send')
    expect(model?.frameAttachmentId).toBe('att-frame-1')
    expect(model?.verified).toBe(false)
    expect(model?.marks).toHaveLength(1)
  })

  it('returns null for errored results and non-CUA calls without CuaResultMeta', () => {
    const errored = makeCuaResult('cua', { method: 'click' }, { isError: true })
    expect(cuaStepFrameModel('cua', errored)).toBeNull()

    const plainBash = makeCuaResult('bash', { command: 'ls' })
    expect(cuaStepFrameModel('bash', plainBash)).toBeNull()
  })

  it('ignores malformed marks defensively while keeping valid persisted metadata', () => {
    const block = makeCuaResult(
      'mcp__custom__action',
      { url: 'https://example.com' },
      {
        meta: {
          method: 'navigate',
          surface: 'browser',
          marks: [
            { kind: 'bad-kind', bounds: { x: 0, y: 0, w: 10, h: 10 }, label: 'skip' },
            { kind: 'annotate', bounds: { x: 10, y: 20, w: 30, h: 40 }, label: 'Search box', n: 2 },
          ],
          tier: 99,
          intent: 'unknown-intent',
        },
      },
    )
    const model = cuaStepFrameModel('mcp__custom__action', block)
    expect(model).not.toBeNull()
    expect(model?.surface).toBe('browser')
    expect(model?.tier).toBeUndefined()
    expect(model?.intent).toBeUndefined()
    expect(model?.marks).toEqual([
      { kind: 'annotate', bounds: { x: 10, y: 20, w: 30, h: 40 }, label: 'Search box', n: 2 },
    ])
  })
})

describe('CuaStepFrameCard', () => {
  it('renders action badge, target app/label, frame preview, marks, unverified cue, and dock controls', async () => {
    const imageRef: ImageAttachmentRef = {
      attachmentId: 'att-shot-1' as AttachmentId,
      mediaType: 'image/png',
      bytes: 2048,
      width: 1280,
      height: 800,
    }
    const block = makeCuaResult(
      'cua',
      { method: 'click', appHandle: 'Mail' },
      {
        callId: 'step-click-1',
        meta: {
          method: 'click',
          marks: [{ kind: 'target', bounds: { x: 10, y: 20, w: 100, h: 30 }, label: 'Send', n: 1 }],
          tier: 2,
          intent: 'send',
          frameAttachmentId: 'att-shot-1',
        },
        payload: { verified: false },
        imageRef,
      },
    )
    const model = cuaStepFrameModel('cua', block)!
    const loadImage = vi.fn(async () => 'blob:frame-1')
    const onFocus = vi.fn()
    const onBack = vi.fn()

    const view = render(
      <CuaStepFrameCard
        model={model}
        tc={tcEn}
        sessionId="sess-1"
        loadImage={loadImage}
        onFocusInSidePanel={onFocus}
        onBackToLive={onBack}
      />,
    )

    expect(view.container.querySelector('[data-cua-action-badge]')?.textContent).toContain('Click')
    expect(view.container.querySelector('[data-cua-target-app]')?.textContent).toBe('Mail')
    expect(view.container.querySelector('[data-cua-target-label]')?.textContent).toBe('Send')
    expect(view.container.querySelector('[data-cua-tier="2"]')?.textContent).toBe('Accessibility')
    expect(view.container.querySelector('[data-cua-intent="send"]')?.textContent).toBe('Send')
    expect(view.container.querySelector('[data-cua-unverified]')?.textContent).toBe('delivered; confirmed at the next look')

    await waitFor(() => {
      const img = view.container.querySelector('img')
      expect(img?.getAttribute('src')).toBe('blob:frame-1')
    })

    fireEvent.click(view.container.querySelector('[data-cua-view-in-panel]')!)
    expect(onFocus).toHaveBeenCalledTimes(1)
    expect(onFocus).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      callId: 'step-click-1',
      frameAttachmentId: 'att-shot-1',
    }))
    expect(view.container.querySelector('[data-cua-step-frame]')?.getAttribute('data-focused')).toBe('true')

    fireEvent.click(view.container.querySelector('[data-cua-back-to-live]')!)
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onBack).toHaveBeenCalledWith({ sessionId: 'sess-1', callId: 'step-click-1' })
    expect(view.container.querySelector('[data-cua-step-frame]')?.getAttribute('data-focused')).toBe('false')
  })

  it('degrades gracefully when frame image fails to load and dispatches window events when callbacks omitted', async () => {
    const block = makeCuaResult(
      'browser_click',
      { selector: '#checkout' },
      {
        callId: 'b-1',
        meta: { method: 'click', marks: [], frameAttachmentId: 'att-missing' },
      },
    )
    const model = cuaStepFrameModel('browser_click', block)!
    const loadImage = vi.fn(async () => { throw new Error('404') })
    const focusEvents: ComputerDockFocusFrameDetail[] = []
    const backEvents: ComputerDockBackToLiveDetail[] = []
    const onFocusEvt = (e: Event) => { focusEvents.push((e as CustomEvent<ComputerDockFocusFrameDetail>).detail) }
    const onBackEvt = (e: Event) => { backEvents.push((e as CustomEvent<ComputerDockBackToLiveDetail>).detail) }
    window.addEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocusEvt)
    window.addEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackEvt)

    try {
      const view = render(<CuaStepFrameCard model={model} tc={tcEn} loadImage={loadImage} />)
      await waitFor(() => {
        expect(view.container.textContent).toContain('Step frame preview unavailable')
      })

      fireEvent.click(view.container.querySelector('[data-cua-view-in-panel]')!)
      expect(focusEvents).toHaveLength(1)
      expect(focusEvents[0]?.callId).toBe('b-1')

      fireEvent.click(view.container.querySelector('[data-cua-back-to-live]')!)
      expect(backEvents).toHaveLength(1)
      expect(backEvents[0]?.callId).toBe('b-1')
    } finally {
      window.removeEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocusEvt)
      window.removeEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackEvt)
    }
  })
})

describe('groupComputerToolSteps & CuaToolGroupSummary', () => {
  it('groups consecutive browser and computer steps separately while keeping non-CUA tools intact', () => {
    const items = ['read', 'browser_navigate', 'browser_click', 'cua', 'cua', 'bash', 'browser_scroll']
    const grouped = groupComputerToolSteps(items, classifyComputerSurface)
    expect(grouped).toEqual([
      { kind: 'item', item: 'read' },
      { kind: 'group', surface: 'browser', items: ['browser_navigate', 'browser_click'] },
      { kind: 'group', surface: 'computer', items: ['cua', 'cua'] },
      { kind: 'item', item: 'bash' },
      { kind: 'group', surface: 'browser', items: ['browser_scroll'] },
    ])
  })

  it('formats EN and ZH readable summary headers and expands to inspect individual step frames', () => {
    expect(formatCuaGroupSummary('browser', 1, tcEn)).toBe('Used the browser · 1 step')
    expect(formatCuaGroupSummary('browser', 4, tcEn)).toBe('Used the browser · 4 steps')
    expect(formatCuaGroupSummary('browser', 4, tcZh)).toBe('使用了浏览器 · 4 步')
    expect(formatCuaGroupSummary('computer', 1, tcEn)).toBe('Used a computer · 1 step')
    expect(formatCuaGroupSummary('computer', 3, tcEn)).toBe('Used a computer · 3 steps')
    expect(formatCuaGroupSummary('computer', 3, tcZh)).toBe('使用了电脑 · 3 步')

    const steps = [
      cuaStepFrameModel('browser_navigate', makeCuaResult('browser_navigate', { url: 'https://docs.example' }, { callId: 'b1' }))!,
      cuaStepFrameModel('browser_click', makeCuaResult('browser_click', { label: 'Pricing' }, { callId: 'b2' }))!,
    ]
    const onFocus = vi.fn()
    const onBack = vi.fn()
    const view = render(
      <CuaToolGroupSummary
        surface="browser"
        steps={steps}
        tc={tcEn}
        sessionId="s1"
        onFocusInSidePanel={onFocus}
        onBackToLive={onBack}
      />,
    )

    const toggle = view.container.querySelector('[data-cua-group-toggle]')!
    expect(toggle.textContent).toContain('Used the browser · 2 steps')
    expect(view.container.querySelector('[data-cua-group-steps]')).toBeNull()

    fireEvent.click(toggle)
    expect(view.container.querySelectorAll('[data-cua-step-frame]')).toHaveLength(2)

    fireEvent.click(view.container.querySelectorAll('[data-cua-view-in-panel]')[0]!)
    expect(onFocus).toHaveBeenCalledWith(expect.objectContaining({ callId: 'b1', sessionId: 's1' }))
    const headerBack = view.container.querySelector('[data-cua-group-back-to-live]')!
    expect(headerBack.textContent).toContain('Back to live')

    fireEvent.click(headerBack)
    expect(onBack).toHaveBeenCalledWith({ sessionId: 's1', callId: 'b1' })
    expect(view.container.querySelector('[data-cua-group-back-to-live]')).toBeNull()
  })

  it('folds the step card by default and remembers when the reader expands or folds it', () => {
    window.localStorage.clear()
    const block = makeCuaResult('cua', { method: 'typeText', appHandle: 'Notes', label: 'Body' }, {
      callId: 'cua-row-1',
      meta: { method: 'typeText', marks: [], tier: 1 },
    })
    const props = {
      phase: 'result' as const,
      callId: block.callId,
      toolName: 'cua',
      block,
      useDisclosure,
      openFile: () => undefined,
      loadImage: async () => '',
      sessionId: 's1' as never,
      t,
      tc: tcEn,
    } as never as Parameters<typeof CuaStepRow>[0]

    const view = render(<CuaStepRow {...props} />)
    expect(view.container.textContent).toContain('Computer')
    expect(view.container.textContent).toContain('Type')
    expect(view.container.querySelector('[data-cua-step-frame="cua-row-1"]')).toBeNull()

    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    expect(view.container.querySelector('[data-cua-step-frame="cua-row-1"]')).not.toBeNull()
    expect(view.container.querySelector('[data-cua-view-in-panel]')).toBeNull()
    view.unmount()
    expect(render(<CuaStepRow {...props} />).container.querySelector('[data-cua-step-frame="cua-row-1"]')).not.toBeNull()
    window.localStorage.clear()
  })

  it('suppresses repeated unannotated screenshots on consecutive keyboard/wait steps in CuaToolGroupSummary', () => {
    const steps = [
      cuaStepFrameModel('cua', makeCuaResult('cua', { method: 'leftClick' }, {
        callId: 's1',
        meta: { method: 'leftClick', marks: [], frameAttachmentId: 'att-same' },
      }))!,
      cuaStepFrameModel('cua', makeCuaResult('cua', { method: 'typeText' }, {
        callId: 's2',
        meta: { method: 'typeText', marks: [], frameAttachmentId: 'att-same' },
      }))!,
      cuaStepFrameModel('cua', makeCuaResult('cua', { method: 'wait' }, {
        callId: 's3',
        meta: { method: 'wait', marks: [], frameAttachmentId: 'att-same' },
      }))!,
    ]
    const view = render(
      <CuaToolGroupSummary
        surface="computer"
        steps={steps}
        tc={tcZh}
        defaultOpen
        showDockControls={false}
      />,
    )
    expect(view.container.querySelectorAll('[data-cua-frame-preview]')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-cua-view-in-panel]')).toHaveLength(0)
    expect(view.container.textContent).toContain('点击')
    expect(view.container.textContent).toContain('输入')
    expect(view.container.textContent).toContain('等待')
  })
})

describe('refused computer steps', () => {
  const refused = (text: string): ToolResultNode => ({ ...makeCuaResult('cua', { method: 'typeText' }, { isError: true }), content: [{ type: 'text', text }] })

  it.each([
    ['TARGET_ELEVATED: UIPI_ELEVATED_TARGET: the window is elevated', 'TARGET_ELEVATED'],
    ['Error: FOCUS_MOVED: Keyboard focus moved.', 'FOCUS_MOVED'],
    ['NATIVE_ERROR: STALE_APP', 'STALE_APP'],
  ] as const)('says what to do next for %s', (line, code) => {
    for (const [tc, dictionary] of [[tcEn, cuaToolEn], [tcZh, cuaToolZh]] as const) {
      const props = { toolName: 'cua', callId: 'refused', block: refused(line), sessionId: 's1' as never, t, tc } as never as Parameters<typeof CuaStepRow>[0]
      const view = render(<CuaStepRow {...props} />)
      expect(view.container.textContent).toContain(dictionary[`step.refused.${code}`])
      // The recorded error stays readable in the opened row.
      expect(view.container.textContent).toContain(line)
      view.unmount()
    }
  })

  it('has copy for every code and leaves other errors as they are', () => {
    for (const code of CUA_REFUSAL_CODES) {
      expect(cuaToolEn[`step.refused.${code}`]).toBeTruthy()
      expect(cuaToolZh[`step.refused.${code}`]).toBeTruthy()
    }
    expect(cuaRefusalCode('NATIVE_TIMEOUT: Operation exceeded 5ms')).toBeUndefined()
    expect(cuaRefusalCode('MY_STALE_APP_NAME')).toBeUndefined()
    expect(cuaRefusalCode(null)).toBeUndefined()
  })
})
