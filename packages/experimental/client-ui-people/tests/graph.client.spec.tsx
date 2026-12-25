// @vitest-environment jsdom
/** Org graph: deterministic `layeredGraph` tree layout, fold cards, lineage path focus, and canvas navigation. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { buildGraph, teamHighlight, GRAPH_FOLD_LIMIT, type Graph } from '../src/client/graph-layout.ts'
import { fitGraphViewport, GraphView } from '../src/client/Graph.tsx'
import { people, roles, t, teams } from './support.client.tsx'

afterEach(cleanup)

const active = people.filter(person => person.status !== 'retired')
const words = {
  formatMore: (count: number) => `+${count} more`,
  formatTeamCount: (count: number) => `${count} teams`,
  formatRoleCount: (count: number) => `${count} roles`,
  formatMemberCount: (count: number) => `${count} people`,
  foldHint: 'Show',
  vacantLabel: 'Open role',
  unassignedLabel: 'No team',
  noRoleLabel: 'No role',
}

/** No card covers another, every parent stands centred, and lines between rows keep their order. */
function expectTidy(graph: Graph): void {
  for (const [index, a] of graph.nodes.entries()) {
    for (const b of graph.nodes.slice(index + 1)) {
      expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} over ${b.id}`).toBe(true)
    }
  }
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  const tree = graph.edges.map(edge => ({ from: byId.get(edge.from)!, to: byId.get(edge.to)! })).filter(edge => !edge.to.stacked)
  for (const { from } of tree) {
    const under = tree.filter(edge => edge.from === from).map(edge => edge.to.x)
    expect(from.x).toBe((Math.min(...under) + Math.max(...under)) / 2)
  }
  for (const a of tree) {
    for (const b of tree) {
      if (a.from.y === b.from.y && a.from.x < b.from.x) expect(a.to.x).toBeLessThan(b.to.x)
    }
  }
}

describe('buildGraph and layered tree helpers', () => {
  it('puts the workspace, leads and teams in rows and stacks the cards of each team under it', () => {
    const graph = buildGraph('Acme', active, roles, teams, words)
    const byId = new Map(graph.nodes.map(node => [node.id, node]))
    expectTidy(graph)
    expect(byId.get('r:r-release')).toMatchObject({ vacant: true, stacked: true, subtitle: 'Open role', open: 'role:r-release' })
    expect(byId.get('r:r-design')).toMatchObject({ kind: 'person', label: 'Ming', open: 'ming' })
    expect(byId.get('m:relay')).toMatchObject({ team: 'loose', kind: 'agent', stacked: true })
    expect(byId.get('loose')).toMatchObject({ label: 'No team', open: '' })
    expect(byId.get('t:product')!.y).toBe(byId.get('t:growth')!.y)
    expect(byId.get('r:r-design')!.x).toBeGreaterThan(byId.get('t:product')!.x)
    expect(graph.edges.some(edge => edge.from === 'm:yuki' && edge.to === 't:product')).toBe(true)
  })

  it('keeps one card per role when one member holds two, and skips an unknown lead', () => {
    const holder = roles[0]!.holder
    const twice = [
      roles[0]!,
      { ...roles[1]!, id: brandString<EntityId>('r-second'), name: 'Deputy', ...(holder === undefined ? {} : { holder }) },
    ]
    const graph = buildGraph('Acme', active, twice, [{ ...teams[0]!, owner: 'ghost' }, teams[1]!], words)
    expect(graph.nodes.filter(node => node.personId === holder)).toHaveLength(2)
    expect(graph.edges.some(edge => edge.from === 'ws' && edge.to === 't:product')).toBe(true)
    expectTidy(graph)
  })

  it('folds a stack of more than six cards and unfolds the named one', () => {
    const manyRoles = Array.from({ length: GRAPH_FOLD_LIMIT + 3 }, (_, idx) => ({
      rev: 1,
      id: brandString<EntityId>(`r-${idx}`),
      name: `Role ${idx}`,
      team: 'product',
      desc: '',
    }))
    const folded = buildGraph('Acme', active, manyRoles, [teams[0]!], words)
    expect(folded.nodes.find(node => node.foldKey === 'team:product')).toMatchObject({ label: '+4 more', subtitle: 'Show' })
    expect(folded.nodes.filter(node => node.kind === 'role')).toHaveLength(GRAPH_FOLD_LIMIT - 1)
    const unfolded = buildGraph('Acme', active, manyRoles, [teams[0]!], { ...words, expandedFolds: new Set(['team:product']) })
    expect(unfolded.nodes.filter(node => node.kind === 'role')).toHaveLength(manyRoles.length)
    expectTidy(unfolded)
  })

  it('lights one team with its lead, and fits a wide tree on the stage', () => {
    const graph = buildGraph('Acme', active, roles, teams, words)
    const lit = teamHighlight('r:r-design', graph)!
    expect(['ws', 'm:yuki', 't:product', 'r:r-design', 'r:r-release'].every(id => lit.has(id))).toBe(true)
    expect(lit.has('t:growth')).toBe(false)
    expect(teamHighlight('ws', graph)).toBeNull()
    expect(fitGraphViewport(400, 300, 900, 600).k).toBeLessThanOrEqual(1)
    const wide = fitGraphViewport(3000, 300, 900, 600)
    expect(3000 * wide.k + wide.x * 2).toBeLessThan(901)
  })
})

describe('GraphView', () => {
  let resizeCb: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined
  beforeEach(() => {
    resizeCb = undefined
    Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
      observe(target: Element) {
        if (target.getAttribute('role') === 'group') resizeCb = this.cb
        this.cb([{ contentRect: { width: 3000, height: 800 } }])
      }
      disconnect() {}
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const view = (extra: Partial<Parameters<typeof GraphView>[0]> = {}) => render(
    <GraphView
      t={t}
      workspace="Acme"
      people={active}
      roles={roles}
      teams={teams}
      selected={undefined}
      face={() => null}
      onOpen={vi.fn()}
      dim={() => false}
      {...extra}
    />,
  )

  it('lights a team on click, opens on double click or Enter, and clears the light on the background', () => {
    const onOpen = vi.fn()
    view({ onOpen, selected: 'scout' })
    const scout = screen.getByRole('button', { name: 'Scout' })
    const ming = screen.getByRole('button', { name: 'Ming' })
    expect(scout.getAttribute('data-sel')).toBe('true')
    expect(ming.getAttribute('data-dim')).toBe('true')
    fireEvent.click(ming)
    expect(ming.getAttribute('data-dim')).toBeNull()
    expect(scout.getAttribute('data-dim')).toBe('true')
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.doubleClick(scout)
    expect(onOpen).toHaveBeenLastCalledWith('scout')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Release captain' }), { key: 'Enter' })
    expect(onOpen).toHaveBeenLastCalledWith('role:r-release')
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Product' }))
    expect(onOpen).toHaveBeenLastCalledWith('team:product')
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Acme' }))
    expect(onOpen).toHaveBeenCalledTimes(3)
    fireEvent.keyDown(screen.getByRole('group', { name: 'Org relationship graph' }), { key: 'Escape' })
    expect(ming.getAttribute('data-dim')).toBe('true')
  })

  it('expands folded +N more cards in place and navigates between tiers and siblings with arrow keys', () => {
    const manyRoles = Array.from({ length: GRAPH_FOLD_LIMIT + 2 }, (_, idx) => ({
      rev: 1,
      id: brandString<EntityId>(`r-${idx}`),
      name: `Role ${idx}`,
      team: 'product',
      desc: '',
    }))
    view({ roles: manyRoles, teams: [teams[0]!] })
    const foldBtn = screen.getByRole('button', { name: '+3 more' })
    fireEvent.click(foldBtn)
    expect(screen.queryByRole('button', { name: '+3 more' })).toBeNull()
    expect(screen.getByRole('button', { name: `Role ${GRAPH_FOLD_LIMIT + 1}` })).toBeTruthy()

    const canvas = screen.getByRole('group', { name: 'Org relationship graph' })
    const yuki = screen.getByRole('button', { name: 'Yuki Lin' })
    yuki.focus()
    fireEvent.keyDown(canvas, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Product' }))
    fireEvent.keyDown(canvas, { key: 'ArrowDown' })
    const first = document.activeElement
    fireEvent.keyDown(canvas, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(first)
    fireEvent.keyDown(canvas, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(canvas, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Product' }))
    fireEvent.keyDown(canvas, { key: 'ArrowRight' })
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Product' }))
  })

  it('pans, wheel-zooms, zooms by buttons and shortcuts, and shows an empty state when no teams or people exist', () => {
    const onCreateAgent = vi.fn()
    view()
    const canvas = screen.getByRole('group', { name: 'Org relationship graph' })
    const world = canvas.firstElementChild as HTMLElement
    const before = world.style.transform
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 40, clientY: 30 })
    fireEvent.pointerUp(canvas)
    expect(world.style.transform).not.toBe(before)
    fireEvent.wheel(canvas, { deltaY: -120, clientX: 100, clientY: 100 })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }))
    fireEvent.keyDown(canvas, { key: '+' })
    fireEvent.keyDown(canvas, { key: '-' })
    fireEvent.keyDown(canvas, { key: '0' })
    const pressed = world.style.transform
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Zoom in' }), { pointerId: 2, button: 0, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 40, clientY: 30 })
    expect(world.style.transform).toBe(pressed)
    act(() => { resizeCb?.([{ contentRect: { width: 800, height: 500 } }]) })
    cleanup()

    view({ people: [], roles: [], teams: [], onCreateAgent })
    expect(screen.getByText('No teams or agents yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New agent' }))
    expect(onCreateAgent).toHaveBeenCalledOnce()
  })
})
