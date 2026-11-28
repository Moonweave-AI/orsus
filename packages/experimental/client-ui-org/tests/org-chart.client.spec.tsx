// @vitest-environment jsdom
/** The chart nests teams, roles, and holders; its legend lists present kinds; owners show an escalation strip. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { buildOrgGraph } from '../src/page/graph-model.ts'
import { en } from '../src/page/locales.ts'
import { buildOrgModel, type OrgFilter } from '../src/page/model.ts'
import { OrgChart, buildBranches } from '../src/page/OrgChart.tsx'
import { OrgLegend } from '../src/page/OrgLegend.tsx'
import { chart, members, roster } from './org.fixture.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const all: OrgFilter = { search: '', teamId: '', kind: 'all' }

function draw(rows = roster, filter: OrgFilter = all, onOpen = vi.fn()) {
  const model = buildOrgModel(chart, rows, members)
  const graph = buildOrgGraph(model, filter, 'Studio')
  render(<OrgChart model={model} graph={graph} onOpen={onOpen} t={t} />)
  return { graph, onOpen }
}

describe('organization chart', () => {
  it('nests sub-teams, roles, and holders, and hangs people without a role from the Space', () => {
    const { graph } = draw()
    const branches = buildBranches(graph)
    expect(branches.map(branch => branch.node.label)).toEqual(['Product', 'Grace', 'Drifter'])
    const product = branches[0]!
    expect(product.children.map(child => child.node.label)).toEqual(['Lead', 'Reviewer', 'Research'])
    expect(product.children[2]!.children[0]!.children.map(child => child.node.label)).toEqual(['Analyst'])
    expect(screen.getByRole('button', { name: 'Vacant role: Reviewer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Unassigned agent: Drifter' })).toBeTruthy()
  })

  it('lists only the kinds present, with counts', () => {
    const graph = buildOrgGraph(buildOrgModel(chart, roster, members), { ...all, kind: 'team' }, 'Studio')
    render(<OrgLegend graph={graph} t={t} />)
    const legend = screen.getByRole('list', { name: en['graph.legend'] })
    expect(within(legend).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      `${en['graph.kind.space']} 1`, `${en['graph.kind.team']} 2`,
    ])
  })

  it('opens a card, and moves focus with the arrow keys through the tree', () => {
    const { onOpen } = draw()
    const product = screen.getByRole('button', { name: 'Team: Product' })
    fireEvent.click(product)
    expect(onOpen).toHaveBeenCalledWith({ type: 'team', id: 'product' })
    product.focus()
    fireEvent.keyDown(product, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Role: Lead' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(product)
    fireEvent.keyDown(product, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Role: Lead' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unassigned agent: Drifter' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(product)
    fireEvent.keyDown(document.activeElement!, { key: 'x' })
    expect(document.activeElement).toBe(product)
    // Keys outside a card do nothing.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(screen.getByRole('group', { name: en['chart.label'] }), { key: 'ArrowDown' })
  })

  it('shows an escalation strip on the owner whose teams hold an agent that needs attention', () => {
    const paused = { ...roster, agents: roster.agents.map(agent => agent.residentId === 'res-1' ? { ...agent, paused: true } : agent) }
    const { onOpen } = draw(paused)
    const strip = screen.getByRole('status')
    expect(strip.textContent).toContain(en['chart.attention'].replace('{count}', '1'))
    fireEvent.click(within(strip).getByRole('button', { name: en['chart.review'] }))
    expect(onOpen).toHaveBeenCalledWith({ type: 'agent', id: 'res-1' })
    expect(screen.getByRole('img', { name: `Analyst (${en['ring.waiting']})` })).toBeTruthy()
  })

  it('shows no strip when every agent is active, and marks refused and unfinished agents', () => {
    draw()
    expect(screen.queryByRole('status')).toBeNull()
    cleanup()
    const mixed = { ...roster, agents: roster.agents.map(agent =>
      agent.residentId === 'res-1' ? { ...agent, frozen: true } : agent.residentId === 'res-2' ? { ...agent, status: 'archiving' as const } : agent) }
    draw(mixed)
    expect(screen.getByRole('img', { name: `Analyst (${en['ring.blocked']})` })).toBeTruthy()
    expect(screen.getByRole('img', { name: `Drifter (${en['ring.working']})` })).toBeTruthy()
  })

  it('says nothing matches when only the Space remains', () => {
    draw(roster, { ...all, search: 'zzz' })
    expect(screen.getByText(en['graph.empty'])).toBeTruthy()
  })
})
