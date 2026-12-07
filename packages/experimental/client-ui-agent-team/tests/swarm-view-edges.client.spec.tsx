// @vitest-environment jsdom
/** Org chart cards, graph edges, memory stage measurement, overlap dimming, and agent-less human gate lanes. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { en as commonEn } from '@moonweaveai/cantilune-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import type { OrgSnapshot } from '../src/client/org-swarm-store.ts'
import { synthesizeCrossSurfaceSwarmData, type SwarmViewModel } from '../src/client/swarm-data.ts'
import { SwarmWorkbench } from '../src/client/SwarmWorkbench.tsx'
import { AgentGraphView, AgentOrgChartView } from '../src/client/views/TopologyCrewViews.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en, commonEn)

const org: OrgSnapshot = {
  connected: true,
  people: [
    { id: 'h-lead', kind: 'human', name: 'Mina Owner', status: 'active', title: 'Product owner' },
    { id: 'h-free', kind: 'human', name: 'Sam Freelance', status: 'active' },
    {
      id: 'nova', kind: 'agent', name: 'Nova', status: 'active', roleId: 'role-eng', model: 'claude-sonnet-4',
      perms: { '@moonweaveai/cantilune-tool-fs': 'write', '@moonweaveai/cantilune-tool-web': 'read' },
    },
    { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', model: 'gemini-2.5-pro', perms: { '@moonweaveai/cantilune-tool-fs': 'read' } },
  ],
  teams: [{ id: 'team-core', name: 'Core Platform', purpose: 'Delivery', owner: 'h-lead' }],
  roles: [
    { id: 'role-eng', name: 'Lead Engineer', team: 'team-core', desc: 'Delivery', holder: 'nova' },
    { id: 'role-pm', name: 'Product Lead', team: 'team-core', desc: 'Scope', holder: 'h-lead' },
  ],
  workSessions: [],
  groups: [{
    id: 'grp-edges',
    name: 'Edge group',
    kind: 'group',
    members: ['h-lead', 'h-free', 'nova', 'atlas'],
    lead: 'atlas',
    activeWave: {
      waveId: 'wave-edges',
      status: 'running',
      steps: [
        { stepId: 'st-atlas', assigneeId: 'atlas', assigneeKind: 'agent', status: 'running' },
        { stepId: 'st-nova', assigneeId: 'nova', assigneeKind: 'agent', status: 'running' },
        { stepId: 'st-lead', assigneeId: 'h-lead', assigneeKind: 'human', status: 'ok' },
        { stepId: 'st-free', assigneeId: 'h-free', assigneeKind: 'human', status: 'input-required', humanPrompt: 'Sign off the scope?' },
      ],
    },
  }],
}

function groupModel(): SwarmViewModel {
  const entry = synthesizeCrossSurfaceSwarmData(org).find(item => item.sourceKind === 'group' && item.sourceId === 'grp-edges')
  if (entry === undefined) throw new Error('group entry missing')
  return entry.model
}

function cardOf(name: string): HTMLElement {
  for (const element of screen.getAllByText(name)) {
    const card = element.closest<HTMLElement>('[role="button"]')
    if (card !== null) return card
  }
  throw new Error(`no card for ${name}`)
}

describe('Org chart agent cards', () => {
  it('ignores activation without an opener and activates the opened agent by click, Enter and Space', () => {
    const model = groupModel()
    const bare = render(<AgentOrgChartView model={model} t={t} />)
    const bareCard = cardOf('Sam Freelance')
    fireEvent.click(bareCard)
    fireEvent.keyDown(bareCard, { key: 'Enter' })
    bare.unmount()

    const onOpenAgent = vi.fn()
    render(<AgentOrgChartView model={model} t={t} onOpenAgent={onOpenAgent} />)
    const card = cardOf('Sam Freelance')
    fireEvent.click(card)
    fireEvent.keyDown(card, { key: 'Enter' })
    fireEvent.keyDown(card, { key: ' ' })
    fireEvent.keyDown(card, { key: 'Tab' })
    expect(onOpenAgent).toHaveBeenCalledTimes(3)
    expect(onOpenAgent).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Sam Freelance' }))
  })

  it('labels human members of a team and unassigned humans with the human role', () => {
    render(<AgentOrgChartView model={groupModel()} t={t} />)
    expect(screen.getByText('Product Lead')).toBeTruthy()
    expect(screen.getByText(en['org.unassigned'])).toBeTruthy()
    expect(screen.getAllByText(t('actor.humanRole')).length).toBeGreaterThan(0)
  })

  it('does not open agents of a preview model', () => {
    const onOpenAgent = vi.fn()
    render(<AgentOrgChartView model={{ ...groupModel(), isPreview: true }} t={t} onOpenAgent={onOpenAgent} />)
    fireEvent.click(cardOf('Sam Freelance'))
    expect(onOpenAgent).not.toHaveBeenCalled()
  })
})

describe('Agent graph edges', () => {
  it('draws curves from owners to the lead, the lead to agents, and agents to their tools', () => {
    const model = groupModel()
    const lead = model.agents.find(agent => agent.role === 'lead')!
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const node = this.getAttribute('data-graph-node')
      const tool = this.hasAttribute('data-graph-tool')
      const box = (top: number, left: number) => (
        { left, right: left + 100, top, bottom: top + 30, width: 100, height: 30, x: left, y: top, toJSON: () => ({}) }
      )
      if (node?.startsWith('owner:') === true) return box(10, 300)
      if (node === `agent:${lead.id}`) return box(100, 300)
      if (node?.startsWith('agent:') === true) return box(200, 100 + (node.length % 5) * 120)
      if (tool) return box(320, 100 + (this.getAttribute('data-graph-tool')?.length ?? 0) * 20)
      return { left: 0, right: 800, top: 0, bottom: 400, width: 800, height: 400, x: 0, y: 0, toJSON: () => ({}) }
    })
    const view = render(<AgentGraphView model={model} t={t} />)
    const paths = [...view.container.querySelectorAll('svg path')]
    expect(paths.length).toBeGreaterThanOrEqual(model.agents.length)
    expect(paths.every(path => path.getAttribute('d')?.startsWith('M') === true)).toBe(true)
  })
})

describe('Memory graph and overlap map stages', () => {
  it('measures the memory stage once when ResizeObserver is unavailable', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const measured = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    const view = render(<SwarmWorkbench model={groupModel()} t={t} initialView="memory" />)
    expect(view.container.querySelector('[data-swarm-view="memory"]')).not.toBeNull()
    expect(measured).toHaveBeenCalled()
  })

  it('dims agents that own none of the displayed scopes', () => {
    const model = groupModel()
    const [first, second] = model.agents
    const scoped: SwarmViewModel = {
      ...model,
      scopeMatrix: [{ scope: 'packages/api', owners: [first!.displayName], taskIds: [], conflict: false }],
    }
    const view = render(<SwarmWorkbench model={scoped} t={t} initialView="overlap" />)
    const involved = [...view.container.querySelectorAll('[data-overlap-involved="true"]')]
    const dimmed = [...view.container.querySelectorAll('[data-overlap-involved="false"]')]
    expect(involved).toHaveLength(1)
    expect(dimmed.length).toBeGreaterThan(0)
    expect(second).toBeDefined()
  })
})

describe('Human gate lane without spans', () => {
  it('shows the prompt and confirmation controls for a gated human who has no spans yet', () => {
    const model = groupModel()
    const gated = model.agents.find(agent => agent.waitingHumanGate !== undefined)!
    const withoutSpans: SwarmViewModel = {
      ...model,
      spans: model.spans.filter(span => span.agentId !== gated.id && span.agentName !== gated.displayName),
    }
    const view = render(<SwarmWorkbench model={withoutSpans} t={t} initialView="lanes" />)
    const gateBlock = view.container.querySelector('[data-human-gate="true"]')
    expect(gateBlock?.textContent).toContain('Sign off the scope?')
    expect(gateBlock?.querySelector('[data-human-gate-pill="true"]')).not.toBeNull()
  })
})
