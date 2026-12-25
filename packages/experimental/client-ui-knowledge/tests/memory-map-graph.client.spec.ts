import { brandString, type Branded } from '@moonweaveai/orsus-brand'
import { describe, expect, it } from 'vitest'
import { buildMapGraph, viewOf, type MapGraph, type MapScope } from '../src/client/memory/map/graph.ts'
import { layoutMap, linesOf, namesThatFit, nameWidth, nodeBox, nodeSize, wordsThatFit, type Box, type MapLayout } from '../src/client/memory/map/layout.ts'
import { projectMemoryModel } from '../src/client/memory/state/model.ts'
import type { MemoryExplorerEdge, MemoryExplorerFact, MemoryExplorerSnapshot } from '../src/types.ts'

const fact = (id: string, entities: readonly string[], more: Partial<MemoryExplorerFact> = {}): MemoryExplorerFact => ({
  id, scopeLayer: 'space', scopeId: 's', kind: 'fact', statement: `Statement ${id} about ${entities.join(' and ')}.`, entities,
  trust: 'verified', pinned: false, validFrom: '2026-12-10T00:00:00Z', recordedFrom: '2026-12-10T00:00:00Z',
  accessCount: 0, sourceSessionId: 'chat', sourceSeq: 1, ...more,
})
const edge = (
  id: string, sourceEntity: string, relation: string, targetEntity: string, more: Partial<MemoryExplorerEdge> = {},
): MemoryExplorerEdge => ({
  id, scopeLayer: 'space', scopeId: 's', sourceEntity, relation, targetEntity, weight: 1,
  validFrom: '2026-12-01T00:00:00Z', recordedAt: '2026-12-01T00:00:00Z', ...more,
})
const graphOf = (facts: readonly MemoryExplorerFact[], edges: readonly MemoryExplorerEdge[]): MapGraph => {
  const snapshot: MemoryExplorerSnapshot = {
    spaceId: brandString<Branded<'SpaceId'>>('s'), facts, edges, episodes: [], procedures: [], contradictions: [],
    consolidationRuns: [], governanceQueue: [],
  }
  return buildMapGraph(projectMemoryModel(snapshot, null, true), facts)
}
const everything: MapScope = { hiddenKinds: new Set(), foldMemories: false, opened: new Set(), limit: 200, memoryLimit: 200 }
const overlaps = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const collisions = (layout: MapLayout): string[] => {
  const boxes = [...layout.at.keys()].map(id => ({ id, box: nodeBox(layout, id)! }))
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => overlaps(a.box, b.box)).map(b => `${a.id} ${b.id}`))
}
/** Number of drawn lines that run behind a circle they do not belong to. */
const hidden = (graph: MapGraph, layout: MapLayout): number => linesOf(graph.links, layout).filter((line) => {
  const [ax, ay, ...rest] = line.path.slice(1).split(/[LQ ]/u).map(Number) as [number, number, number, number, number?, number?]
  const [cx, cy, bx, by] = rest[2] === undefined || rest[3] === undefined
    ? [(ax + rest[0]) / 2, (ay + rest[1]) / 2, rest[0], rest[1]] : [rest[0], rest[1], rest[2], rest[3]]
  return [...layout.at].some(([id, at]) => id !== line.link.source && id !== line.link.target
    && Array.from({ length: 41 }, (_, i) => i / 40).some((t) => {
      const [p, q, r] = [(1 - t) ** 2, 2 * t * (1 - t), t * t]
      return Math.hypot(p * ax + q * cx + r * bx - at.x, p * ay + q * cy + r * by - at.y) < layout.sizes.get(id)!.radius
    }))
}).length

const workspace = (names: number, memories: number): MapGraph => graphOf(
  Array.from({ length: memories }, (_, i) => fact(`m${i}`, [`Name ${i % names}`, ...(i % 4 === 0 ? [`Name ${(i * 7 + 3) % names}`] : [])])),
  Array.from({ length: Math.round(names * 1.2) }, (_, i) => edge(`e${i}`, `Name ${i % names}`, ['depends on', 'owned by', 'uses'][i % 3]!, `Name ${Math.floor(((i * 13) % names) / 3)}`)),
)

describe('Memory map graph', () => {
  it('holds only stored relations and mentions', () => {
    const graph = graphOf([fact('a', ['Atlas', 'Maya']), fact('b', ['Postgres'])], [edge('e', 'Atlas', 'owned_by', 'Maya')])
    expect(graph.links.map(link => [link.source, link.relation, link.target])).toEqual([
      ['ent:atlas', 'owned by', 'ent:maya'], ['a', undefined, 'ent:atlas'], ['b', undefined, 'ent:postgres'],
    ])
    expect(graph.relations).toEqual([{ name: 'owned by', count: 1 }])
    expect(graph.kindCounts.memory).toBe(2)
  })

  it('leaves ended relations out of the present and shows them at their time', () => {
    const graph = graphOf([fact('a', ['Atlas'], { recordedFrom: '2026-12-01T00:00:00Z', validFrom: '2026-12-01T00:00:00Z' })], [
      edge('old', 'Atlas', 'uses', 'MySQL', { invalidatedAt: '2026-12-15T00:00:00Z' }),
      edge('new', 'Atlas', 'uses', 'Postgres', { validFrom: '2026-12-15T00:00:00Z' }),
    ])
    const relations = (scope: MapScope): string[] =>
      viewOf(graph, scope).links.filter(link => link.relation !== undefined).map(link => link.id)
    expect(relations(everything)).toEqual(['new'])
    expect(relations({ ...everything, atMs: Date.parse('2026-12-05T00:00:00Z') })).toEqual(['old'])
  })

  it('folds memories into names until one is opened, and shows one neighbourhood', () => {
    const graph = graphOf([fact('a', ['Atlas']), fact('b', ['Maya'])], [edge('e', 'Atlas', 'owned by', 'Maya'), edge('f', 'Maya', 'uses', 'Figma')])
    const ids = (scope: MapScope): string[] => viewOf(graph, scope).nodes.map(node => node.id).sort()
    const folded = { ...everything, foldMemories: true }
    expect(ids(folded)).toEqual(['ent:atlas', 'ent:figma', 'ent:maya'])
    expect(ids({ ...folded, opened: new Set(['ent:atlas']) })).toEqual(['a', 'ent:atlas', 'ent:figma', 'ent:maya'])
    expect(ids({ ...folded, around: { id: 'ent:atlas', steps: 1 } })).toEqual(['a', 'ent:atlas', 'ent:maya'])
    expect(viewOf(graph, { ...everything, limit: 1, memoryLimit: 1 }).more).toBe(3)
  })
})

describe('Memory map layout', () => {
  it.each([[6, 9], [18, 30], [45, 60], [100, 0]])('keeps %i names and %i memories apart', (names, memories) => {
    const graph = workspace(names, memories)
    const layout = layoutMap(graph.nodes, graph.links)
    expect(collisions(layout)).toEqual([])
    expect(hidden(graph, layout)).toBeLessThanOrEqual(graph.links.length * 0.05)
    expect(layoutMap(graph.nodes, graph.links)).toEqual(layout)
  })

  it('draws no name wider than the space reserved for it', () => {
    const size = (title: string) => nodeSize({ kind: 'memory', title, degree: 0 })
    const long = size('Vendor 1042 renews the contract for the second warehouse in spring')
    expect(nameWidth(long)).toBe(long.labelWidth)
    const short = size('Launch')
    expect(short.labelHeight).toBeLessThan(long.labelHeight)
    expect(nameWidth(short)).toBeGreaterThanOrEqual(short.labelWidth)
    expect(nameWidth(short) - short.labelWidth).toBeLessThanOrEqual(12)
  })

  it('keeps known places when a circle is opened', () => {
    const graph = workspace(12, 12)
    const names = graph.nodes.filter(node => node.kind !== 'memory')
    const before = layoutMap(names, graph.links)
    const after = layoutMap(graph.nodes, graph.links, before)
    for (const node of names) expect(after.at.get(node.id)).toEqual(before.at.get(node.id))
    expect(collisions(after)).toEqual([])
  })

  it('writes relations only where they fit and drops colliding names when zoomed out', () => {
    const graph = workspace(18, 0)
    const layout = layoutMap(graph.nodes, graph.links)
    const lines = linesOf(graph.links, layout)
    expect(wordsThatFit(lines, layout).size).toBeGreaterThanOrEqual(lines.length / 2)
    expect(namesThatFit(graph.nodes, layout, 1).size).toBe(graph.nodes.length)
    expect(namesThatFit(graph.nodes, layout, 4).size).toBeLessThan(graph.nodes.length)
  })

  it('puts a name above its circle when another circle is below it, and leaves out a name without room', () => {
    const graph = graphOf([], [edge('e', 'Upper', 'uses', 'Lower'), edge('f', 'Lower', 'uses', 'Right')])
    const at = new Map([['ent:upper', { x: 0, y: 0 }], ['ent:lower', { x: 0, y: 70 }], ['ent:right', { x: 90, y: 40 }]])
    const sizes = new Map(graph.nodes.map(node => [node.id, { radius: 24, labelWidth: 40, labelHeight: 18 }]))
    const names = namesThatFit(graph.nodes, { at, sizes }, 1.4)
    expect(names.get('ent:upper')).toBe('above')
    expect(names.get('ent:lower')).toBe('below')
    expect(namesThatFit(graph.nodes, { at: new Map([...at, ['ent:right', { x: 0, y: -60 }]]), sizes }, 1.4).has('ent:upper')).toBe(false)
  })

  it('puts separate pairs around the main network, each at its own angle, and never in rows', () => {
    const main = Array.from({ length: 9 }, (_, at) => edge(`m${at}`, `Name ${at + 1}`, 'uses', `Name ${Math.floor(at / 3)}`))
    const pairs = Array.from({ length: 6 }, (_, at) => edge(`p${at}`, `Pair ${at}`, 'has', `Partner ${at}`))
    const graph = graphOf([], [...main, ...pairs])
    const layout = layoutMap(graph.nodes, graph.links)
    const place = (name: string) => layout.at.get(`ent:${name}`) ?? { x: Number.NaN, y: Number.NaN }
    const turns = pairs.map((_, at) => {
      const [a, b] = [place(`pair ${at}`), place(`partner ${at}`)]
      return Math.round((Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 360) % 360 / 15)
    })
    expect(new Set(turns).size).toBeGreaterThanOrEqual(5)
    const heads = pairs.map((_, at) => place(`pair ${at}`))
    for (const head of heads) expect(heads.filter(other => Math.abs(other.y - head.y) < 12).length).toBeLessThanOrEqual(2)
    const centre = place('name 0')
    expect(heads.some(head => head.y < centre.y) && heads.some(head => head.y > centre.y)).toBe(true)
    expect(heads.some(head => head.x < centre.x) && heads.some(head => head.x > centre.x)).toBe(true)
    const boxes = graph.nodes.map(node => nodeBox(layout, node.id)).filter((box): box is Box => box !== undefined)
    expect(boxes.flatMap((box, at) => boxes.slice(at + 1).filter(other =>
      box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom))).toHaveLength(0)
  })
})
