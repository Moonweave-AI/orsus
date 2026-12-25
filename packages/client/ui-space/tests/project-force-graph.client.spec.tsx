/** Step dependency maps use deterministic layered columns; free networks settle without swinging. */
import { expect, it } from 'vitest'
import { projectForceOption, type ProjectForceModel, type ProjectForcePalette } from '../src/client/project-force-graph.ts'
import type { ProjectMap, ProjectMapNode } from '../src/client/project-map.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const palette: ProjectForcePalette = {
  foreground: '#18212d',
  secondary: '#6b7280',
  background: '#ffffff',
  border: '#d1d5db',
  accent: '#7c3aed',
  warning: '#f59e0b',
  phases: ['#7c3aed', '#059669'],
  fontFamily: 'sans-serif',
}

function node(id: string, fields: Partial<ProjectMapNode> = {}): ProjectMapNode {
  return {
    id,
    taskId: id,
    title: id,
    phaseId: null,
    phaseTitle: null,
    tone: -1,
    completion: 0,
    stage: 0,
    cycle: false,
    attention: false,
    acceptance: [],
    acceptanceBasis: null,
    acceptanceRecordedAt: null,
    startedAt: null,
    activityAt: null,
    finishedAt: null,
    dueAt: null,
    ...fields,
    kind: 'task',
    state: 'draft',
  }
}

function stepModel(): ProjectMap {
  return {
    nodes: [
      node('a', { tone: 0, stage: 0 }),
      { ...node('b'), kind: 'milestone', state: 'accepted', tone: 1, completion: 1, stage: 1, taskId: null },
    ],
    edges: [{ id: 'a-b', source: 'a', target: 'b', kind: 'milestone' }],
    unavailable: 0,
    stages: 2,
    dates: null,
  }
}

function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}

it('lays out step and dependency maps in deterministic left-to-right columns without force oscillation', () => {
  const option = projectForceOption(stepModel(), palette, false, t)
  const [graph] = option.series
  expect(graph).toMatchObject({
    type: 'graph',
    layout: 'none',
    roam: true,
    draggable: false,
    animation: false,
    labelLayout: { hideOverlap: true },
    emphasis: { focus: 'adjacency' },
    blur: { itemStyle: { opacity: 0.35 }, lineStyle: { opacity: 0.35 } },
  })
  const first = graph?.data?.[0] as { x?: number; y?: number } | undefined
  const second = graph?.data?.[1] as { x?: number; y?: number } | undefined
  expect(typeof first?.x).toBe('number')
  expect(typeof second?.x).toBe('number')
  expect((second?.x ?? 0) > (first?.x ?? 0)).toBe(true)
  expect(graph?.data?.[0]).toMatchObject({ id: 'a', symbol: 'roundRect', itemStyle: { color: palette.phases[0], opacity: 0.45 } })
  expect(graph?.data?.[1]).toMatchObject({ id: 'b', symbol: 'diamond', itemStyle: { color: palette.phases[1], opacity: 1 } })
  expect(graph?.edges?.[0]).toMatchObject({
    lineStyle: { color: palette.border, width: 1.25 },
    emphasis: { lineStyle: { color: palette.accent } },
  })
  expect(option.tooltip).toMatchObject({ renderMode: 'richText', confine: true })
})

it('settles free networks without open-time swinging, caps default labels, and groups large networks by kind', () => {
  const free: ProjectForceModel = {
    nodes: Array.from({ length: 16 }, (_, i) => ({
      id: `n:${String(i)}`,
      title: `Node ${String(i)}`,
      kind: i % 2 === 0 ? 'task' : 'milestone',
      tone: i % 2,
      completion: 0,
      attention: false,
      cycle: false,
      description: `Node ${String(i)}`,
    })),
    edges: [{ id: 'e:0', source: 'n:0', target: 'n:1', kind: 'DEPENDS_ON', label: 'Depends on' }],
  }
  const option = projectForceOption(free, palette, false, t, new Set(['n:9']), true)
  const [graph] = option.series
  expect(graph).toMatchObject({
    type: 'graph',
    layout: 'force',
    roam: true,
    draggable: true,
    force: { layoutAnimation: false },
    labelLayout: { hideOverlap: true },
    blur: { itemStyle: { opacity: 0.35 }, lineStyle: { opacity: 0.35 } },
  })
  const shown = (graph?.data ?? []).filter(item => (item as { label?: { show?: boolean } }).label?.show === true)
  expect(shown).toHaveLength(13)
  expect(graph?.edges?.[0]).toMatchObject({ lineStyle: { color: palette.border, width: 1.25 } })

  const huge: ProjectForceModel = {
    nodes: Array.from({ length: 65 }, (_, i) => ({
      id: `h:${String(i)}`,
      title: `Item ${String(i)}`,
      kind: i < 40 ? 'task' : 'review',
      tone: i % 2,
      completion: 1,
      attention: false,
      cycle: false,
      description: `Item ${String(i)}`,
    })),
    edges: [{ id: 'he:0', source: 'h:0', target: 'h:50', kind: 'REVIEWS' }],
  }
  const grouped = projectForceOption(huge, palette, false, t).series[0]
  expect(grouped?.data).toHaveLength(2)
  expect(grouped?.edges).toHaveLength(1)
})
