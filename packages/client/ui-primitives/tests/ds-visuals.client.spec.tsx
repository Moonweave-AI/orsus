// @vitest-environment jsdom
/** Unit coverage for the coloured icon tile, the progress bar with its expected mark, and the trend chart. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATEGORY_HUES, categoryHueOf, IconTile, ProgressTrack, TrendChart } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('icon tile', () => {
  it('keeps one hue per id and reserves slate', () => {
    expect(categoryHueOf('project-launch')).toBe(categoryHueOf('project-launch'))
    for (let index = 0; index < 200; index++) {
      const hue = categoryHueOf(`p-${index}`)
      expect(CATEGORY_HUES).toContain(hue)
      expect(hue).not.toBe('slate')
    }
  })

  it('sets the hue variables, the size, and the variant', () => {
    const { container } = render(<><IconTile icon="x" hue="orange" /><IconTile icon="y" hue="sky" size={48} variant="solid" /></>)
    const [tint, solid] = [...container.querySelectorAll('span')]
    expect(tint?.style.getPropertyValue('--hue-tint')).toBe('var(--dsw-cat-orange-tint)')
    expect(tint?.dataset['size']).toBe('36')
    expect(solid?.dataset['variant']).toBe('solid')
    expect(solid?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('progress track', () => {
  it('clamps the value, marks the expected share, and speaks its text', () => {
    const { container, rerender } = render(<ProgressTrack value={1.4} expected={0.66} tone="warning" label="Launch" valueText="Done" />)
    const bar = screen.getByRole('progressbar', { name: 'Launch' })
    expect(bar.getAttribute('aria-valuenow')).toBe('100')
    expect(bar.getAttribute('aria-valuetext')).toBe('Done')
    expect(bar.dataset['tone']).toBe('warning')
    expect(container.querySelectorAll('i')[1]?.style.left).toBe('66%')
    rerender(<ProgressTrack value={Number.NaN} tone="teal" label="Launch" />)
    expect(bar.getAttribute('aria-valuenow')).toBe('0')
    expect(bar.dataset['tone']).toBe('hue')
    expect(container.querySelectorAll('i')).toHaveLength(1)
  })
})

describe('trend chart', () => {
  const points = [{ x: 0, y: 0, text: '1 Nov: 0' }, { x: 0.5, y: 0.4, text: '1 Dec: 40' }]

  it('draws the curve, plan, forecast, event, and dates', () => {
    const { container } = render(
      <TrendChart
        points={points} plan={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} forecast={{ x: 1, y: 0.8 }} planLabel="Plan" forecastLabel="80%" scale={[{ at: 0, label: '0%' }, { at: 1, label: '100%' }]}
        marks={[{ x: 0.4, y: 0.35, label: 'Export stuck' }]} label="Launch is behind its plan"
        ticks={[{ at: 0, label: '1 Nov' }, { at: 0.5, label: 'Today', current: true }, { at: 1, label: '31 Dec' }]}
      />,
    )
    expect(screen.getByRole('figure', { name: 'Launch is behind its plan' })).toBeTruthy()
    for (const text of ['0%', '100%', 'Plan', '80%', 'Export stuck', '1 Nov', 'Today', '31 Dec']) expect(screen.getByText(text)).toBeTruthy()
    const lines = [...container.querySelectorAll('path')].map(path => path.getAttribute('d') ?? '')
    expect(lines).toHaveLength(4)
    expect(lines.join('')).not.toContain('C')
  })

  it('draws no curve from a single point and survives values outside the range', () => {
    const { container, rerender } = render(<TrendChart points={[{ x: 0, y: 0 }]} label="New goal" />)
    expect(container.querySelectorAll('path')).toHaveLength(0)
    rerender(<TrendChart points={[{ x: -1, y: Number.NaN }, { x: 9, y: 9 }]} label="New goal" />)
    expect(container.querySelector('path')?.getAttribute('d')).not.toMatch(/NaN|Infinity/u)
  })

  it('shows the nearest value under the pointer, tracks continuous pointer X, and hides on leave, scroll, blur, and touchend', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 68))
    const { container } = render(<TrendChart points={points} label="Goal" />)
    const plot = container.querySelector('figure > div')
    if (plot === null) throw new Error('no plot')
    fireEvent.pointerMove(plot, { clientX: 70 })
    const leftAt70 = (screen.getByText('1 Dec: 40').parentElement as HTMLElement).style.left
    fireEvent.pointerMove(plot, { clientX: 90 })
    const leftAt90 = (screen.getByText('1 Dec: 40').parentElement as HTMLElement).style.left
    expect(screen.getByText('1 Dec: 40')).toBeTruthy()
    expect(leftAt70).not.toBe(leftAt90)

    fireEvent.pointerLeave(plot)
    expect(screen.queryByText('1 Dec: 40')).toBeNull()

    fireEvent.pointerMove(plot, { clientX: 90 })
    expect(screen.getByText('1 Dec: 40')).toBeTruthy()
    fireEvent.scroll(window)
    expect(screen.queryByText('1 Dec: 40')).toBeNull()

    fireEvent.pointerMove(plot, { clientX: 90 })
    expect(screen.getByText('1 Dec: 40')).toBeTruthy()
    fireEvent(window, new Event('blur'))
    expect(screen.queryByText('1 Dec: 40')).toBeNull()

    fireEvent.pointerMove(plot, { clientX: 90 })
    expect(screen.getByText('1 Dec: 40')).toBeTruthy()
    fireEvent.touchEnd(plot)
    expect(screen.queryByText('1 Dec: 40')).toBeNull()

    fireEvent.keyDown(plot, { key: 'End' })
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(points.at(-1)?.text)
  })
})
