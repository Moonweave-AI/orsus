// @vitest-environment jsdom
/** V04 40-avatar render performance, 16..96px / 1x..3x DPR matrix, and rename-stable seed checks. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Avatar, kit } from '../src/index.ts'
import { drawingOf } from './drawing.client.ts'

const SIZES = [16, 20, 24, 28, 32, 40, 48, 56, 72, 96] as const
const DPRS = [1, 2, 3] as const
const ROSTER_40 = Array.from({ length: 40 }, (_, index) => {
  const shape = kit.BOT_PRESETS[index % kit.BOT_PRESETS.length]!.id
  const color = kit.BOT_COLOR_PRESETS[index % kit.BOT_COLOR_PRESETS.length]!.id
  return {
    id: `seat-${String(index + 1).padStart(2, '0')}`,
    name: `Seat ${String(index + 1)}`,
    avatar: kit.encodeBotAvatar(shape, color),
  }
})

afterEach(() => {
  cleanup()
  for (const seat of ROSTER_40) kit.setAgentLook(seat.id, undefined)
  kit.setAgentLook('rename-probe', undefined)
})

describe('V04 avatar matrix and 40-seat static render budget', () => {
  it('renders 40 static avatars cleanly across 16..96px and simulated 1x..3x DPRs', () => {
    const originalDpr = window.devicePixelRatio
    const timingsMs = new Map<number, number[]>(SIZES.map(size => [size, []]))
    const drawings = new Set<SVGSVGElement>()
    try {
      for (const dpr of DPRS) {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr })
        for (const size of SIZES) {
          const t0 = performance.now()
          const { container, unmount } = render(
            <div>
              {ROSTER_40.map(seat => (
                <Avatar
                  key={seat.id}
                  kind="agent"
                  agentId={seat.id}
                  name={seat.name}
                  avatar={seat.avatar}
                  size={size}
                  live={false}
                />
              ))}
            </div>,
          )
          timingsMs.get(size)!.push(performance.now() - t0)
          const nodes = container.querySelectorAll('[data-kind="agent"]')
          expect(nodes).toHaveLength(40)
          expect(container.querySelectorAll('[data-live="true"]')).toHaveLength(0)
          for (const node of nodes) {
            expect(node.getAttribute('data-size')).toBe(String(size))
            const face = node.querySelector('img')
            expect(face?.getAttribute('width')).toBe(String(Math.round(size * 0.86)))
            expect(face?.getAttribute('height')).toBe(String(Math.round(size * 0.86)))
            drawings.add(drawingOf(node))
          }
          unmount()
        }
      }
      // Sizes and pixel ratios share drawings, and writing one out takes longer than drawing it.
      expect(drawings.size).toBeGreaterThanOrEqual(kit.BOT_PRESETS.length)
      for (const drawing of drawings) {
        expect(drawing.children.length).toBeGreaterThan(0)
        expect(drawing.innerHTML).not.toContain('NaN')
      }
      for (const [size, timings] of timingsMs) {
        expect(timings).toHaveLength(DPRS.length)
        // A busy machine can delay a single render; a slower component delays all of them.
        expect(Math.min(...timings), `${size}px`).toBeLessThan(2000)
      }
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalDpr })
    }
  }, 30_000)

  it('keeps agent look identity stable across renames on Avatar and PersonAvatar', async () => {
    const normalizeUseIds = (svgMarkup: string): string => {
      const defined = new Set([...svgMarkup.matchAll(/\bid="([^"]+-oba-[^"]+)"/g)].map(match => match[1]!))
      for (const ref of svgMarkup.matchAll(/(?:url\(#|href="#)([^")]+-oba-[^")]+)[")]/g)) {
        expect(defined.has(ref[1]!)).toBe(true)
      }
      const ids = new Map<string, string>()
      let counter = 0
      return svgMarkup.replace(/(id="|url\(#|href="#)([^")]+-oba-[^")]+)/g, (_match, prefix: string, value: string) => {
        const existing = ids.get(value)
        if (existing !== undefined) return `${prefix}${existing}`
        const normalized = `oba-id-${String(counter++)}`
        ids.set(value, normalized)
        return `${prefix}${normalized}`
      })
    }
    const first = render(
      <>
        <Avatar kind="agent" agentId="rename-probe" name="Alpha" size={32} live={false} />
        <kit.PersonAvatar kind="agent" id="rename-probe" name="Alpha" size={32} live={false} />
      </>,
    )
    const beforeHtml = drawingOf(first.container.querySelector('[data-kind="agent"]')!).innerHTML
    expect(beforeHtml).not.toBe('')
    first.unmount()

    const renamed = render(
      <>
        <Avatar kind="agent" agentId="rename-probe" name="Omega Renamed" size={32} live={false} />
        <kit.PersonAvatar kind="agent" id="rename-probe" name="Omega Renamed" size={32} live={false} />
      </>,
    )
    const afterHtml = drawingOf(renamed.container.querySelector('[data-kind="agent"]')!).innerHTML
    expect(normalizeUseIds(afterHtml)).toBe(normalizeUseIds(beforeHtml))

    await act(async () => {
      kit.syncAgentLooks([{ id: 'rename-probe', avatar: 'visor:emerald' }])
      await Promise.resolve()
    })
    expect(renamed.container.querySelector('[data-tinted="true"]')).not.toBeNull()
  })
})
