import { describe, expect, it } from 'vitest'
import { layeredGraph, type LayeredGraphEdge, type LayeredGraphLayout } from '../src/ds/layered-graph.ts'

const card = (id: string, height = 40) => ({ id, width: 120, height })
const lines = (layout: LayeredGraphLayout): string[] => layout.edges.map(edge => `${edge.from}>${edge.to}`)

/** Points along a path made of M, H and C parts, close enough together to hit any card in the way. */
function trace(path: string): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = []
  let x = 0
  let y = 0
  for (const [, command, rest] of path.matchAll(/([MHC])([^MHC]*)/g)) {
    const n = (rest ?? '').trim().split(/\s+/).map(Number)
    if (command === 'M') { x = n[0]!; y = n[1]!; points.push({ x, y }) }
    if (command === 'H') { for (let step = 0; step <= 20; step++) points.push({ x: x + (n[0]! - x) * step / 20, y }); x = n[0]! }
    if (command === 'C') {
      for (let step = 0; step <= 20; step++) {
        const t = step / 20
        const at = (a: number, b: number, c: number, d: number) =>
          (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d
        points.push({ x: at(x, n[0]!, n[2]!, n[4]!), y: at(y, n[1]!, n[3]!, n[5]!) })
      }
      x = n[4]!; y = n[5]!
    }
  }
  return points
}

function expectTidy(ids: readonly string[], edges: readonly LayeredGraphEdge[]): LayeredGraphLayout {
  const layout = layeredGraph(ids.map(id => card(id)), edges)
  const cards = [...layout.nodes]
  for (const edge of layout.edges) {
    for (const [id, at] of cards) {
      const inside = trace(edge.path).some(({ x, y }) => x > at.x + 0.5 && x < at.x + 119.5 && y > at.y + 0.5 && y < at.y + 39.5)
      expect(inside, `${edge.from} to ${edge.to} runs through ${id}`).toBe(false)
    }
  }
  for (const [id, at] of cards) for (const [other, there] of cards) {
    if (id < other && at.column === there.column) expect(Math.abs(at.y - there.y)).toBeGreaterThanOrEqual(56 - 0.2)
  }
  return layout
}

describe('layeredGraph', () => {
  it('places each card one column after its last predecessor and draws no implied line', () => {
    const layout = expectTidy(['a', 'b', 'c', 'd'], [
      { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'a', to: 'd' }, { from: 'a', to: 'd' },
    ])
    expect([...layout.nodes].map(([id, at]) => `${id}${String(at.column)}`)).toEqual(['a0', 'b1', 'c2', 'd1'])
    expect(lines(layout)).toEqual(['a>b', 'a>d', 'b>c'])
    expect(layout.width).toBe(3 * 120 + 2 * 72)
  })

  it('leads a long line past the cards of the columns between', () => {
    const layout = expectTidy(['s', 'a', 'b', 'c', 'x', 'end'], [
      { from: 's', to: 'a' }, { from: 's', to: 'x' }, { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'end' },
      { from: 'x', to: 'end' },
    ])
    expect(lines(layout)).toContain('x>end')
    expect(layout.nodes.get('end')?.column).toBe(4)
  })

  it('orders a column so that lines do not cross when they need not', () => {
    const layout = expectTidy(['a', 'b', 'c', 'z', 'y', 'x'], [{ from: 'a', to: 'x' }, { from: 'b', to: 'y' }, { from: 'c', to: 'z' }])
    const row = (id: string): number => layout.nodes.get(id)?.y ?? NaN
    expect(['a', 'b', 'c'].sort((p, q) => row(p) - row(q)).map(id => ({ a: 'x', b: 'y', c: 'z' })[id]))
      .toEqual(['x', 'y', 'z'].sort((p, q) => row(p) - row(q)))
  })

  it('stays tidy with many steps', () => {
    const ids = Array.from({ length: 40 }, (_, index) => `n${String(index).padStart(2, '0')}`)
    const edges = ids.flatMap((id, index) =>
      [index * 2 + 1, index * 2 + 2, index + 9].filter(to => to < 40).map(to => ({ from: id, to: ids[to]! })))
    const layout = expectTidy(ids, edges)
    expect(layout.nodes.size).toBe(40)
  })

  it('survives circles, unknown ends and an empty graph', () => {
    expect(lines(expectTidy(['a', 'b'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'a', to: 'a' }, { from: 'a', to: 'gone' }]))).toEqual(['a>b'])
    expect(layeredGraph([], [])).toEqual({ nodes: new Map(), edges: [], width: 0, height: 0 })
  })
})
