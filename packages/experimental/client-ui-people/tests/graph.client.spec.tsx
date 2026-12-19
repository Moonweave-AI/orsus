// @vitest-environment jsdom
/** Org graph: layout of the nodes, and the canvas interactions. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { buildGraph, settle, step } from '../src/client/graph-layout.ts'
import { GraphView } from '../src/client/Graph.tsx'
import { people, roles, t, teams } from './support.client.tsx'

afterEach(cleanup)

const active = people.filter(person => person.status !== 'retired')

describe('buildGraph and settle', () => {
  it('places the workspace, teams, roles, holders, owners, and loose people with their edges', () => {
    const graph = buildGraph('Acme', active, roles, teams, 'role:')
    const ids = graph.nodes.map(node => node.id)
    expect(ids).toEqual(expect.arrayContaining(['ws', 't:product', 'r:r-release', 'm:ming', 'm:scout', 'm:yuki', 'm:relay', 'm:jo']))
    expect(graph.nodes.find(node => node.id === 'r:r-release')).toMatchObject({ vacant: true, open: 'role:r-release' })
    expect(graph.nodes.find(node => node.id === 'm:relay')).toMatchObject({ unassigned: true, kind: 'agent' })
    expect(graph.edges.filter(edge => edge.kind === 'owns')).toHaveLength(2)
    expect(graph.edges.some(edge => edge.kind === 'loose')).toBe(true)
  })

  it('keeps a holder that is also an owner as one node, and skips an unknown owner', () => {
    const graph = buildGraph('Acme', active, roles, [{ ...teams[0]!, owner: 'ming' }, { ...teams[1]!, owner: 'ghost' }], 'role:')
    expect(graph.nodes.filter(node => node.id === 'm:ming')).toHaveLength(1)
    expect(graph.edges.filter(edge => edge.kind === 'owns')).toHaveLength(1)
  })

  it('keeps a member holding multiple roles as one node with both holder edges', () => {
    const firstHolder = roles[0]!.holder
    const multiRoles = [roles[0]!, { ...roles[1]!, id: brandString<EntityId>('r-second'), name: 'Deputy', ...(firstHolder === undefined ? {} : { holder: firstHolder }) }]
    const graph = buildGraph('Acme', active, multiRoles, teams, 'role:')
    const holderId = `m:${firstHolder}`
    expect(graph.nodes.filter(node => node.id === holderId)).toHaveLength(1)
    expect(graph.edges.filter(edge => edge.kind === 'holder' && edge.b === holderId)).toHaveLength(2)
  })

  it('settles to finite positions, separates overlapping nodes, and keeps pinned nodes in place', () => {
    const graph = buildGraph('Acme', active, roles, teams, 'role:')
    const stacked = graph.nodes.slice(1, 3)
    stacked.forEach((node) => { node.x = 0; node.y = 0 })
    stacked[1]!.x = 2
    settle(graph)
    expect(graph.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    expect(graph.nodes[0]).toMatchObject({ x: 0, y: 0 })
    const a = { ...graph.nodes[1]!, x: 0, y: 0, vx: 0, vy: 0 }
    const b = { ...graph.nodes[2]!, x: 0, y: 1, vx: 0, vy: 0 }
    step([a, b], [{ a: a.id, b: 'missing', len: 10, k: 0.1, kind: 'role' }], 1)
    expect(b.y).toBeGreaterThan(a.y)
  })
  it('handles CJK labels, a single unassigned person, and zero-x-delta overlap separation', () => {
    const solo = active.filter(person => person.id !== 'jo').map(person => person.id === 'relay' ? { ...person, name: '研发助手' } : person)
    const graph = buildGraph('Acme', solo, roles, teams, 'role:')
    expect(graph.nodes.find(node => node.id === 'm:relay')?.w).toBeGreaterThan(50)
    const n1 = { id: 'a', kind: 'person' as const, x: 0, y: 0, vx: 0, vy: 0, w: 10, h: 60, pin: false, label: 'A', open: 'a' }
    const n2 = { id: 'b', kind: 'person' as const, x: 0, y: 0, vx: 0, vy: 0, w: 10, h: 60, pin: false, label: 'B', open: 'b' }
    step([n1, n2], [], 0)
    expect(n2.x).toBeGreaterThan(n1.x)
  })
})

describe('GraphView', () => {
  let resizeCb: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined
  beforeEach(() => {
    resizeCb = undefined
    Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
    vi.stubGlobal('ResizeObserver', class { constructor(private readonly cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {} observe(target: Element) { if (target.getAttribute('role') === 'group') resizeCb = this.cb; this.cb([{ contentRect: { width: 900, height: 600 } }]) } disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const view = (extra: Partial<Parameters<typeof GraphView>[0]> = {}) => render(
    <GraphView t={t} workspace="Acme" people={active} roles={roles} teams={teams} selected={undefined} onOpen={vi.fn()} dim={() => false} {...extra} />,
  )

  it('opens a node on click or Enter, but not the root or a team, and highlights the selection', () => {
    const onOpen = vi.fn()
    view({ onOpen, selected: 'scout' })
    const scout = screen.getByRole('button', { name: 'Scout' })
    expect(scout.getAttribute('data-sel')).toBe('true')
    fireEvent.pointerDown(scout, { pointerId: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerUp(scout)
    expect(onOpen).toHaveBeenCalledWith('scout')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Release captain' }), { key: 'Enter' })
    expect(onOpen).toHaveBeenLastCalledWith('role:r-release')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Product' }), { key: 'Enter' })
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Product' }), { pointerId: 1 })
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Product' }))
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('drags a node without opening it, and dims neighbours of the hovered node', async () => {
    const onOpen = vi.fn()
    view({ onOpen, dim: node => node.id === 'm:jo' })
    const ming = screen.getByRole('button', { name: 'Ming' })
    fireEvent.pointerDown(ming, { pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(ming, { pointerId: 1, clientX: 11, clientY: 11 })
    fireEvent.pointerMove(ming, { pointerId: 1, clientX: 80, clientY: 60 })
    fireEvent.pointerUp(ming)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.pointerMove(screen.getByRole('button', { name: 'Scout' }), { pointerId: 2 })
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Scout' }))
    expect(screen.getByRole('button', { name: 'Ming' }).getAttribute('data-dim')).toBe('true')
    expect(screen.getByRole('button', { name: 'Jo' }).getAttribute('data-dim')).toBe('true')
    fireEvent.pointerLeave(screen.getByRole('button', { name: 'Scout' }))
    fireEvent.focus(screen.getByRole('button', { name: 'Scout' }))
    fireEvent.blur(screen.getByRole('button', { name: 'Scout' }))
  })

  it('pans, wheel-zooms, zooms by buttons, and fits to the view', () => {
    view()
    const canvas = screen.getByRole('group', { name: 'Org relationship graph' })
    const world = canvas.firstElementChild as HTMLElement
    const before = world.style.transform
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 40, clientY: 30 })
    fireEvent.pointerUp(canvas)
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 90, clientY: 90 })
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 2 })
    expect(world.style.transform).not.toBe(before)
    fireEvent.wheel(canvas, { deltaY: -120, clientX: 100, clientY: 100 })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }))
    expect(screen.getByText('2 roles', { exact: false })).toBeTruthy()
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Product' }))
    fireEvent.pointerLeave(screen.getByRole('button', { name: 'Product' }))
    act(() => { resizeCb?.([]) })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    act(() => { resizeCb?.([{ contentRect: { width: 800, height: 500 } }]) })
    cleanup()
    view({ people: [], roles: [], teams: [] })
    expect(screen.getByRole('button', { name: 'Acme' })).toBeTruthy()
  })
})
