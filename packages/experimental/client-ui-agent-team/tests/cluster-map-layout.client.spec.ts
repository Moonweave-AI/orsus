import { describe, expect, it } from 'vitest'
import { layoutMap, mapPath } from '../src/client/cluster-map-layout.ts'
import type { ClusterMapEdge, ClusterMapNode } from '../src/client/cluster-types.ts'
import { en } from '../src/client/locales.ts'

const t = ((key: string, args: Record<string, unknown> = {}) =>
  (en as Record<string, string>)[key]!.replace(/\{(\w+)\}/gu, (_, name: string) => String(args[name]))) as never

const node = (id: string, state: ClusterMapNode['state']): ClusterMapNode => ({
  id, kind: id === 'root' ? 'mission' : 'step', column: 0, row: 0, x: 0, y: 0, height: 60, title: id, subtitle: '', state,
})
const edge = (fromId: string, toId: string): ClusterMapEdge => ({ id: `${fromId}->${toId}`, fromId, toId })
const nodes = [node('root', 'root'), node('a', 'done'), node('b', 'done'), node('c', 'waiting'), node('d', 'pending')]
const edges = [edge('root', 'a'), edge('root', 'b'), edge('root', 'c'), edge('a', 'd')]

describe('layoutMap', () => {
  it('folds the finished steps of a column into one card that opens', () => {
    const closed = layoutMap(nodes, edges, {}, new Set(), t)
    expect(closed.nodes.map(entry => entry.title)).toEqual(['root', 'c', '2 finished', 'd'])
    expect(closed.edges.map(line => line.id).toSorted()).toEqual(['fold:done:1->d', 'root->c', 'root->fold:done:1'])

    const open = layoutMap(nodes, edges, {}, new Set(['done:1']), t)
    expect(open.nodes.map(entry => entry.title)).toContain('Hide 2 finished')
    expect(open.nodes.map(entry => entry.id)).toEqual(expect.arrayContaining(['a', 'b']))
    expect(open.nodes.find(entry => entry.id === 'fold:done:1')?.column).toBe(1)
    expect(open.edges.some(line => line.toId === 'fold:done:1')).toBe(false)
  })

  it('folds the steps of a crowded column but never one that waits', () => {
    const many = [node('root', 'root'), node('ask', 'waiting'), ...Array.from({ length: 10 }, (_, index) => node(`p${index}`, 'pending'))]
    const map = layoutMap(many, many.slice(1).map(entry => edge('root', entry.id)), {}, new Set(), t)
    expect(map.nodes.map(entry => entry.title)).toContain('5 more')
    expect(map.nodes.map(entry => entry.id)).toContain('ask')
  })

  it('names the cards and lines on the way to and from a card', () => {
    expect([...mapPath('a', edges)].toSorted()).toEqual(['a', 'a->d', 'd', 'root', 'root->a'])
  })
})
