// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { zh, en } from '@moonweaveai/orsus-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import type { StartedToolCall, ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import { useDisclosure } from '@moonweaveai/orsus-client-ui-chat/src/client/chat/use-disclosure.ts'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'
import { ToolStatus, formatToolDuration } from '../src/client/tool/components/ToolStatus.tsx'
import { toolRowModel, toolTiming } from '../src/client/tool/models/tool-call-model.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(zh, commonZh)
const tEn = makeTranslate(en, commonZh)

describe('formatToolDuration', () => {
  it.each([
    [-5, '0 毫秒'], [340, '340 毫秒'], [1200, '1.2 秒'], [59_900, '59.9 秒'], [125_000, '2 分 5 秒'],
  ])('formats %i ms', (ms, text) => {
    expect(formatToolDuration(ms, t)).toBe(text)
  })

  it('uses the English units', () => {
    expect(formatToolDuration(1200, tEn)).toBe('1.2s')
    expect(formatToolDuration(90_000, tEn)).toBe('1m 30s')
  })
})

describe('toolTiming', () => {
  const started: StartedToolCall = {
    phase: 'start', args: PartialArguments.fromText('{}'), callId: 'c', name: 'bash', argsRaw: '{}',
    turn: 1, step: 1, time: 5000, subCalls: [],
  }
  const settled = (over: Partial<ToolResultNode>): ToolResultNode => ({
    kind: 'tool-result', seq: 1, time: 7000, callId: 'c', name: 'bash', args: PartialArguments.EMPTY,
    call: null, callTime: 5000, content: [], isError: false, subCalls: [], ...over,
  })

  it('reads running, settled and out-of-window calls', () => {
    expect(toolTiming(started)).toEqual({ startTime: 5000, endTime: null })
    expect(toolTiming(settled({}))).toEqual({ startTime: 5000, endTime: 7000 })
    expect(toolTiming(settled({ callTime: null }))).toBeNull()
    expect(toolTiming(settled({ callTime: 9000 }))).toBeNull()
  })
})

describe('ToolStatus', () => {
  it('reads a call that waits for approval as waiting, never failed or running', () => {
    const call = { args: PartialArguments.fromText('{}'), callId: 'c', name: 'bash', subCalls: [] }
    const open = toolRowModel('bash', { ...call, phase: 'start', awaitingApproval: true, argsRaw: '{}', turn: 1, step: 1, time: 5000 })
    const held = toolRowModel('bash', {
      ...call, kind: 'tool-result', seq: 1, time: 7000, call: null, callTime: 5000, content: [], isError: false, heldForApproval: true,
    })
    expect([open.state, held.state]).toEqual(['waiting', 'waiting'])
    const view = render(<ToolStatus state="waiting" timing={{ startTime: 8000, endTime: null }} t={t} />)
    expect(view.getByText('等待批准')).toBeTruthy()
  })

  it('ticks while running and freezes the recorded duration once settled', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const view = render(<ToolStatus state="running" timing={{ startTime: 8000, endTime: null }} t={t} />)
    expect(view.getByText('2.0 秒')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(view.getByText('3.0 秒')).toBeTruthy()
    view.rerender(<ToolStatus state="ok" timing={{ startTime: 8000, endTime: 9500 }} t={t} />)
    expect(view.getByText('1.5 秒')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(5000) })
    expect(view.getByText('1.5 秒')).toBeTruthy()
  })

  it('names a failure and hides interrupted, preparing and untimed calls', () => {
    const timing = { startTime: 0, endTime: 400 }
    const failed = render(<ToolStatus state="error" timing={timing} t={t} />)
    expect(failed.getByText('失败')).toBeTruthy()
    expect(failed.getByText('400 毫秒')).toBeTruthy()
    for (const state of ['stopped', 'preparing'] as const) {
      const hidden = render(<ToolStatus state={state} timing={timing} t={t} />)
      expect(hidden.container.querySelector('[data-tool-status]')).toBeNull()
    }
    expect(render(<ToolStatus state="ok" timing={null} t={t} />).container.querySelector('[data-tool-status]')).toBeNull()
  })
})

describe('ToolRow output cap', () => {
  const props = {
    useDisclosure, t, variant: 'bash' as const, icon: <i />, title: 'Bash', summary: 's', bodyRaw: null,
    state: 'ok' as const,
  }

  it('caps long output behind Show all and restores the cap on Show less', () => {
    const output = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')
    const view = render(<ToolRow {...props} output={output} timing={{ startTime: 0, endTime: 100 }} />)
    fireEvent.click(view.getAllByRole('button')[0]!)
    const section = view.container.querySelector('[class*="ioSection"]')!
    expect(section.hasAttribute('data-all')).toBe(false)
    fireEvent.click(view.getByRole('button', { name: '显示全部' }))
    expect(section.hasAttribute('data-all')).toBe(true)
    fireEvent.click(view.getByRole('button', { name: '收起' }))
    expect(section.hasAttribute('data-all')).toBe(false)
  })

  it('offers no control for short output and caps one very long line', () => {
    const short = render(<ToolRow {...props} output="ok" />)
    fireEvent.click(short.getAllByRole('button')[0]!)
    expect(short.queryByRole('button', { name: '显示全部' })).toBeNull()
    cleanup()
    const wide = render(<ToolRow {...props} output={'x'.repeat(900)} />)
    fireEvent.click(wide.getAllByRole('button')[0]!)
    expect(wide.getByRole('button', { name: '显示全部' })).toBeTruthy()
  })

  it('shows the live status beside the title without making it a second disclosure', () => {
    const view = render(<ToolRow {...props} state="error" errorSummary="boom" output="boom" timing={{ startTime: 0, endTime: 2500 }} />)
    expect(view.getByText('2.5 秒')).toBeTruthy()
    expect(view.container.querySelector('[data-tool-status]')?.getAttribute('data-tool-status')).toBe('error')
  })
})
