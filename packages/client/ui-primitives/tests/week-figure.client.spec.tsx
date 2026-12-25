// @vitest-environment jsdom
/** Figures of the last seven days: calculation from recorded events, writing, and the card. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  countWriting, durationParts, durationWriting, figureDays, WeekCard, weekFigure, type WeekCardProps, type WeekFigureWords,
} from '../src/index.ts'

const HOUR = 3_600_000
const NOW = new Date(2026, 11, 24, 15, 0).getTime()
const day = (back: number, hour = 12): number => new Date(2026, 11, 24 - back, hour, 0).getTime()
const words: WeekFigureWords = {
  hours: 'h', minutes: 'min', today: 'Today', same: 'Same as before', more: amount => `${amount} more`, less: amount => `${amount} less`,
  last: 'last 7 days', before: 'against the week before', picture: label => `${label} per day`,
}

afterEach(cleanup)

describe('weekFigure', () => {
  it('covers fourteen local days that end today', () => {
    const days = figureDays(NOW)
    expect(days).toHaveLength(14)
    expect(days[13]).toBe(day(0, 0))
    expect(days[0]).toBe(day(13, 0))
  })

  it('adds amounts, counts a day without an event as zero, and compares with the week before', () => {
    const figure = weekFigure([{ at: day(2), amount: 3 }, { at: day(0), amount: 1 }, { at: day(8), amount: 1 }, { at: NOW + HOUR, amount: 9 }], NOW, 'sum')
    expect(figure?.value).toBe(4)
    expect(figure?.change).toBe(3)
    expect(figure?.days.map(entry => entry.value)).toEqual([1, 0, 0, 0, 0, 0, 3, 0, 1])
  })

  it('takes the middle amount and leaves a day without an event out', () => {
    const figure = weekFigure([{ at: day(2), amount: 2 }, { at: day(2), amount: 4 }, { at: day(1), amount: 90 }], NOW, 'median')
    expect(figure).toEqual({ value: 4, days: [{ day: day(2, 0), value: 3 }, { day: day(1, 0), value: 90 }] })
  })

  it('reports nothing without a recent event', () => {
    expect(weekFigure([{ at: day(20), amount: 1 }], NOW, 'sum')).toBeUndefined()
    expect(weekFigure([{ at: day(9), amount: 1 }], NOW, 'median')).toBeUndefined()
    expect(weekFigure([{ at: day(9), amount: 1 }], NOW, 'sum')).toMatchObject({ value: 0, change: -1 })
  })
})

describe('writing a figure', () => {
  it('chooses the unit by the number', () => {
    const runs = countWriting('en', 'run', 'runs')
    expect(runs.parts(1)).toEqual([{ value: '1', unit: 'run' }])
    expect(runs.text(1_200)).toBe('1,200 runs')
  })

  it('splits a duration into hours and minutes', () => {
    expect(durationParts(-(2 * HOUR + 29.6 * 60_000))).toEqual({ hours: 2, minutes: 30 })
    expect(durationParts(59.7 * 60_000)).toEqual({ hours: 1, minutes: 0 })
    const duration = durationWriting('en', words)
    expect([20_000, 180_000, 2 * HOUR, 2.5 * HOUR].map(duration.text)).toEqual(['<1 min', '3 min', '2 h', '2 h 30 min'])
  })
})

describe('WeekCard', () => {
  const card = (props: Partial<WeekCardProps>) => render(
    <WeekCard figure={undefined} label="Runs" icon={<i />} writing={countWriting('en', 'run', 'runs')} words={words} locale="en" now={NOW} {...props} />,
  )

  it('is left out without a record', () => {
    expect(card({}).container.innerHTML).toBe('')
  })

  it.each([
    [2, undefined, '2 runs more', 'neutral'],
    [2, 'more', '2 runs more', 'positive'],
    [2, 'less', '2 runs more', 'negative'],
    [-1, 'more', '1 run less', 'negative'],
    [-1, 'less', '1 run less', 'positive'],
    [0, 'more', 'Same as before', 'neutral'],
  ] as const)('names a change of %s when %s is better', (change, better, label, sentiment) => {
    const { container } = card({ figure: { value: 3, change, days: [] }, better })
    expect(screen.getByRole('img', { name: label }).getAttribute('data-sentiment')).toBe(sentiment)
    expect(container.textContent).toContain('against the week before')
  })

  it('draws the recorded days and opens the page with the details', () => {
    const onOpen = vi.fn()
    card({ figure: { value: 3, days: [{ day: day(1, 0), value: 1 }, { day: day(0, 0), value: 2 }] }, openLabel: 'Open agents', onOpen })
    expect(screen.getByRole('img', { name: /Runs per day/ })).toBeTruthy()
    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('Dec 23')).toBeTruthy()
    expect(screen.getByText('last 7 days')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open agents' }))
    expect(onOpen).toHaveBeenCalledOnce()
  })
})
