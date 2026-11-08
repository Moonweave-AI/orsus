/** A real ECharts SVG render exercises the native force solver across several project phases. */
import { expect, it } from 'vitest'
import { init } from 'echarts'
import { projectForceOption } from '../src/client/project-force-graph.ts'
import type { ProjectMapNode } from '../src/client/project-map.ts'
import { en } from '../src/client/locales.ts'

it('renders a multi-phase network with ECharts force simulation and no authored positions', () => {
  const nodes: ProjectMapNode[] = Array.from({ length: 15 }, (_, index) => ({
    id: `task:${index}`, taskId: `task:${index}`, kind: 'task', title: `Research ${index + 1}`,
    phaseId: `phase:${Math.floor(index / 5)}`, phaseTitle: `Phase ${Math.floor(index / 5) + 1}`, tone: Math.floor(index / 5),
    completion: index < 5 ? 1 : index < 10 ? 0.5 : 0, state: index < 5 ? 'done' : index < 10 ? 'running' : 'draft',
    stage: Math.floor(index / 5), cycle: false, attention: false, acceptance: [], acceptanceBasis: null, acceptanceRecordedAt: null,
    startedAt: null, activityAt: null, finishedAt: null, dueAt: null,
  }))
  nodes.push({ ...nodes[0]!, id: 'milestone:release', taskId: null, kind: 'milestone', state: 'awaiting_acceptance',
    title: 'Release evidence', tone: 2, completion: 0.5 })
  const edges = nodes.slice(1).map((node, index) => ({ id: `edge:${index}`, source: nodes[Math.floor(index / 2)]!.id,
    target: node.id, kind: 'dependency' as const }))
  const chart = init(null, undefined, { renderer: 'svg', ssr: true, width: 900, height: 520 })
  try {
    chart.setOption(projectForceOption({ nodes, edges, unavailable: 0, stages: 3, dates: null }, {
      foreground: '#18212d', secondary: '#6b7280', background: '#ffffff', border: '#d1d5db', accent: '#7c3aed', warning: '#f59e0b',
      phases: ['#7c3aed', '#059669', '#f59e0b'], fontFamily: 'sans-serif',
    }, true, key => en[key]))
    const svg = chart.renderToSVGString()
    expect(svg).toContain('<svg')
    expect(svg).toContain('Research')
    expect(svg).not.toMatch(/NaN|Infinity/)
    expect(svg.match(/<path /g)?.length).toBeGreaterThanOrEqual(nodes.length + edges.length)
  } finally { chart.dispose() }
})
