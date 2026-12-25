/** A real ECharts SVG render exercises both deterministic layered step maps and settled free networks. */
import { expect, it } from 'vitest'
import { init } from 'echarts'
import { projectForceOption, type ProjectForceModel } from '../src/client/project-force-graph.ts'
import type { ProjectMapNode } from '../src/client/project-map.ts'
import { en } from '../src/client/locales.ts'

const palette = {
  foreground: '#18212d',
  secondary: '#6b7280',
  background: '#ffffff',
  border: '#d1d5db',
  accent: '#7c3aed',
  warning: '#f59e0b',
  phases: ['#7c3aed', '#059669', '#f59e0b'],
  fontFamily: 'sans-serif',
}

it('renders both a layered multi-phase dependency map and a settled free network to valid ECharts SVG', () => {
  const nodes: ProjectMapNode[] = Array.from({ length: 12 }, (_, index) => ({
    id: `task:${String(index)}`,
    taskId: `task:${String(index)}`,
    kind: 'task',
    title: `Research ${String(index + 1)}`,
    phaseId: `phase:${String(Math.floor(index / 4))}`,
    phaseTitle: `Phase ${String(Math.floor(index / 4) + 1)}`,
    tone: Math.floor(index / 4),
    completion: index < 1 ? 1 : index < 8 ? 0.5 : 0,
    state: index < 1 ? 'done' : index < 8 ? 'running' : 'draft',
    stage: Math.floor(index / 4),
    cycle: false,
    attention: false,
    acceptance: [],
    acceptanceBasis: null,
    acceptanceRecordedAt: null,
    startedAt: null,
    activityAt: null,
    finishedAt: null,
    dueAt: null,
  }))
  const first = nodes[0]
  if (first === undefined) throw new Error('Expected initial node')
  nodes.push({
    ...first,
    id: 'milestone:release',
    taskId: null,
    kind: 'milestone',
    state: 'awaiting_acceptance',
    title: 'Release evidence',
    tone: 2,
    completion: 0.5,
  })
  const edges = nodes.slice(1).map((node, index) => ({
    id: `edge:${String(index)}`,
    source: nodes[Math.floor(index / 2)]?.id ?? first.id,
    target: node.id,
    kind: 'dependency' as const,
  }))

  const chart = init(null, undefined, { renderer: 'svg', ssr: true, width: 900, height: 520 })
  try {
    chart.setOption(projectForceOption({ nodes, edges, unavailable: 0, stages: 3, dates: null }, palette, true, key => en[key]))
    const layeredSvg = chart.renderToSVGString()
    expect(layeredSvg).toContain('<svg')
    expect(layeredSvg).toContain('Research')
    expect(layeredSvg).not.toMatch(/NaN|Infinity/)

    const free: ProjectForceModel = {
      nodes: nodes.map(n => ({
        id: n.id,
        title: n.title,
        kind: n.kind,
        tone: n.tone,
        completion: n.completion,
        attention: n.attention,
        cycle: n.cycle,
        description: n.title,
      })),
      edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target, kind: e.kind })),
    }
    chart.setOption(projectForceOption(free, palette, true, key => en[key]), true)
    const forceSvg = chart.renderToSVGString()
    expect(forceSvg).toContain('<svg')
    expect(forceSvg).toContain('Research')
    expect(forceSvg).not.toMatch(/NaN|Infinity/)
  } finally {
    chart.dispose()
  }
})
