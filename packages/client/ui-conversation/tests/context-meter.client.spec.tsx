// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn, zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/index.ts'
import { ContextMeter, type ContextMeterProps } from '../src/client/skeleton/ContextMeter.tsx'
import { contextOccupancy } from '../src/client/context-occupancy.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(zh, commonZh) as ContextMeterProps['t']
const tEn = makeTranslate(en, commonEn) as ContextMeterProps['t']

const BREAKDOWN = { systemTokens: 120, toolsTokens: 21_500, messageTokens: 477_000, filesTokens: 0 }

/** The coloured parts of the one bar; the free part is the last. */
const barParts = (panel: HTMLElement): number => panel.querySelectorAll('figure > [aria-hidden] > i').length

function projections(values: Record<string, unknown>): ContextMeterProps['useProjection'] {
  return (key: string) => values[key]
}

function meter(values: Record<string, unknown>, translate: ContextMeterProps['t'] = t) {
  return render(<ContextMeter useProjection={projections(values)} t={translate} />)
}

describe('ContextMeter', () => {
  it('computes occupancy only when both a numerator and capacity are known', () => {
    expect(contextOccupancy({ pressureTokens: 32_000, projectedTokens: 6_000, contextWindow: 128_000 }))
      .toEqual({ percent: 5, usedTokens: 6_000, contextWindow: 128_000 })
    expect(contextOccupancy({ pressureTokens: 32_000, contextWindow: 128_000 }))
      .toEqual({ percent: 25, usedTokens: 32_000, contextWindow: 128_000 })
    expect(contextOccupancy({ pressureTokens: 32_000 })).toBeNull()
    expect(contextOccupancy({ contextWindow: 128_000 })).toBeNull()
    expect(contextOccupancy(undefined)).toBeNull()
    expect(contextOccupancy({ pressureTokens: 300_000, contextWindow: 128_000 })?.percent).toBe(100)
    expect(contextOccupancy({ pressureTokens: 32_000, contextWindow: 0 })).toBeNull()
    expect(contextOccupancy({ pressureTokens: 32_000, contextWindow: -1 })).toBeNull()
    expect(contextOccupancy({ pressureTokens: Number.NaN, contextWindow: 128_000 })).toBeNull()
    expect(contextOccupancy({ pressureTokens: -500, contextWindow: 128_000 }))
      .toEqual({ percent: 0, usedTokens: 0, contextWindow: 128_000 })
  })

  it('splits nonzero filesTokens disjointly out of messageTokens without double-counting', () => {
    const view = meter({
      contextPressure: { pressureTokens: 60_000, contextWindow: 128_000 },
      contextBreakdown: { systemTokens: 1_000, toolsTokens: 4_000, messageTokens: 55_000, filesTokens: 20_000 },
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 47%' }))
    const panel = view.queryByRole('dialog')!
    expect(barParts(panel)).toBe(5)
    expect(panel.textContent).toContain('文件20K')
    expect(panel.textContent).toContain('对话消息35K')
    expect(panel.textContent).not.toContain('对话消息55K')
  })

  it('recalculates occupancy immediately across model-window switches', () => {
    let values: Record<string, unknown> = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    const view = render(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    expect(view.getByRole('button', { name: '上下文已用 25%' })).toBeTruthy()
    values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 32_000 },
      contextBreakdown: BREAKDOWN,
    }
    view.rerender(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    expect(view.getByRole('button', { name: '上下文已用 100%' })).toBeTruthy()
    values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 256_000 },
      contextBreakdown: BREAKDOWN,
    }
    view.rerender(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    expect(view.getByRole('button', { name: '上下文已用 13%' })).toBeTruthy()
  })

  it('renders nothing until both pressure and capacity are known', () => {
    expect(meter({}).container.textContent).toBe('')
    expect(meter({ contextPressure: { pressureTokens: 32_000 } }).container.textContent).toBe('')
    expect(meter({ contextPressure: { contextWindow: 128_000 } }).container.textContent).toBe('')
  })

  it('shows the occupancy ring and opens the breakdown panel on click', () => {
    const view = meter({
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 25%' })
    expect(view.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('32K / 128K')
    expect(panel.textContent).toContain('系统提示词80.0%')
    expect(panel.textContent).toContain('系统工具1.4K1.1%')
    expect(panel.textContent).toContain(zh['context.estimate'])
    expect(panel.textContent).toContain('对话消息30.6K')
    expect(panel.textContent).toContain('可用空间96K75.0%')
    // One part per composition row, then the free part.
    expect(barParts(panel)).toBe(4)
    // Clicking the trigger again toggles the panel shut.
    fireEvent.click(trigger)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('states the reading and the panel name in the active locale', () => {
    const values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    const enView = meter(values, tEn)
    fireEvent.click(enView.getByRole('button', { name: '25% of context used' }))
    expect(enView.getByRole('dialog', { name: 'Context' }).textContent).toContain(en['context.estimate'])
  })

  it('draws no bar segment at zero occupancy', () => {
    const view = meter({
      contextPressure: { pressureTokens: 0, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 0%' }))
    const panel = view.queryByRole('dialog')!
    // A part carries a minimum width, so an empty context draws only the free part.
    expect(barParts(panel)).toBe(1)
    expect(panel.textContent).toContain('0 / 128K')
  })

  it('reads the ring from the projected figure so a compaction shows at once', () => {
    // Same provider sample, a surface a compaction just shrank: the ring must
    // follow the projection rather than the sample it is anchored to.
    const view = meter({
      contextPressure: { pressureTokens: 32_000, projectedTokens: 3_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 2%' })
    fireEvent.click(trigger)
    expect(view.queryByRole('dialog')!.textContent).toContain('3K / 128K')
  })

  it('omits the composition rows while the contextBreakdown projection is absent', () => {
    const view = meter({ contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 } })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 25%' }))
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('32K / 128K')
    expect(panel.textContent).not.toContain('系统提示词')
    expect(panel.textContent).not.toContain('对话消息')
    // Without composition shares, the bar is the used and the free part.
    expect(barParts(panel)).toBe(2)
  })

  it('closes when capacity disappears and stays closed when it returns', () => {
    let values: Record<string, unknown> = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    const view = render(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    fireEvent.click(view.getByRole('button', { name: '上下文已用 25%' }))
    expect(view.queryByRole('dialog')).not.toBeNull()

    values = { contextPressure: { pressureTokens: 32_000 }, contextBreakdown: BREAKDOWN }
    view.rerender(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    expect(view.container.textContent).toBe('')

    values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    view.rerender(<ContextMeter useProjection={(key: string) => values[key]} t={t} />)
    expect(view.getByRole('button', { name: '上下文已用 25%' }).getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('closes on outside pointerdown and Escape — but not inside clicks', () => {
    const view = meter({
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 25%' })
    const openPanel = () => {
      fireEvent.click(trigger)
      return view.queryByRole('dialog')!
    }
    // A pointerdown inside the panel keeps it open; outside closes it.
    const again = openPanel()
    fireEvent.pointerDown(again)
    expect(view.queryByRole('dialog')).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(view.queryByRole('dialog')).toBeNull()
    // Escape consumes the event so higher-level shortcuts do not also fire.
    openPanel()
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    fireEvent(document, esc)
    expect(esc.defaultPrevented).toBe(true)
    expect(view.queryByRole('dialog')).toBeNull()
  })
})

describe('ContextMeter sources and compaction threshold', () => {
  const values = (compactAt: number | null, compactedAt: number | null = null) => ({
    contextPressure: { pressureTokens: 100_000, contextWindow: 400_000 },
    contextBreakdown: {
      systemTokens: 8_000, toolsTokens: 30_000, messageTokens: 60_000, filesTokens: 0,
      detail: {
        mcpTools: [{ name: 'docs · find', tokens: 10_000 }], deferredMcpTools: [{ name: 'docs · read', tokens: 2_000 }],
        deferredSystemTokens: 1_500_000, skills: [{ name: 'review', tokens: 3_000 }], skillsTokens: 3_000,
        memory: [{ name: 'AGENTS.md', tokens: 700 }], memoryTokens: 700, mcpResults: [], mcpResultTokens: 0,
        compactedAt, compactAt,
      },
    },
  })
  const access = (recorded = true) => ({
    read: vi.fn(() => Promise.resolve({ auto: 320_000, choices: [300_000, 200_000], serverInstructionTokens: 1_000 })),
    choose: vi.fn(() => Promise.resolve(recorded)),
  })

  async function open(compactAt: number | null, budget = access(), locked = false) {
    const view = render(<ContextMeter useProjection={projections(values(compactAt))} t={t} budget={budget} locked={locked} />)
    fireEvent.click(view.getByRole('button', { name: /上下文已用/ }))
    await view.findByRole('button', { name: '自动压缩阈值' })
    return view
  }

  it('lists each source and expands its entries', async () => {
    const view = await open(null)
    const panel = view.getByRole('dialog')
    for (const text of ['MCP 工具10.2K', '系统工具20.4K', '系统提示词7.1K', 'MCP 服务器指令1K', '技能3.1K', '记忆714', '1.5M']) {
      expect(panel.textContent).toContain(text)
    }
    const list = view.getByRole('button', { name: /^记忆\s*714$/ })
    fireEvent.click(list)
    expect(panel.textContent).toContain('AGENTS.md')
    fireEvent.click(list)
    expect(panel.textContent).not.toContain('AGENTS.md')
  })

  it('shows the tokens of MCP results and recalled memory, and names the recalled memory', () => {
    const base = values(null)
    const view = render(<ContextMeter t={t} useProjection={projections({
      ...base,
      contextBreakdown: {
        ...base.contextBreakdown,
        detail: {
          ...base.contextBreakdown.detail,
          memory: [{ name: 'memory-recall', tokens: 700 }],
          mcpResults: [{ name: 'docs · find', tokens: 5_000 }], mcpResultTokens: 5_000,
        },
      },
    })} />)
    fireEvent.click(view.getByRole('button', { name: /上下文已用/ }))
    const panel = view.getByRole('dialog')
    // The memory row reads its tokens, not the number of its entries.
    const memory = view.getByRole('button', { name: /^记忆/ })
    expect(memory.textContent).toMatch(/^记忆\d{3}$/)
    fireEvent.click(memory)
    expect(panel.textContent).toContain(zh['context.memory.recalled'])
    // The tool's schema and its results are one entry: (10000 + 5000) scaled to the provider total.
    fireEvent.click(view.getByRole('button', { name: /^MCP 工具\s*15\.3K$/ }))
    expect(panel.querySelector('[data-context-list="mcp"] li')?.textContent).toBe('docs · find15.3K')
  })

  it('records a chosen threshold and measures against it', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const budget = access()
    const view = await open(200_000, budget)
    expect(view.getByRole('button', { name: '上下文已用 50%' })).toBeTruthy()
    const trigger = view.getByRole('button', { name: '自动压缩阈值' })
    fireEvent.click(trigger)
    fireEvent.click(view.getByRole('option', { name: '300K' }))
    expect(budget.choose).toHaveBeenCalledWith(300_000)
    expect(view.queryByRole('listbox')).toBeNull()
  })

  it('moves through the choices by keyboard and closes on Escape or focus loss', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const view = await open(null, access(false))
    const trigger = view.getByRole('button', { name: '自动压缩阈值' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const options = view.getAllByRole('option')
    for (const [key, index] of [['ArrowDown', 1], ['End', 2], ['Home', 0], ['ArrowUp', 2]] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      expect(document.activeElement).toBe(options[index])
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(view.queryByRole('listbox')).toBeNull()
    expect(view.queryByRole('dialog')).not.toBeNull()
    fireEvent.click(trigger)
    fireEvent.blur(view.getByRole('listbox'), { relatedTarget: null })
    expect(view.queryByRole('listbox')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.click(view.getByRole('option', { name: /200K/ }))
    expect((await view.findByRole('alert')).textContent).toBe(zh['context.compactFailed'])
    fireEvent.click(view.getByRole('button', { name: /关闭|Dismiss/i }))
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('takes no choice while locked', async () => {
    const view = await open(null, access(), true)
    expect(view.getByRole('button', { name: '自动压缩阈值' })).toHaveProperty('disabled', true)
    fireEvent.keyDown(view.getByRole('button', { name: '自动压缩阈值' }), { key: 'ArrowDown' })
    expect(view.queryByRole('listbox')).toBeNull()
  })

  it.each([
    [1_000, '上次压缩于刚刚'],
    [5 * 60_000, '5'],
    [3 * 3_600_000, '3'],
    [2 * 86_400_000, '2'],
    [90 * 86_400_000, '90'],
  ])('states the age of the last compaction %i ms ago', async (age, text) => {
    const view = render(<ContextMeter useProjection={projections(values(null, Date.now() - age))} t={t} />)
    fireEvent.click(view.getByRole('button', { name: /上下文已用/ }))
    expect(view.getByRole('dialog').textContent).toContain(age === 1_000 ? zh['context.compacted.now'] : text)
  })
  it('shows rows that add up to the provider total and explains the free room on hover', () => {
    const view = meter({
      contextPressure: { pressureTokens: 60_000, contextWindow: 128_000 },
      contextBreakdown: { systemTokens: 5_000, toolsTokens: 10_000, messageTokens: 25_000, filesTokens: 0 },
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 47%' }))
    const panel = view.queryByRole('dialog')!
    // Estimates of 25K, 10K, and 5K share the 60K the provider counted.
    expect(panel.textContent).toContain('对话消息37.5K')
    expect(panel.textContent).toContain('系统工具15K')
    expect(panel.textContent).toContain('系统提示词7.5K')
    expect(panel.querySelector(`[title="${zh['context.freeHint']}"]`)?.textContent).toContain(zh['context.free'])
  })

})
