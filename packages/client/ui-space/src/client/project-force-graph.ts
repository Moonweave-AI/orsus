/** ECharts graph options: deterministic layered columns for step/dependency maps and calm non-swinging layouts for free networks. */
import type { EChartsOption, GraphSeriesOption, TooltipComponentFormatterCallbackParams } from 'echarts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectLayeredMap, type ProjectMap, type ProjectMapNode } from './project-map.ts'
import { projectNodeStatus } from './project-map-labels.ts'

/** Resolved theme colors borrowed from the graph's owning document. */
export interface ProjectForcePalette {
  readonly foreground: string
  readonly secondary: string
  readonly background: string
  readonly border: string
  readonly accent: string
  readonly warning: string
  readonly phases: readonly string[]
  readonly fontFamily: string
}

/** Presentation-only network shared by project queries and the factual timeline. */
export interface ProjectForceModel {
  readonly nodes: readonly {
    readonly id: string
    readonly title: string
    readonly kind: string
    readonly tone: number
    readonly completion: number
    readonly attention: boolean
    readonly cycle: boolean
    readonly description: string
    readonly symbol?: 'circle' | 'diamond' | 'roundRect' | 'rect'
  }[]
  readonly edges: readonly {
    readonly id: string
    readonly source: string
    readonly target: string
    readonly kind: string
    readonly description?: string
    /** Relationship name drawn on the edge when edge labels are shown. */
    readonly label?: string
  }[]
}

const FREE_GROUP_THRESHOLD = 60
const DEFAULT_VISIBLE_LABELS = 12

type GraphNodeOption = Extract<NonNullable<GraphSeriesOption['data']>[number], { itemStyle?: unknown }>
type GraphEdgeOption = NonNullable<GraphSeriesOption['edges']>[number]
type TooltipFormatter = (params: TooltipComponentFormatterCallbackParams) => string

function nodeStyle(
  palette: ProjectForcePalette, node: { readonly attention: boolean; readonly cycle: boolean }, color: string, opacity: number,
): NonNullable<GraphNodeOption['itemStyle']> {
  return {
    color,
    opacity,
    borderColor: node.attention ? palette.warning : color,
    borderWidth: node.attention ? 2.5 : 1.5,
    borderType: node.cycle ? 'dashed' : 'solid',
  }
}

function nodeLabel(palette: ProjectForcePalette, show: boolean): Pick<GraphNodeOption, 'label' | 'emphasis'> {
  return {
    label: { show, color: palette.foreground, opacity: 1, textBorderColor: palette.background, textBorderWidth: 3 },
    emphasis: {
      itemStyle: { opacity: 1, borderColor: palette.accent, borderWidth: 2.5 },
      label: { show: true, opacity: 1, width: 220, overflow: 'break' },
    },
  }
}

function graphEdge(
  palette: ProjectForcePalette,
  edge: { readonly id: string; readonly source: string; readonly target: string; readonly kind: string },
  line: { readonly type: 'dashed' | 'solid'; readonly curveness?: number },
): GraphEdgeOption {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    value: 1,
    symbol: ['none', edge.kind === 'milestone' ? 'none' : 'arrow'],
    symbolSize: [0, 6],
    lineStyle: { color: palette.border, opacity: 0.85, width: 1.25, ...line },
    emphasis: { lineStyle: { color: palette.accent, width: 1.75, opacity: 1 } },
  }
}

function seriesLabel(palette: ProjectForcePalette, width: number): NonNullable<GraphSeriesOption['label']> {
  return {
    show: true,
    position: 'right',
    distance: 6,
    formatter: '{b}',
    fontSize: 12,
    fontWeight: 400,
    width,
    overflow: 'truncate',
    ellipsis: '…',
    color: palette.foreground,
    fontFamily: palette.fontFamily,
  }
}

function graphOption(
  palette: ProjectForcePalette, formatter: TooltipFormatter, description: string, series: GraphSeriesOption,
): EChartsOption & { series: GraphSeriesOption[] } {
  return {
    backgroundColor: 'transparent',
    animation: false,
    textStyle: { color: palette.foreground, fontFamily: palette.fontFamily },
    tooltip: {
      trigger: 'item',
      renderMode: 'richText',
      confine: true,
      formatter,
      backgroundColor: palette.background,
      borderColor: palette.border,
      borderWidth: 0.5,
      textStyle: { color: palette.foreground, fontFamily: palette.fontFamily, fontSize: 12, lineHeight: 20, width: 260 },
    },
    aria: { enabled: true, label: { description } },
    series: [series],
  }
}

function groupLargeNetwork(model: ProjectForceModel, t: SpaceTranslate): ProjectForceModel {
  if (model.nodes.length <= FREE_GROUP_THRESHOLD) return model
  const groups = new Map<string, { tone: number; members: typeof model.nodes[number][] }>()
  for (const node of model.nodes) {
    const existing = groups.get(node.kind)
    if (existing === undefined) groups.set(node.kind, { tone: node.tone, members: [node] })
    else existing.members.push(node)
  }
  const groupByNode = new Map<string, string>()
  const nodes: ProjectForceModel['nodes'][number][] = []
  for (const [kind, entry] of groups) {
    const id = `group:${kind}`
    for (const member of entry.members) groupByNode.set(member.id, id)
    const done = entry.members.filter(m => m.completion >= 1 && !m.attention).length
    const title = t('workbench.projectMap.groupCount', { title: kind, count: entry.members.length })
    nodes.push({
      id,
      title,
      kind,
      tone: entry.tone,
      completion: entry.members.length === 0 ? 0 : done / entry.members.length,
      attention: entry.members.some(m => m.attention),
      cycle: entry.members.some(m => m.cycle),
      description: title,
      symbol: 'roundRect',
    })
  }
  const edgeMap = new Map<string, ProjectForceModel['edges'][number]>()
  for (const edge of model.edges) {
    const source = groupByNode.get(edge.source) ?? edge.source
    const target = groupByNode.get(edge.target) ?? edge.target
    if (source === target) continue
    const key = `${source}\u0000${target}`
    if (!edgeMap.has(key)) {
      edgeMap.set(key, { id: key, source, target, kind: edge.kind, ...(edge.label === undefined ? {} : { label: edge.label }) })
    }
  }
  return { nodes, edges: [...edgeMap.values()] }
}

/**
 * Build untangled ECharts graph options: deterministic left-to-right layered columns for {@link ProjectMap}
 * dependency schedules, and calm settled force networks (`layoutAnimation: false`) for free {@link ProjectForceModel} queries.
 * Lines draw at `1.25px` in a single quiet grey; only the active adjacency path colours in `palette.accent` while
 * non-focused items step back to `35%` opacity.
 * @param input - complete authorized project nodes and typed relationships.
 * @param palette - resolved colors and typography from the active theme.
 * @param _reducedMotion - motion preference flag (positions never swing on open in either mode).
 * @param t - localized node, status, and relationship labels.
 * @param pinned - nodes fixed at user-chosen positions.
 * @param edgeLabels - draw each relationship's name on its edge.
 * @returns ECharts options for a single stable graph series.
 */
export function projectForceOption(
  input: ProjectMap | ProjectForceModel,
  palette: ProjectForcePalette,
  _reducedMotion: boolean,
  t: SpaceTranslate,
  pinned: ReadonlySet<string> = new Set(),
  edgeLabels = false,
): EChartsOption & { series: GraphSeriesOption[] } {
  const isStepMap = 'unavailable' in input
  if (isStepMap) {
    const nodeById = new Map(input.nodes.map(node => [node.id, node]))
    const layered = projectLayeredMap(input, t)
    const cardsById = new Map(layered.cards.map(card => [card.id, card]))
    const tooltip = (params: TooltipComponentFormatterCallbackParams): string => {
      const item = Array.isArray(params) ? params[0] : params
      if (item === undefined) return ''
      if (item.dataType === 'edge') {
        const edge = layered.edges[item.dataIndex]
        if (edge === undefined) return ''
        const source = cardsById.get(edge.source)?.title ?? ''
        const target = cardsById.get(edge.target)?.title ?? ''
        return edge.kind === 'dependency'
          ? `${target}\n${t('workbench.projectMap.dependency')}: ${source}`
          : `${source} → ${target}\n${t(
            edge.kind === 'phase' ? 'workbench.projectMap.phaseDependency' : 'workbench.projectMap.milestoneLink',
          )}`
      }
      const card = layered.cards[item.dataIndex]
      if (card === undefined) return ''
      const underlying = card.memberIds.length === 1 ? nodeById.get(card.memberIds[0] ?? '') : undefined
      return underlying !== undefined ? nodeTooltip(underlying, t) : card.title
    }
    const series: GraphSeriesOption = {
      id: 'project-force',
      type: 'graph',
      layout: 'none',
      roam: true,
      roamTrigger: 'global',
      draggable: false,
      left: '6%',
      right: '14%',
      top: '10%',
      bottom: '10%',
      animation: false,
      scaleLimit: { min: 0.25, max: 4 },
      data: layered.cards.map((card) => {
        const pos = layered.layout.nodes.get(card.id) ?? { x: 0, y: 0, column: 0 }
        const color = card.tone < 0 ? palette.secondary : palette.phases[card.tone % palette.phases.length] ?? palette.accent
        return {
          id: card.id,
          name: card.title,
          x: pos.x,
          y: pos.y,
          value: card.memberIds.length,
          symbol: card.kind === 'milestone' ? 'diamond' : 'roundRect',
          symbolSize: card.kind === 'milestone' ? 24 : [28, 20],
          itemStyle: nodeStyle(palette, card, color, 0.45 + card.completion * 0.55),
          ...nodeLabel(palette, true),
        }
      }),
      edges: layered.edges.map(edge => graphEdge(palette, edge, { type: edge.kind === 'phase' ? 'dashed' : 'solid', curveness: 0 })),
      label: seriesLabel(palette, 140),
      edgeLabel: { show: false },
      labelLayout: { hideOverlap: true },
      emphasis: { focus: 'adjacency', scale: false },
      blur: { itemStyle: { opacity: 0.35 }, lineStyle: { opacity: 0.35 }, label: { opacity: 0.35 } },
    }
    return graphOption(palette, tooltip, t('workbench.projectMap.graph'), series)
  }

  const model = groupLargeNetwork(input, t)
  const smallGraph = model.nodes.length <= 18
  const nodes = new Map(model.nodes.map(node => [node.id, node]))
  const degree = new Map(model.nodes.map(node => [node.id, 0]))
  for (const edge of model.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1)
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1)
  }
  const topLabelIds = new Set(
    [...model.nodes]
      .toSorted((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.title.localeCompare(b.title))
      .slice(0, DEFAULT_VISIBLE_LABELS)
      .map(n => n.id),
  )
  const tooltip = (params: TooltipComponentFormatterCallbackParams): string => {
    const item = Array.isArray(params) ? params[0] : params
    if (item === undefined) return ''
    if (item.dataType === 'edge') {
      const edge = model.edges[item.dataIndex]
      if (edge === undefined) return ''
      if (edge.description !== undefined) return edge.description
      const source = nodes.get(edge.source)?.title ?? ''
      const target = nodes.get(edge.target)?.title ?? ''
      return `${source} → ${target}`
    }
    const node = model.nodes[item.dataIndex]
    return node?.description ?? ''
  }
  const series: GraphSeriesOption = {
    id: 'project-force',
    type: 'graph',
    layout: 'force',
    roam: true,
    roamTrigger: 'global',
    draggable: true,
    left: '8%',
    right: '12%',
    top: '10%',
    bottom: '10%',
    animation: false,
    nodeScaleRatio: 0.6,
    scaleLimit: { min: 0.15, max: 6 },
    force: {
      initLayout: 'circular',
      repulsion: smallGraph ? [290, 740] : [220, 650],
      edgeLength: smallGraph ? [140, 220] : [85, 155],
      gravity: 0.035,
      friction: 0.6,
      layoutAnimation: false,
    },
    data: model.nodes.map((node) => {
      const color = node.tone < 0 ? palette.secondary : palette.phases[node.tone % palette.phases.length] ?? palette.accent
      const showLabel = pinned.has(node.id) || topLabelIds.has(node.id)
      return {
        id: node.id,
        name: node.title,
        value: degree.get(node.id) ?? 0,
        symbol: node.symbol ?? (node.kind === 'milestone' ? 'diamond' : 'circle'),
        symbolSize: (node.kind === 'project' ? 32 : node.kind === 'milestone' ? 24 : 20)
          + Math.min(14, (degree.get(node.id) ?? 0) * 1.6),
        draggable: true,
        ...(pinned.has(node.id) ? { fixed: true } : {}),
        itemStyle: nodeStyle(palette, node, color, 0.92),
        ...nodeLabel(palette, showLabel),
      }
    }),
    edges: model.edges.map(edge => graphEdge(palette, edge, { type: edge.kind === 'SUPPORTED_BY' ? 'dashed' : 'solid' })),
    label: seriesLabel(palette, 152),
    edgeLabel: {
      show: edgeLabels,
      fontSize: 11,
      color: palette.secondary,
      fontFamily: palette.fontFamily,
      formatter: params => model.edges[params.dataIndex]?.label ?? '',
    },
    labelLayout: { hideOverlap: true },
    emphasis: { focus: 'adjacency', scale: 1.1 },
    blur: { itemStyle: { opacity: 0.35 }, lineStyle: { opacity: 0.35 }, label: { opacity: 0.35 } },
    autoCurveness: true,
  }
  return graphOption(palette, tooltip, t('workbench.projectMap.graph'), series)
}

function nodeTooltip(node: ProjectMapNode, t: SpaceTranslate): string {
  const phase = node.phaseTitle ?? t('workbench.projectMap.unassigned')
  return `${node.title}\n${t(`workbench.projectMap.${node.kind}`)} · ${phase}\n${projectNodeStatus(node, t)}`
}
