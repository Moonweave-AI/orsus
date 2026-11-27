/** ECharts force-network options; node positions belong exclusively to ECharts. */
import type { EChartsOption, GraphSeriesOption, TooltipComponentFormatterCallbackParams } from 'echarts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectMap, ProjectMapNode } from './project-map.ts'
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

/**
 * Describe a draggable force network without supplying any node coordinates.
 * @param input - complete authorized project nodes and typed relationships.
 * @param palette - resolved colors and typography from the active theme.
 * @param reducedMotion - settle the force simulation without showing its intermediate frames.
 * @param t - localized node, status, and relationship labels.
 * @param pinned - nodes fixed at positions maintained by ECharts.
 * @param edgeLabels - draw each relationship's name on its edge.
 * @returns ECharts options for a single stable graph series.
 */
export function projectForceOption(input: ProjectMap | ProjectForceModel, palette: ProjectForcePalette, reducedMotion: boolean,
  t: SpaceTranslate, pinned: ReadonlySet<string> = new Set(), edgeLabels = false): EChartsOption & { series: GraphSeriesOption[] } {
  const timeline = 'unavailable' in input
  const model: ProjectForceModel = timeline
    ? { nodes: input.nodes.map(node => ({ ...node, description: nodeTooltip(node, t) })), edges: input.edges }
    : input
  const smallGraph = !timeline && model.nodes.length <= 18
  const nodes = new Map(model.nodes.map(node => [node.id, node]))
  const degree = new Map(model.nodes.map(node => [node.id, 0]))
  for (const edge of model.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1)
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1)
  }
  const tooltip = (params: TooltipComponentFormatterCallbackParams): string => {
    const item = Array.isArray(params) ? params[0] : params
    if (item === undefined) return ''
    if (item.dataType === 'edge') {
      const edge = model.edges[item.dataIndex]
      if (edge === undefined) return ''
      if (edge.description !== undefined) return edge.description
      const source = nodes.get(edge.source)?.title ?? '', target = nodes.get(edge.target)?.title ?? ''
      return edge.kind === 'dependency' ? `${target}\n${t('workbench.projectMap.dependency')}: ${source}`
        : `${source} → ${target}\n${t(edge.kind === 'phase' ? 'workbench.projectMap.phaseDependency' : 'workbench.projectMap.milestoneLink')}`
    }
    const node = model.nodes[item.dataIndex]
    return node?.description ?? ''
  }
  const series: GraphSeriesOption = {
    id: 'project-force', type: 'graph', layout: 'force', roam: true, roamTrigger: 'global', draggable: true,
    left: '8%', right: '12%', top: '10%', bottom: '10%',
    animation: false, nodeScaleRatio: 0.6, scaleLimit: { min: 0.15, max: 6 },
    force: {
      ...timeline ? {} : { initLayout: 'circular' },
      repulsion: smallGraph ? [290, 740] : [220, 650],
      edgeLength: smallGraph ? [140, 220] : [85, 155],
      gravity: 0.035, friction: 0.6, layoutAnimation: !reducedMotion && !smallGraph,
    },
    data: model.nodes.map((node) => {
      const color = node.tone < 0 ? palette.secondary : palette.phases[node.tone % palette.phases.length] ?? palette.accent
      return { id: node.id, name: node.title, value: degree.get(node.id) ?? 0,
        symbol: node.symbol ?? (node.kind === 'milestone' ? 'diamond' : 'circle'),
        symbolSize: (node.kind === 'project' ? 33 : node.kind === 'milestone' ? 26 : timeline ? 19 : 23)
          + Math.min(15, (degree.get(node.id) ?? 0) * 1.8),
        draggable: true,
        ...(pinned.has(node.id) ? { fixed: true } : {}),
        itemStyle: { color, opacity: timeline ? 0.35 + node.completion * 0.65 : 0.92,
          borderColor: node.attention ? palette.warning : color, borderWidth: node.attention ? 3 : 1.5,
          borderType: node.cycle ? 'dashed' : 'solid' },
        label: { show: true, color: palette.foreground, opacity: 1,
          textBorderColor: palette.background, textBorderWidth: 3 },
        emphasis: { itemStyle: { opacity: 1, borderColor: palette.accent, borderWidth: 3 },
          label: { show: true, opacity: 1, width: 220, overflow: 'break' } },
      }
    }),
    edges: model.edges.map(edge => ({ id: edge.id, source: edge.source, target: edge.target,
      value: edge.kind === 'milestone' ? 2 : 1,
      symbol: ['none', edge.kind === 'milestone' ? 'none' : 'arrow'], symbolSize: [0, 6],
      lineStyle: { color: palette.secondary, opacity: timeline ? 0.36 : 0.49, width: 1.2,
        type: edge.kind === 'phase' || edge.kind === 'SUPPORTED_BY' ? 'dashed' : 'solid' },
      emphasis: { lineStyle: { color: palette.accent, width: 2, opacity: 1 } },
    })),
    label: { show: true, position: 'right', distance: 6, formatter: '{b}', fontSize: 12, fontWeight: 400,
      width: timeline ? 120 : 152, overflow: 'truncate', ellipsis: '…', color: palette.foreground, fontFamily: palette.fontFamily },
    edgeLabel: { show: edgeLabels, fontSize: 11, color: palette.secondary, fontFamily: palette.fontFamily,
      formatter: params => model.edges[params.dataIndex]?.label ?? '' },
    labelLayout: { hideOverlap: true },
    emphasis: { focus: 'adjacency', scale: 1.15 },
    blur: { itemStyle: { opacity: 0.3 }, lineStyle: { opacity: 0.16 }, label: { opacity: 0.75 } },
    autoCurveness: true,
  }
  return { backgroundColor: 'transparent', animation: false,
    textStyle: { color: palette.foreground, fontFamily: palette.fontFamily },
    tooltip: { trigger: 'item', renderMode: 'richText', confine: true, formatter: tooltip,
      backgroundColor: palette.background, borderColor: palette.border, borderWidth: 0.5,
      textStyle: { color: palette.foreground, fontFamily: palette.fontFamily, fontSize: 12, lineHeight: 20, width: 260 } },
    aria: { enabled: true, label: { description: t('workbench.projectMap.graph') } }, series: [series] }
}

function nodeTooltip(node: ProjectMapNode, t: SpaceTranslate): string {
  return `${node.title}\n${t(`workbench.projectMap.${node.kind}`)} · ${node.phaseTitle ?? t('workbench.projectMap.unassigned')}\n${projectNodeStatus(node, t)}`
}
