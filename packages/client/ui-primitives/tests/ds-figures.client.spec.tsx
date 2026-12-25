// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ChangeChip, Figure, HourGrid, RankBars, sharesOf, Spark, SplitBar, StatCard, StatRow, StrokeMeter, strokesOf, TrayCard,
} from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const days = [{ value: 0, text: '10 Dec: 0 runs' }, { value: 4, text: '11 Dec: 4 runs' }, { value: 2, text: 'Today: 2 runs' }]
const percent = (share: number): string => `${Math.round(share * 100)}%`

describe('figure and change', () => {
  it('writes every number with its unit', () => {
    const { container } = render(<Figure parts={[{ value: '45', unit: 'h' }, { value: '10', unit: 'min' }]} size="lg" />)
    expect(container.textContent).toBe('45 h10 min')
    expect(container.querySelector('[data-size]')?.getAttribute('data-size')).toBe('lg')
  })

  it('says a change in words and marks whether it is good', () => {
    render(<ChangeChip trend="down" text="12 min" sentiment="positive" label="12 min less than before" />)
    expect(screen.getByRole('img', { name: '12 min less than before' }).dataset['sentiment']).toBe('positive')
  })
})

describe('spark', () => {
  it('draws one column per day, an empty day as a line at the bottom, and both dates', () => {
    const { container } = render(<Spark points={days} from="10 Dec" to="Today" label="Runs per day" />)
    const columns = [...container.querySelectorAll('i')]
    expect(columns.map(column => column.dataset['none'])).toEqual(['true', undefined, undefined])
    expect(columns.map(column => column.style.height)).toEqual(['0%', '100%', '50%'])
    expect(columns[2]?.dataset['last']).toBe('true')
    expect(screen.getByText('10 Dec')).toBeTruthy()
    expect(screen.getByText('Today')).toBeTruthy()
  })

  it('reads the exact value with the pointer and with the arrow keys', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 40))
    render(<Spark points={days} form="line" label="Runs per day" />)
    const plot = screen.getByRole('img')
    fireEvent.pointerMove(plot, { clientX: 140 })
    expect(screen.getByText('11 Dec: 4 runs')).toBeTruthy()
    fireEvent.pointerLeave(plot)
    expect(screen.queryByText('11 Dec: 4 runs')).toBeNull()
    fireEvent.keyDown(plot, { key: 'ArrowLeft' })
    expect(plot.getAttribute('aria-label')).toBe('Today: 2 runs')
    fireEvent.keyDown(plot, { key: 'Home' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(plot.getAttribute('aria-label')).toBe('11 Dec: 4 runs')
    fireEvent.blur(plot)
    expect(plot.getAttribute('aria-label')).toBe('Runs per day')
  })

  it('draws nothing without a history', () => {
    const { container, rerender } = render(<Spark points={days.slice(0, 1)} label="Runs per day" />)
    expect(container.innerHTML).toBe('')
    rerender(<Spark points={[{ value: Number.NaN, text: '' }, { value: 1, text: '' }]} label="Runs per day" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('figure cards', () => {
  it('names the card, opens its page, and keeps the change optional', () => {
    const open = vi.fn()
    render(
      <StatRow label="Last 7 days">
        <StatCard label="Work finished" parts={[{ value: '6', unit: 'runs' }]} note="in the last 7 days" openLabel="Open the agents" onOpen={open} />
        <StatCard label="Tasks done" parts={[{ value: '3' }]} change={{ trend: 'up', text: '2', label: '2 more than before' }} />
      </StatRow>,
    )
    const cards = within(screen.getByRole('group', { name: 'Last 7 days' }))
    fireEvent.click(cards.getByRole('button', { name: 'Open the agents' }))
    expect(open).toHaveBeenCalledOnce()
    expect(within(cards.getByRole('region', { name: 'Work finished' })).queryByRole('img')).toBeNull()
    expect(within(cards.getByRole('region', { name: 'Tasks done' })).getByRole('img', { name: '2 more than before' })).toBeTruthy()
  })

  it('puts title, hint and actions in the head of a tray', () => {
    render(<TrayCard icon="x" title="By model" hint="30 days" actions={<button type="button">All</button>}>body</TrayCard>)
    expect(screen.getByRole('heading', { level: 3, name: 'By model' })).toBeTruthy()
    expect(screen.getByText('30 days')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'All' })).toBeTruthy()
    expect(screen.getByText('body')).toBeTruthy()
  })
})

describe('parts of a whole', () => {
  const parts = [
    { id: 'work', name: 'Working', value: 3, text: '3 h' }, { id: 'wait', name: 'Waiting', value: 1, text: '1 h', hue: 'amber' as const },
    { id: 'none', name: 'Paused', value: 0, text: '0 h' },
  ]

  it('counts only recorded amounts', () => {
    expect(sharesOf(parts)).toEqual([0.75, 0.25, 0])
    expect(sharesOf([{ value: 0 }, { value: Number.NaN }, { value: -4 }])).toEqual([0, 0, 0])
  })

  it('gives every recorded part a stroke and always fills the meter', () => {
    expect(strokesOf([0.75, 0.25, 0])).toEqual([36, 12, 0])
    const small = strokesOf([0.991, 0.003, 0.003, 0.003])
    expect(small.slice(1)).toEqual([1, 1, 1])
    expect(small.reduce((sum, count) => sum + count, 0)).toBe(48)
    expect(strokesOf([0, 0])).toEqual([0, 0])
    expect(strokesOf(Array.from({ length: 60 }, () => 1 / 60))).toHaveLength(60)
  })

  it('writes name, amount and share of every part next to the drawing', () => {
    const { container } = render(<><SplitBar parts={parts} label="Time" formatShare={percent} /><StrokeMeter parts={parts} label="Strokes" formatShare={percent} /></>)
    for (const name of ['Time', 'Strokes']) {
      const figure = within(screen.getByRole('figure', { name }))
      expect(figure.getByText('Working')).toBeTruthy()
      expect(figure.getByText('75%')).toBeTruthy()
      expect(figure.getByText('0%')).toBeTruthy()
    }
    expect(container.querySelectorAll('[aria-label="Strokes"] > div > i')).toHaveLength(48)
    expect(container.querySelectorAll('[aria-label="Time"] > div > i')).toHaveLength(2)
  })

  it('ranks rows against the largest amount and opens a row', () => {
    const open = vi.fn()
    const { container } = render(<RankBars label="Chats" rows={[
      { id: 'a', name: 'Launch', value: 200, text: '200', onOpen: open }, { id: 'b', name: 'Books', value: 50, text: '50', note: '3 runs' },
    ]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(open).toHaveBeenCalledOnce()
    expect([...container.querySelectorAll('i')].map(bar => bar.style.width)).toEqual(['100%', '25%'])
    expect(screen.getByText('3 runs')).toBeTruthy()
  })

  it('shades squares by amount and names each one', () => {
    render(<HourGrid label="Hours" now={2} ticks={[{ at: 0, label: '0' }, { at: 0.5, label: '12' }, { at: 1, label: '24' }]} rows={[
      { id: 'mon', head: 'Mon', cells: [{ value: 0, text: 'Mon 0: nothing' }, { value: 1, text: 'Mon 1: 1' }, { value: 4, text: 'Mon 2: 4' }] },
    ]} />)
    expect(screen.getAllByRole('img').map(cell => cell.dataset['level'])).toEqual(['0', '1', '4'])
    expect(screen.getByRole('img', { name: 'Mon 2: 4' }).dataset['now']).toBe('true')
    expect(screen.getByText('12')).toBeTruthy()
  })
})
