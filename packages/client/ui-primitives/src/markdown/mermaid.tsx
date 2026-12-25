/**
 * Zero-dependency, theme-aware native SVG renderer for Mermaid diagrams.
 *
 * Covers `flowchart`/`graph` (with nested `subgraph`, node shapes, edge labels,
 * `style`/`classDef`), `sequenceDiagram` (participants/actors, arrows,
 * activation bars, `Note`, `loop`/`alt`/`opt` blocks), `stateDiagram`/`stateDiagram-v2`
 * (start/end `[*]`, transitions, composite states), `gantt`, `pie`, `erDiagram`,
 * `classDiagram`, `mindmap`, and `xychart-beta`. Runs synchronously in both
 * browsers and JSDOM without external bundles or global DOM mutation.
 */

import { useState } from 'react'
import type { ReactNode } from 'react'

/** Normalized Mermaid diagram family identifier. */
export type MermaidDiagramKind =
  | 'flowchart'
  | 'sequence'
  | 'state'
  | 'gantt'
  | 'pie'
  | 'er'
  | 'class'
  | 'mindmap'
  | 'xychart'

/** Rendered Mermaid SVG output along with its detected diagram family. */
export interface RenderedMermaidDiagram {
  /** Detected diagram family. */
  readonly kind: MermaidDiagramKind
  /** Intrinsic SVG width in logical pixels. */
  readonly width: number
  /** Intrinsic SVG height in logical pixels. */
  readonly height: number
  /** Theme-aware React `<svg>` element. */
  readonly svg: ReactNode
}

/* -------------------------------------------------------------------------- */
/*  Shared geometry, typography & safe style helpers                          */
/* -------------------------------------------------------------------------- */

const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|var\(--dsw-[a-z0-9-]+\)|[a-z]{3,24})$/i
const SAFE_STROKE_WIDTH_RE = /^\d+(?:\.\d+)?(?:px)?$/i
const SAFE_DASH_RE = /^[\d.\s,]+$/

interface NodeStyle {
  readonly fill?: string | undefined
  readonly stroke?: string | undefined
  readonly color?: string | undefined
  readonly strokeWidth?: string | undefined
  readonly strokeDasharray?: string | undefined
}

/** Categories take this fixed order: the data colour first, then category colours. */
const CHART_PALETTE = [
  'var(--dsw-data)',
  'var(--dsw-cat-orange)',
  'var(--dsw-cat-violet)',
  'var(--dsw-cat-amber)',
  'var(--dsw-cat-fuchsia)',
  'var(--dsw-cat-emerald)',
] as const

function paletteColor(index: number): string {
  return CHART_PALETTE[index % CHART_PALETTE.length] ?? 'var(--dsw-data)'
}

/** Estimate rendered label pixel width accounting for wide CJK glyphs. */
function estimateTextWidth(value: string, charPx = 7.2): number {
  let units = 0
  for (const ch of value) {
    units += /[\u3000-\u9fff\uff00-\uffef]/u.test(ch) ? 1.75 : 1
  }
  return Math.ceil(units * charPx)
}

function clampText(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : `${value.slice(0, maxChars - 1)}…`
}

function parseSafeStyleProps(rawProps: string): NodeStyle {
  let fill: string | undefined
  let stroke: string | undefined
  let color: string | undefined
  let strokeWidth: string | undefined
  let strokeDasharray: string | undefined
  for (const pair of rawProps.split(',')) {
    const colon = pair.indexOf(':')
    if (colon === -1) continue
    const key = pair.slice(0, colon).trim().toLowerCase()
    const val = pair.slice(colon + 1).trim()
    if (key === 'fill' && SAFE_COLOR_RE.test(val)) fill = val
    else if (key === 'stroke' && SAFE_COLOR_RE.test(val)) stroke = val
    else if (key === 'color' && SAFE_COLOR_RE.test(val)) color = val
    else if (key === 'stroke-width' && SAFE_STROKE_WIDTH_RE.test(val)) strokeWidth = val
    else if (key === 'stroke-dasharray' && SAFE_DASH_RE.test(val)) strokeDasharray = val
  }
  return { fill, stroke, color, strokeWidth, strokeDasharray }
}

function mergeNodeStyle(base: NodeStyle | undefined, extra: NodeStyle | undefined): NodeStyle {
  return {
    fill: extra?.fill ?? base?.fill,
    stroke: extra?.stroke ?? base?.stroke,
    color: extra?.color ?? base?.color,
    strokeWidth: extra?.strokeWidth ?? base?.strokeWidth,
    strokeDasharray: extra?.strokeDasharray ?? base?.strokeDasharray,
  }
}

function stripMermaidComments(source: string): string[] {
  const rawLines = source.replace(/^---[\s\S]*?---\r?\n/, '').split(/\r?\n/)
  const out: string[] = []
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('%%')) continue
    out.push(trimmed)
  }
  return out
}

function splitFlowStatements(line: string): string[] {
  const parts: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let depth = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === undefined) break
    if (quote !== null) {
      cur += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[' || ch === '(' || ch === '{') depth += 1
    else if ((ch === ']' || ch === ')' || ch === '}') && depth > 0) depth -= 1
    if (ch === ';' && depth === 0) {
      if (cur.trim() !== '') parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim() !== '') parts.push(cur.trim())
  return parts
}

/* -------------------------------------------------------------------------- */
/*  1. Flowchart / Graph (with nested subgraphs, shapes, styles, directions)  */
/* -------------------------------------------------------------------------- */

type FlowShape =
  | 'rect'
  | 'round'
  | 'stadium'
  | 'cylinder'
  | 'diamond'
  | 'circle'
  | 'double-circle'
  | 'subroutine'
  | 'hexagon'
  | 'start-dot'
  | 'end-dot'

interface FlowNode {
  readonly id: string
  readonly label: string
  readonly shape: FlowShape
  readonly subgraphId?: string | undefined
  readonly className?: string | undefined
}

interface FlowEdge {
  readonly from: string
  readonly to: string
  readonly label?: string | undefined
  readonly dashed: boolean
  readonly thick: boolean
  readonly bidirectional: boolean
  readonly arrowless: boolean
}

interface FlowSubgraph {
  readonly id: string
  readonly title: string
  readonly parentId?: string | undefined
  readonly depth: number
  readonly nodeIds: string[]
  readonly childSubgraphIds: string[]
}


/** The frame and title band of an entity or class box. */
function HeadedBox({ box, headH }: { box: { x: number; y: number; w: number; h: number }; headH: number }) {
  return (
    <>
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="8" fill="var(--dsw-bg-surface)" stroke="var(--dsw-border-strong)" strokeWidth="1.4" />
      <rect x={box.x} y={box.y} width={box.w} height={headH} rx="8" fill="var(--dsw-bg-elevated)" />
    </>
  )
}

/** Open a subgraph inside the innermost open one. */
function openSubgraph(subgraphs: Map<string, FlowSubgraph>, sgStack: FlowSubgraph[], id: string, title: string): void {
  const parent = sgStack[sgStack.length - 1]
  const sg: FlowSubgraph = { id, title, parentId: parent?.id, depth: sgStack.length, nodeIds: [], childSubgraphIds: [] }
  subgraphs.set(id, sg)
  if (parent !== undefined) parent.childSubgraphIds.push(id)
  sgStack.push(sg)
}
interface ParsedFlowNodeToken {
  readonly id: string
  readonly label: string
  readonly shape: FlowShape
  readonly className?: string | undefined
}

function parseFlowNodeToken(rawToken: string): ParsedFlowNodeToken | undefined {
  let token = rawToken.trim()
  if (token === '') return undefined
  let className: string | undefined
  const classMatch = /:::([A-Za-z0-9_-]+)$/.exec(token)
  if (classMatch?.[1] !== undefined) {
    className = classMatch[1]
    token = token.slice(0, classMatch.index).trim()
  }
  const patterns: ReadonlyArray<readonly [RegExp, FlowShape]> = [
    [/^([A-Za-z0-9_.-]+)\(\(\(\s*([^)]+?)\s*\)\)\)$/, 'double-circle'],
    [/^([A-Za-z0-9_.-]+)\(\(\s*([^)]+?)\s*\)\)$/, 'circle'],
    [/^([A-Za-z0-9_.-]+)\(\[\s*([^\]]+?)\s*\]\)$/, 'stadium'],
    [/^([A-Za-z0-9_.-]+)\[\(\s*([^)]+?)\s*\)\]$/, 'cylinder'],
    [/^([A-Za-z0-9_.-]+)\[\[\s*([^\]]+?)\s*\]\]$/, 'subroutine'],
    [/^([A-Za-z0-9_.-]+)\{\{\s*([^}]+?)\s*\}\}$/, 'hexagon'],
    [/^([A-Za-z0-9_.-]+)\{\s*([^}]+?)\s*\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)\(\s*([^)]+?)\s*\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\[\s*([^\]]+?)\s*\]$/, 'rect'],
    [/^([A-Za-z0-9_.-]+)$/, 'rect'],
  ]
  for (const [re, shape] of patterns) {
    const m = re.exec(token)
    const id = m?.[1]
    if (id !== undefined) {
      const label = (m?.[2] ?? id).replace(/^["']|["']$/g, '').trim()
      return { id, label, shape, className }
    }
  }
  return undefined
}

interface ParsedEdgeSegment {
  readonly op: string
  readonly label?: string | undefined
}

const EDGE_SPLIT_RE = /\s*(?:(<-->|-->|==>|-\.->|---|--o|--x)\s*(?:\|([^|]+)\|)?|--\s+([^->]+?)\s+(-->|-\.->|==>))\s*/g

function parseChainedFlowLine(line: string): {
  readonly groups: string[][]
  readonly edges: ParsedEdgeSegment[]
} | undefined {
  EDGE_SPLIT_RE.lastIndex = 0
  const matches = [...line.matchAll(EDGE_SPLIT_RE)]
  if (matches.length === 0) return undefined
  const groups: string[][] = []
  const edges: ParsedEdgeSegment[] = []
  let cursor = 0
  for (const match of matches) {
    const idx = match.index
    const segment = line.slice(cursor, idx).trim()
    if (segment === '') return undefined
    groups.push(segment.split(/\s*&\s*/).map(s => s.trim()).filter(Boolean))
    const op = match[1] ?? match[4] ?? '-->'
    const label = (match[2] ?? match[3])?.trim()
    edges.push({ op, label: label === '' ? undefined : label })
    cursor = idx + match[0].length
  }
  const tail = line.slice(cursor).trim()
  if (tail === '') return undefined
  groups.push(tail.split(/\s*&\s*/).map(s => s.trim()).filter(Boolean))
  return { groups, edges }
}

interface FlowGraphModel {
  readonly dir: 'TD' | 'TB' | 'LR' | 'RL' | 'BT'
  readonly nodes: Map<string, FlowNode>
  readonly edges: FlowEdge[]
  readonly subgraphs: Map<string, FlowSubgraph>
  readonly classDefs: Map<string, NodeStyle>
  readonly nodeStyles: Map<string, NodeStyle>
  readonly nodeClasses: Map<string, string>
  readonly diagramKind: 'flowchart' | 'state'
}

function renderFlowGraphSvg(model: FlowGraphModel, prefixId: string): RenderedMermaidDiagram | undefined {
  const { dir, nodes, edges, subgraphs, classDefs, nodeStyles, nodeClasses, diagramKind } = model
  if (nodes.size === 0) return undefined

  const horizontal = dir === 'LR' || dir === 'RL'
  const reversed = dir === 'RL' || dir === 'BT'

  // Topological BFS layering (group nodes with shared subgraph stay coherent).
  const order = [...nodes.keys()]
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, string[]>()
  for (const id of order) {
    incoming.set(id, 0)
    outgoing.set(id, [])
  }
  for (const edge of edges) {
    if (edge.from === edge.to) continue
    outgoing.get(edge.from)?.push(edge.to)
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1)
  }

  const layerOf = new Map<string, number>()
  const queue = order.filter(id => (incoming.get(id) ?? 0) === 0)
  if (queue.length === 0 && order[0] !== undefined) queue.push(order[0])
  for (const id of queue) layerOf.set(id, 0)
  while (queue.length > 0) {
    const cur = queue.shift()
    if (cur === undefined) break
    const curLayer = layerOf.get(cur) ?? 0
    for (const next of outgoing.get(cur) ?? []) {
      const nextLayer = curLayer + 1
      if ((layerOf.get(next) ?? -1) < nextLayer && nextLayer < nodes.size + 1) {
        layerOf.set(next, nextLayer)
        queue.push(next)
      }
    }
  }
  for (const id of order) {
    if (!layerOf.has(id)) layerOf.set(id, 0)
  }

  // Group by layer; keep subgraph members adjacent within each layer for cleaner bounding boxes.
  const layers = new Map<number, FlowNode[]>()
  for (const id of order) {
    const node = nodes.get(id)
    if (node === undefined) continue
    const l = layerOf.get(id) ?? 0
    const bucket = layers.get(l) ?? []
    bucket.push(node)
    layers.set(l, bucket)
  }
  // Order each layer by where its predecessors stand, which keeps lines from crossing.
  const rank = new Map<string, number>()
  for (const layerNum of [...layers.keys()].sort((a, b) => a - b)) {
    const bucket = layers.get(layerNum) ?? []
    const weight = (node: FlowNode): number => {
      const before = edges.flatMap(edge => edge.to === node.id ? rank.get(edge.from) ?? [] : [])
      return before.length === 0 ? (bucket.indexOf(node) + 0.5) / bucket.length : before.reduce((a, b) => a + b, 0) / before.length
    }
    const weights = new Map(bucket.map(node => [node.id, weight(node)]))
    bucket.sort((a, b) => (a.subgraphId ?? '').localeCompare(b.subgraphId ?? '') || (weights.get(a.id) ?? 0) - (weights.get(b.id) ?? 0))
    bucket.forEach((node, index) => { rank.set(node.id, (index + 0.5) / bucket.length) })
  }

  const nodeDims = new Map<string, { w: number; h: number }>()
  for (const node of nodes.values()) {
    if (node.shape === 'start-dot' || node.shape === 'end-dot') {
      nodeDims.set(node.id, { w: 28, h: 28 })
    } else if (node.shape === 'circle' || node.shape === 'double-circle') {
      const size = Math.min(92, Math.max(54, estimateTextWidth(clampText(node.label, 14), 6.5) + 22))
      nodeDims.set(node.id, { w: size, h: size })
    } else if (node.shape === 'diamond') {
      const w = Math.min(200, Math.max(118, estimateTextWidth(clampText(node.label, 22), 7.2) + 46))
      nodeDims.set(node.id, { w, h: 56 })
    } else {
      const w = Math.min(210, Math.max(118, estimateTextWidth(clampText(node.label, 26), 7.2) + 32))
      const h = node.shape === 'cylinder' ? 52 : 44
      nodeDims.set(node.id, { w, h })
    }
  }

  const sortedLayers = [...layers.keys()].sort((a, b) => (reversed ? b - a : a - b))
  const hasSubgraphs = subgraphs.size > 0
  const gapMain = horizontal ? (hasSubgraphs ? 78 : 64) : (hasSubgraphs ? 68 : 54)
  const gapCross = hasSubgraphs ? 40 : 28
  const outerPad = hasSubgraphs ? 46 : 28

  const layerMainSize = sortedLayers.map((layerNum) => {
    const bucket = layers.get(layerNum) ?? []
    let maxSize = 44
    for (const n of bucket) {
      const d = nodeDims.get(n.id) ?? { w: 140, h: 44 }
      maxSize = Math.max(maxSize, horizontal ? d.w : d.h)
    }
    return maxSize
  })
  const layerCrossSize = sortedLayers.map((layerNum) => {
    const bucket = layers.get(layerNum) ?? []
    let total = 0
    for (let i = 0; i < bucket.length; i += 1) {
      const n = bucket[i]
      if (n === undefined) continue
      const d = nodeDims.get(n.id) ?? { w: 140, h: 44 }
      total += (horizontal ? d.h : d.w) + (i > 0 ? gapCross : 0)
    }
    return total
  })
  const maxCross = Math.max(120, ...layerCrossSize)

  const positions = new Map<string, { x: number; y: number; w: number; h: number }>()
  let mainCursor = outerPad
  for (let li = 0; li < sortedLayers.length; li += 1) {
    const layerNum = sortedLayers[li]
    if (layerNum === undefined) continue
    const bucket = layers.get(layerNum) ?? []
    const mainSpan = layerMainSize[li] ?? 44
    const crossSpan = layerCrossSize[li] ?? 0
    let crossCursor = outerPad + (maxCross - crossSpan) / 2

    for (const n of bucket) {
      const d = nodeDims.get(n.id) ?? { w: 140, h: 44 }
      if (horizontal) {
        positions.set(n.id, {
          x: mainCursor + (mainSpan - d.w) / 2,
          y: crossCursor,
          w: d.w,
          h: d.h,
        })
        crossCursor += d.h + gapCross
      } else {
        positions.set(n.id, {
          x: crossCursor,
          y: mainCursor + (mainSpan - d.h) / 2,
          w: d.w,
          h: d.h,
        })
        crossCursor += d.w + gapCross
      }
    }
    mainCursor += mainSpan + gapMain
  }

  // Compute nested subgraph bounding boxes bottom-up (deepest first).
  interface Box { x: number; y: number; w: number; h: number }
  const sgBoxes = new Map<string, Box>()
  const sgByDepthDesc = [...subgraphs.values()].sort((a, b) => b.depth - a.depth)
  for (const sg of sgByDepthDesc) {
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const nid of sg.nodeIds) {
      const pos = positions.get(nid)
      if (pos === undefined) continue
      minX = Math.min(minX, pos.x)
      minY = Math.min(minY, pos.y)
      maxX = Math.max(maxX, pos.x + pos.w)
      maxY = Math.max(maxY, pos.y + pos.h)
    }
    for (const cid of sg.childSubgraphIds) {
      const box = sgBoxes.get(cid)
      if (box === undefined) continue
      minX = Math.min(minX, box.x)
      minY = Math.min(minY, box.y)
      maxX = Math.max(maxX, box.x + box.w)
      maxY = Math.max(maxY, box.y + box.h)
    }
    if (Number.isFinite(minX)) {
      const padX = 16
      const padTop = 30
      const padBottom = 16
      sgBoxes.set(sg.id, {
        x: minX - padX,
        y: minY - padTop,
        w: Math.max(maxX - minX + padX * 2, estimateTextWidth(sg.title, 7) + 28),
        h: maxY - minY + padTop + padBottom,
      })
    }
  }

  // Compute exact overall bounding box and normalize coordinates so nothing clips.
  let minAllX = 0
  let minAllY = 0
  let maxAllX = horizontal ? mainCursor - gapMain + outerPad : outerPad * 2 + maxCross
  let maxAllY = horizontal ? outerPad * 2 + maxCross : mainCursor - gapMain + outerPad
  for (const box of sgBoxes.values()) {
    minAllX = Math.min(minAllX, box.x - 14)
    minAllY = Math.min(minAllY, box.y - 14)
    maxAllX = Math.max(maxAllX, box.x + box.w + 14)
    maxAllY = Math.max(maxAllY, box.y + box.h + 14)
  }
  const shiftX = minAllX < 0 ? -minAllX : 0
  const shiftY = minAllY < 0 ? -minAllY : 0
  // A line that would run through a card passes all cards in a free lane beside the diagram.
  const lanes = new Map<number, number>()
  edges.forEach((edge, index) => {
    const from = positions.get(edge.from)
    const to = positions.get(edge.to)
    if (from === undefined || to === undefined || edge.from === edge.to) return
    const span = (box: { x: number; y: number; w: number; h: number }) => horizontal
      ? { main: box.x, size: box.w, cross: box.y, width: box.h }
      : { main: box.y, size: box.h, cross: box.x, width: box.w }
    const a = span(from)
    const b = span(to)
    const low = Math.min(a.main + a.size, b.main + b.size)
    const high = Math.max(a.main, b.main)
    const start = a.cross + a.width / 2
    const end = b.cross + b.width / 2
    const blocked = [...positions].some(([id, box]) => {
      if (id === edge.from || id === edge.to) return false
      const node = span(box)
      return node.main < high && node.main + node.size > low
        && node.cross < Math.max(start, end) + 2 && node.cross + node.width > Math.min(start, end) - 2
    })
    if (blocked) lanes.set(index, (horizontal ? maxAllY : maxAllX) + 6 + lanes.size * 10)
  })
  const laneEnd = lanes.size === 0 ? 0 : Math.max(...lanes.values()) + 14
  const totalW = Math.ceil(Math.max(maxAllX, horizontal ? 0 : laneEnd) + shiftX)
  const totalH = Math.ceil(Math.max(maxAllY, horizontal ? laneEnd : 0) + shiftY)
  const labelBoxes: { x: number; y: number; w: number }[] = []
  const arrowId = `${prefixId}-arr`
  const arrowStartId = `${prefixId}-arr-start`

  const sgByDepthAsc = [...subgraphs.values()].sort((a, b) => a.depth - b.depth)

  const svg = (
    <svg
      viewBox={`0 0 ${totalW} ${totalH}`}
      width={totalW}
      height={totalH}
      role="img"
      data-mermaid-diagram={diagramKind}
    >
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-text-3)" />
        </marker>
        <marker
          id={arrowStartId}
          viewBox="0 0 10 10"
          refX="2"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 10 1 L 0 5 L 10 9 z" fill="var(--dsw-text-3)" />
        </marker>
      </defs>

      {sgByDepthAsc.map((sg) => {
        const box = sgBoxes.get(sg.id)
        if (box === undefined) return null
        const x = box.x + shiftX
        const y = box.y + shiftY
        return (
          <g key={`sg-${sg.id}`} data-mermaid-subgraph={sg.id}>
            <rect
              x={x}
              y={y}
              width={box.w}
              height={box.h}
              rx="10"
              fill={sg.depth % 2 === 0 ? 'var(--dsw-bg-subtle)' : 'var(--dsw-bg-sunken)'}
              stroke="var(--dsw-border-default)"
              strokeWidth="1.2"
              strokeDasharray={diagramKind === 'state' ? undefined : '5 3'}
            />
            <text
              x={x + 12}
              y={y + 18}
              fill="var(--dsw-text-2)"
              fontSize="11.5"
              fontWeight="600"
            >
              {sg.title}
            </text>
          </g>
        )
      })}

      {edges.map((edge, idx) => {
        const p1 = positions.get(edge.from)
        const p2 = positions.get(edge.to)
        if (p1 === undefined || p2 === undefined) return null
        const ax = p1.x + shiftX
        const ay = p1.y + shiftY
        const bx = p2.x + shiftX
        const by = p2.y + shiftY

        let d: string
        let lx: number
        let ly: number
        const lane = lanes.get(idx)
        if (lane !== undefined) {
          const forward = horizontal ? bx >= ax : by >= ay
          const out = forward ? 16 : -16
          if (horizontal) {
            const x1 = forward ? ax + p1.w : ax
            const x2 = forward ? bx : bx + p2.w
            const y = lane + shiftY
            d = `M ${x1} ${ay + p1.h / 2} H ${x1 + out} V ${y} H ${x2 - out} V ${by + p2.h / 2} H ${x2}`
            lx = (x1 + x2) / 2
            ly = y
          } else {
            const y1 = forward ? ay + p1.h : ay
            const y2 = forward ? by : by + p2.h
            const x = lane + shiftX
            d = `M ${ax + p1.w / 2} ${y1} V ${y1 + out} H ${x} V ${y2 - out} H ${bx + p2.w / 2} V ${y2}`
            lx = x
            ly = (y1 + y2) / 2
          }
        } else if (edge.from === edge.to) {
          const sx = ax + p1.w
          const sy = ay + p1.h * 0.35
          const ex = ax + p1.w
          const ey = ay + p1.h * 0.72
          d = `M ${sx} ${sy} C ${sx + 34} ${sy - 16}, ${ex + 34} ${ey + 16}, ${ex} ${ey}`
          lx = sx + 34
          ly = (sy + ey) / 2
        } else {
          const forward = horizontal ? bx >= ax : by >= ay
          const x1 = horizontal ? (forward ? ax + p1.w : ax) : ax + p1.w / 2
          const y1 = horizontal ? ay + p1.h / 2 : (forward ? ay + p1.h : ay)
          const x2 = horizontal ? (forward ? bx : bx + p2.w) : bx + p2.w / 2
          const y2 = horizontal ? by + p2.h / 2 : (forward ? by : by + p2.h)
          lx = (x1 + x2) / 2
          ly = (y1 + y2) / 2
          d = horizontal
            ? `M ${x1} ${y1} C ${lx} ${y1}, ${lx} ${y2}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${x1} ${ly}, ${x2} ${ly}, ${x2} ${y2}`
        }

        const labelW = edge.label !== undefined ? Math.max(44, estimateTextWidth(edge.label, 6.6) + 16) : 0
        if (edge.label !== undefined) {
          const taken = () => labelBoxes.some(box => Math.abs(box.x - lx) < (box.w + labelW) / 2 && Math.abs(box.y - ly) < 22)
          while (taken()) ly += 22
          labelBoxes.push({ x: lx, y: ly, w: labelW })
        }
        return (
          <g key={`edge-${idx}`}>
            <path
              d={d}
              fill="none"
              stroke="var(--dsw-text-3)"
              strokeWidth={edge.thick ? '2' : '1.25'}
              strokeDasharray={edge.dashed ? '4 4' : undefined}
              markerEnd={edge.arrowless ? undefined : `url(#${arrowId})`}
              markerStart={edge.bidirectional ? `url(#${arrowStartId})` : undefined}
            />
            {edge.label !== undefined && (
              <g>
                <rect
                  x={lx - labelW / 2}
                  y={ly - 10}
                  width={labelW}
                  height="20"
                  rx="10"
                  fill="var(--dsw-bg-surface)"
                  stroke="var(--dsw-border-subtle)"
                />
                <text x={lx} y={ly + 4} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="10.5">
                  {edge.label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {[...nodes.values()].map((node) => {
        const pos = positions.get(node.id)
        if (pos === undefined) return null
        const x = pos.x + shiftX
        const y = pos.y + shiftY
        const cx = x + pos.w / 2
        const cy = y + pos.h / 2
        const clsName = nodeClasses.get(node.id) ?? node.className
        const merged = mergeNodeStyle(clsName !== undefined ? classDefs.get(clsName) : undefined, nodeStyles.get(node.id))
        const fill = merged.fill ?? 'var(--dsw-bg-elevated)'
        const stroke = merged.stroke ?? 'var(--dsw-border-strong)'
        const textColor = merged.color ?? 'var(--dsw-text-1)'
        const strokeWidth = merged.strokeWidth ?? '1.25'
        const strokeDasharray = merged.strokeDasharray

        if (node.shape === 'start-dot') {
          return (
            <g key={node.id}>
              <circle cx={cx} cy={cy} r="9" fill="var(--dsw-accent)" />
            </g>
          )
        }
        if (node.shape === 'end-dot') {
          return (
            <g key={node.id}>
              <circle cx={cx} cy={cy} r="11" fill="none" stroke="var(--dsw-accent)" strokeWidth="2" />
              <circle cx={cx} cy={cy} r="6" fill="var(--dsw-accent)" />
            </g>
          )
        }

        const display = clampText(node.label, 24)
        let shapeEl: ReactNode
        if (node.shape === 'diamond') {
          shapeEl = (
            <polygon
              points={`${cx},${y - 2} ${x + pos.w + 2},${cy} ${cx},${y + pos.h + 2} ${x - 2},${cy}`}
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray={strokeDasharray}
            />
          )
        } else if (node.shape === 'hexagon') {
          const inset = 14
          shapeEl = (
            <polygon
              points={`${x + inset},${y} ${x + pos.w - inset},${y} ${x + pos.w},${cy} ${x + pos.w - inset},${y + pos.h} ${x + inset},${y + pos.h} ${x},${cy}`}
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray={strokeDasharray}
            />
          )
        } else if (node.shape === 'circle' || node.shape === 'double-circle') {
          const r = pos.w / 2
          shapeEl = (
            <>
              <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={strokeDasharray} />
              {node.shape === 'double-circle' && (
                <circle cx={cx} cy={cy} r={Math.max(4, r - 4)} fill="none" stroke={stroke} strokeWidth="1.2" />
              )}
            </>
          )
        } else if (node.shape === 'cylinder') {
          const ry = 7
          const rx = pos.w / 2
          const bodyTop = y + ry
          const bodyBottom = y + pos.h - ry
          shapeEl = (
            <>
              <path
                d={`M ${x} ${bodyTop} L ${x} ${bodyBottom} A ${rx} ${ry} 0 0 0 ${x + pos.w} ${bodyBottom} L ${x + pos.w} ${bodyTop}`}
                fill={fill}
                stroke={stroke}
                strokeWidth={strokeWidth}
              />
              <ellipse cx={cx} cy={bodyTop} rx={rx} ry={ry} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
            </>
          )
        } else if (node.shape === 'subroutine') {
          shapeEl = (
            <>
              <rect x={x} y={y} width={pos.w} height={pos.h} rx="6" fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
              <line x1={x + 10} y1={y} x2={x + 10} y2={y + pos.h} stroke={stroke} strokeWidth="1.2" />
              <line x1={x + pos.w - 10} y1={y} x2={x + pos.w - 10} y2={y + pos.h} stroke={stroke} strokeWidth="1.2" />
            </>
          )
        } else {
          const rx = node.shape === 'stadium' ? pos.h / 2 : node.shape === 'round' ? 12 : 6
          shapeEl = (
            <rect
              x={x}
              y={y}
              width={pos.w}
              height={pos.h}
              rx={rx}
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray={strokeDasharray}
            />
          )
        }

        return (
          <g key={node.id} data-mermaid-node={node.id} data-mermaid-shape={node.shape}>
            {shapeEl}
            <text
              x={cx}
              y={node.shape === 'cylinder' ? cy + 7 : cy + 4}
              textAnchor="middle"
              fill={textColor}
              fontSize="12"
              fontWeight="500"
            >
              {display}
            </text>
          </g>
        )
      })}
    </svg>
  )

  return { kind: diagramKind, width: totalW, height: totalH, svg }
}

function renderMermaidFlowchart(source: string, prefixId: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  const header = lines[0] ?? ''
  const dirMatch = /^(?:flowchart|graph)\s*(TD|TB|LR|RL|BT)?\b/i.exec(header)
  if (dirMatch === null) return undefined
  const rawDir = (dirMatch[1] ?? 'TD').toUpperCase()
  const dir: FlowGraphModel['dir'] = rawDir === 'TB' || rawDir === 'LR' || rawDir === 'RL' || rawDir === 'BT' ? rawDir : 'TD'

  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const subgraphs = new Map<string, FlowSubgraph>()
  const classDefs = new Map<string, NodeStyle>()
  const nodeStyles = new Map<string, NodeStyle>()
  const nodeClasses = new Map<string, string>()
  const sgStack: FlowSubgraph[] = []
  let sgCounter = 0

  const ensureNode = (raw: string): string | undefined => {
    const parsed = parseFlowNodeToken(raw)
    if (parsed === undefined) return undefined
    const activeSg = sgStack[sgStack.length - 1]
    const existing = nodes.get(parsed.id)
    if (existing === undefined) {
      nodes.set(parsed.id, {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        subgraphId: activeSg?.id,
        className: parsed.className,
      })
      if (activeSg !== undefined) activeSg.nodeIds.push(parsed.id)
    } else {
      const upgradedLabel = existing.label === existing.id && parsed.label !== parsed.id ? parsed.label : existing.label
      const upgradedShape = existing.shape === 'rect' && parsed.shape !== 'rect' ? parsed.shape : existing.shape
      const upgradedSg = existing.subgraphId ?? activeSg?.id
      if (existing.subgraphId === undefined && activeSg !== undefined) {
        activeSg.nodeIds.push(parsed.id)
      }
      nodes.set(parsed.id, {
        id: existing.id,
        label: upgradedLabel,
        shape: upgradedShape,
        subgraphId: upgradedSg,
        className: parsed.className ?? existing.className,
      })
    }
    if (parsed.className !== undefined) nodeClasses.set(parsed.id, parsed.className)
    return parsed.id
  }

  for (const rawLine of lines.slice(1)) {
    for (const stmt of splitFlowStatements(rawLine)) {
      if (/^direction\s+(?:TD|TB|LR|RL|BT)\b/i.test(stmt)) continue
      if (/^end$/i.test(stmt)) {
        sgStack.pop()
        continue
      }
      const sgMatch = /^subgraph\s+(.*)$/i.exec(stmt)
      if (sgMatch?.[1] !== undefined) {
        const rest = sgMatch[1].trim()
        const idTitle = /^([A-Za-z0-9_.-]+)\s*\[\s*([^\]]+?)\s*\]$/.exec(rest)
        sgCounter += 1
        const id = idTitle?.[1] ?? `sg_${sgCounter}`
        const title = (idTitle?.[2] ?? rest).replace(/^["']|["']$/g, '').trim() || id
        openSubgraph(subgraphs, sgStack, id, title)
        continue
      }
      const classDefMatch = /^classDef\s+([a-z0-9_-]+)\s+(.+)$/i.exec(stmt)
      if (classDefMatch?.[1] !== undefined && classDefMatch[2] !== undefined) {
        classDefs.set(classDefMatch[1], parseSafeStyleProps(classDefMatch[2]))
        continue
      }
      const styleMatch = /^style\s+([a-z0-9_.-]+)\s+(.+)$/i.exec(stmt)
      if (styleMatch?.[1] !== undefined && styleMatch[2] !== undefined) {
        nodeStyles.set(styleMatch[1], parseSafeStyleProps(styleMatch[2]))
        continue
      }
      const classAssign = /^class\s+([a-z0-9_.,\s-]+?)\s+([a-z0-9_-]+)$/i.exec(stmt)
      if (classAssign?.[1] !== undefined && classAssign[2] !== undefined) {
        for (const nid of classAssign[1].split(',').map(s => s.trim()).filter(Boolean)) {
          nodeClasses.set(nid, classAssign[2])
        }
        continue
      }
      if (/^(?:linkStyle|click)\b/i.test(stmt)) continue

      const chained = parseChainedFlowLine(stmt)
      if (chained !== undefined) {
        for (let i = 0; i < chained.edges.length; i += 1) {
          const fromGroup = chained.groups[i]
          const toGroup = chained.groups[i + 1]
          const edgeMeta = chained.edges[i]
          if (fromGroup === undefined || toGroup === undefined || edgeMeta === undefined) continue
          for (const rawFrom of fromGroup) {
            const fromId = ensureNode(rawFrom)
            if (fromId === undefined) continue
            for (const rawTo of toGroup) {
              const toId = ensureNode(rawTo)
              if (toId === undefined) continue
              edges.push({
                from: fromId,
                to: toId,
                label: edgeMeta.label,
                dashed: edgeMeta.op.includes('.'),
                thick: edgeMeta.op.includes('='),
                bidirectional: edgeMeta.op === '<-->',
                arrowless: edgeMeta.op === '---',
              })
            }
          }
        }
        continue
      }
      ensureNode(stmt)
    }
  }

  return renderFlowGraphSvg(
    { dir, nodes, edges, subgraphs, classDefs, nodeStyles, nodeClasses, diagramKind: 'flowchart' },
    prefixId,
  )
}

/* -------------------------------------------------------------------------- */
/*  2. Sequence Diagram (actors, activations, notes, loop/alt/opt blocks)     */
/* -------------------------------------------------------------------------- */

interface SeqParticipant {
  readonly id: string
  readonly label: string
  readonly isActor: boolean
}

type SeqEvent =
  | {
    readonly kind: 'message'
    readonly from: string
    readonly to: string
    readonly text: string
    readonly dashed: boolean
    readonly cross: boolean
    readonly number?: number | undefined
  }
  | {
    readonly kind: 'note'
    readonly placement: 'left' | 'right' | 'over'
    readonly targets: readonly string[]
    readonly text: string
  }

interface SeqBlockFrame {
  readonly kind: string
  readonly label: string
  readonly startRow: number
  endRow: number
  readonly dividers: { readonly row: number; readonly label: string }[]
  readonly depth: number
}

interface SeqActivation {
  readonly participant: string
  readonly startRow: number
  endRow: number
}

function renderMermaidSequence(source: string, prefixId: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^sequenceDiagram\b/i.test(lines[0] ?? '')) return undefined

  const participants: SeqParticipant[] = []
  const seen = new Map<string, SeqParticipant>()
  const addParticipant = (id: string, label?: string, isActor = false): void => {
    const existing = seen.get(id)
    if (existing === undefined) {
      const created: SeqParticipant = { id, label: label ?? id, isActor }
      seen.set(id, created)
      participants.push(created)
    } else if (label !== undefined && existing.label === existing.id) {
      const idx = participants.indexOf(existing)
      const updated: SeqParticipant = { id, label, isActor: existing.isActor || isActor }
      seen.set(id, updated)
      if (idx >= 0) participants[idx] = updated
    }
  }

  let autoNumber = false
  let msgSeq = 0
  const events: SeqEvent[] = []
  const frames: SeqBlockFrame[] = []
  const openFrames: SeqBlockFrame[] = []
  const activations: SeqActivation[] = []
  const openActivations = new Map<string, SeqActivation[]>()

  const startActivation = (participant: string, row: number): void => {
    const act: SeqActivation = { participant, startRow: row, endRow: row }
    activations.push(act)
    const stack = openActivations.get(participant) ?? []
    stack.push(act)
    openActivations.set(participant, stack)
  }

  const endActivation = (participant: string, row: number): void => {
    const stack = openActivations.get(participant)
    const active = stack?.pop()
    if (active !== undefined) active.endRow = Math.max(active.startRow, row)
  }

  for (const line of lines.slice(1)) {
    if (/^autonumber\b/i.test(line)) {
      autoNumber = true
      continue
    }
    const pMatch = /^(participant|actor)\s+([a-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line)
    if (pMatch?.[1] !== undefined && pMatch[2] !== undefined) {
      addParticipant(pMatch[2], pMatch[3]?.trim(), pMatch[1].toLowerCase() === 'actor')
      continue
    }
    const actMatch = /^(activate|deactivate)\s+([a-z0-9_.-]+)$/i.exec(line)
    if (actMatch?.[1] !== undefined && actMatch[2] !== undefined) {
      addParticipant(actMatch[2])
      if (actMatch[1].toLowerCase() === 'activate') {
        startActivation(actMatch[2], Math.max(0, events.length - 1))
      } else {
        endActivation(actMatch[2], Math.max(0, events.length - 1))
      }
      continue
    }
    const blockStart = /^(loop|alt|opt|par|critical|break|rect)\s*(.*)$/i.exec(line)
    if (blockStart?.[1] !== undefined) {
      const frame: SeqBlockFrame = {
        kind: blockStart[1].toLowerCase(),
        label: (blockStart[2] ?? '').trim(),
        startRow: events.length,
        endRow: events.length,
        dividers: [],
        depth: openFrames.length,
      }
      frames.push(frame)
      openFrames.push(frame)
      continue
    }
    const dividerMatch = /^(else|and|option)\s*(.*)$/i.exec(line)
    if (dividerMatch?.[1] !== undefined) {
      const top = openFrames[openFrames.length - 1]
      if (top !== undefined) {
        top.dividers.push({ row: events.length, label: (dividerMatch[2] ?? '').trim() })
      }
      continue
    }
    if (/^end$/i.test(line)) {
      const closed = openFrames.pop()
      if (closed !== undefined) closed.endRow = Math.max(closed.startRow, events.length - 1)
      continue
    }
    const noteMatch = /^Note\s+(left of|right of|over)\s+([a-z0-9_.,\s-]+?)\s*:\s*(.+)$/i.exec(line)
    if (noteMatch?.[1] !== undefined && noteMatch[2] !== undefined && noteMatch[3] !== undefined) {
      const rawPlace = noteMatch[1].toLowerCase()
      const placement: 'left' | 'right' | 'over' = rawPlace.startsWith('left')
        ? 'left'
        : rawPlace.startsWith('right')
          ? 'right'
          : 'over'
      const targets = noteMatch[2].split(',').map(s => s.trim()).filter(Boolean)
      for (const target of targets) addParticipant(target)
      events.push({ kind: 'note', placement, targets, text: noteMatch[3].trim() })
      continue
    }
    const mMatch = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))([+-])?\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line)
    if (mMatch !== null) {
      const [, from, arrow, mod, to, text] = mMatch
      if (from !== undefined && arrow !== undefined && to !== undefined && text !== undefined) {
        addParticipant(from)
        addParticipant(to)
        msgSeq += 1
        const rowIndex = events.length
        events.push({
          kind: 'message',
          from,
          to,
          text: text.trim(),
          dashed: arrow.startsWith('--'),
          cross: arrow.endsWith('x'),
          number: autoNumber ? msgSeq : undefined,
        })
        if (mod === '+') startActivation(to, rowIndex)
        else if (mod === '-') endActivation(from, rowIndex)
      }
    }
  }

  for (const frame of openFrames) frame.endRow = Math.max(frame.startRow, events.length - 1)
  for (const stack of openActivations.values()) {
    for (const act of stack) act.endRow = Math.max(act.startRow, events.length - 1)
  }
  if (participants.length === 0) return undefined

  const colW = 166
  const padX = 44
  const padTop = 26
  const headH = 48
  const rowH = 48
  const width = padX * 2 + participants.length * colW
  const bodyTop = padTop + headH + 16
  const height = bodyTop + Math.max(1, events.length) * rowH + 46
  const xOf = new Map<string, number>()
  participants.forEach((p, idx) => { xOf.set(p.id, padX + idx * colW + colW / 2) })
  const rowY = (r: number): number => bodyTop + r * rowH + 22
  const arrowId = `${prefixId}-seq-arr`

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="sequence">
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-accent)" />
        </marker>
      </defs>

      {frames.map((frame, fIdx) => {
        const inset = 14 + frame.depth * 10
        const yTop = bodyTop + frame.startRow * rowH - 8
        const yBot = bodyTop + (frame.endRow + 1) * rowH + 4
        const h = Math.max(36, yBot - yTop)
        const tagW = Math.max(44, estimateTextWidth(frame.kind, 7.2) + 16)
        return (
          <g key={`frame-${fIdx}`} data-mermaid-block={frame.kind}>
            <rect
              x={inset}
              y={yTop}
              width={width - inset * 2}
              height={h}
              rx="8"
              fill="color-mix(in srgb, var(--dsw-accent) 4%, transparent)"
              stroke="var(--dsw-border-default)"
              strokeWidth="1.2"
            />
            <path
              d={`M ${inset} ${yTop} H ${inset + tagW} L ${inset + tagW + 8} ${yTop + 10} L ${inset + tagW} ${yTop + 20} H ${inset} Z`}
              fill="var(--dsw-bg-elevated)"
              stroke="var(--dsw-border-default)"
              strokeWidth="1"
            />
            <text x={inset + 8} y={yTop + 14} fill="var(--dsw-accent-text)" fontSize="10.5" fontWeight="700">
              {frame.kind}
            </text>
            {frame.label !== '' && (
              <text x={inset + tagW + 14} y={yTop + 14} fill="var(--dsw-text-2)" fontSize="10.5" fontWeight="500">
                {`[${frame.label}]`}
              </text>
            )}
            {frame.dividers.map((div, dIdx) => {
              const dy = bodyTop + div.row * rowH - 2
              return (
                <g key={`div-${dIdx}`}>
                  <line
                    x1={inset}
                    y1={dy}
                    x2={width - inset}
                    y2={dy}
                    stroke="var(--dsw-border-default)"
                    strokeDasharray="4 4"
                  />
                  {div.label !== '' && (
                    <text x={inset + 10} y={dy + 13} fill="var(--dsw-text-3)" fontSize="10">
                      {`[${div.label}]`}
                    </text>
                  )}
                </g>
              )
            })}
          </g>
        )
      })}

      {participants.map((p) => {
        const cx = xOf.get(p.id)
        if (cx === undefined) return null
        return (
          <g key={p.id}>
            <line
              x1={cx}
              y1={padTop + headH}
              x2={cx}
              y2={height - 20}
              stroke="var(--dsw-border-default)"
              strokeDasharray="4 4"
            />
            {p.isActor ? (
              <g data-mermaid-actor={p.id}>
                <circle cx={cx} cy={padTop + 9} r="6" fill="var(--dsw-bg-elevated)" stroke="var(--dsw-accent)" strokeWidth="1.5" />
                <path
                  d={`M ${cx} ${padTop + 15} V ${padTop + 26} M ${cx - 9} ${padTop + 19} H ${cx + 9} M ${cx} ${padTop + 26} L ${cx - 7} ${padTop + 34} M ${cx} ${padTop + 26} L ${cx + 7} ${padTop + 34}`}
                  stroke="var(--dsw-accent)"
                  strokeWidth="1.5"
                  fill="none"
                  strokeLinecap="round"
                />
                <text x={cx} y={padTop + 46} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="11.5" fontWeight="600">
                  {clampText(p.label, 18)}
                </text>
              </g>
            ) : (
              <g>
                <rect
                  x={cx - 62}
                  y={padTop + 6}
                  width="124"
                  height="34"
                  rx="8"
                  fill="var(--dsw-bg-elevated)"
                  stroke="var(--dsw-border-strong)"
                  strokeWidth="1.3"
                />
                <text x={cx} y={padTop + 27} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="12" fontWeight="600">
                  {clampText(p.label, 16)}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {activations.map((act, idx) => {
        const cx = xOf.get(act.participant)
        if (cx === undefined) return null
        const y1 = rowY(act.startRow) - 4
        const y2 = rowY(act.endRow) + 12
        return (
          <rect
            key={`act-${idx}`}
            x={cx - 5}
            y={y1}
            width="10"
            height={Math.max(18, y2 - y1)}
            rx="3"
            fill="color-mix(in srgb, var(--dsw-accent) 26%, var(--dsw-bg-surface))"
            stroke="var(--dsw-accent)"
            strokeWidth="1.2"
            data-mermaid-activation={act.participant}
          />
        )
      })}

      {events.map((ev, idx) => {
        const y = rowY(idx)
        if (ev.kind === 'note') {
          const xs = ev.targets.map(id => xOf.get(id)).filter((v): v is number => v !== undefined)
          const minX = xs.length > 0 ? Math.min(...xs) : padX + 40
          const maxX = xs.length > 0 ? Math.max(...xs) : padX + 120
          const noteW = Math.max(112, estimateTextWidth(ev.text, 6.6) + 22, maxX - minX + 40)
          const x = ev.placement === 'left'
            ? Math.max(12, minX - noteW - 14)
            : ev.placement === 'right'
              ? Math.min(width - noteW - 12, maxX + 14)
              : (minX + maxX) / 2 - noteW / 2
          return (
            <g key={`note-${idx}`} data-mermaid-note="true">
              <rect
                x={x}
                y={y - 14}
                width={noteW}
                height="28"
                rx="6"
                fill="var(--dsw-warn-bg)"
                stroke="var(--dsw-warn-border)"
                strokeWidth="1.2"
              />
              <text x={x + noteW / 2} y={y + 4} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="11">
                {clampText(ev.text, 34)}
              </text>
            </g>
          )
        }
        const x1 = xOf.get(ev.from)
        const x2 = xOf.get(ev.to)
        if (x1 === undefined || x2 === undefined) return null
        const label = ev.number !== undefined ? `${ev.number}. ${ev.text}` : ev.text
        if (ev.from === ev.to) {
          return (
            <g key={`msg-${idx}`}>
              <path
                d={`M ${x1} ${y - 6} H ${x1 + 42} V ${y + 12} H ${x1 + 4}`}
                fill="none"
                stroke="var(--dsw-accent)"
                strokeWidth="1.6"
                strokeDasharray={ev.dashed ? '4 4' : undefined}
                markerEnd={`url(#${arrowId})`}
              />
              <text x={x1 + 48} y={y + 6} fill="var(--dsw-text-2)" fontSize="11">
                {clampText(label, 28)}
              </text>
            </g>
          )
        }
        return (
          <g key={`msg-${idx}`}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke="var(--dsw-accent)"
              strokeWidth="1.6"
              strokeDasharray={ev.dashed ? '4 4' : undefined}
              markerEnd={ev.cross ? undefined : `url(#${arrowId})`}
            />
            {ev.cross && (
              <path
                d={`M ${x2 - 5} ${y - 5} L ${x2 + 5} ${y + 5} M ${x2 + 5} ${y - 5} L ${x2 - 5} ${y + 5}`}
                stroke="var(--dsw-danger-fg)"
                strokeWidth="1.8"
              />
            )}
            <text x={(x1 + x2) / 2} y={y - 7} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">
              {clampText(label, 34)}
            </text>
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'sequence', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  3. State Diagram / stateDiagram-v2 (with composite states)                */
/* -------------------------------------------------------------------------- */

function renderMermaidState(source: string, prefixId: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^stateDiagram(?:-v2)?\b/i.test(lines[0] ?? '')) return undefined

  let dir: FlowGraphModel['dir'] = 'TD'
  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const subgraphs = new Map<string, FlowSubgraph>()
  const sgStack: FlowSubgraph[] = []
  let startCount = 0
  let endCount = 0

  const ensureStateNode = (rawId: string, labelOverride?: string): string => {
    const activeSg = sgStack[sgStack.length - 1]
    if (rawId === '[*]') {
      // Caller resolves start vs end specifically; fallback treated as start.
      startCount += 1
      const id = `start_${startCount}`
      nodes.set(id, { id, label: '', shape: 'start-dot', subgraphId: activeSg?.id })
      if (activeSg !== undefined) activeSg.nodeIds.push(id)
      return id
    }
    const existing = nodes.get(rawId)
    if (existing === undefined) {
      nodes.set(rawId, {
        id: rawId,
        label: labelOverride ?? rawId,
        shape: 'round',
        subgraphId: activeSg?.id,
      })
      if (activeSg !== undefined) activeSg.nodeIds.push(rawId)
    } else if (labelOverride !== undefined) {
      nodes.set(rawId, { ...existing, label: labelOverride })
    }
    return rawId
  }

  for (const line of lines.slice(1)) {
    const dirMatch = /^direction\s+(TD|TB|LR|RL|BT)\b/i.exec(line)
    if (dirMatch?.[1] !== undefined) {
      const upper = dirMatch[1].toUpperCase()
      if (upper === 'TD' || upper === 'TB' || upper === 'LR' || upper === 'RL' || upper === 'BT') dir = upper
      continue
    }
    if (line === '}') {
      sgStack.pop()
      continue
    }
    const compositeMatch = /^state\s+(?:"([^"]+)"\s+as\s+)?([a-z0-9_.-]+)\s*\{$/i.exec(line)
    if (compositeMatch?.[2] !== undefined) {
      const id = compositeMatch[2]
      const title = compositeMatch[1]?.trim() ?? id
      openSubgraph(subgraphs, sgStack, id, title)
      continue
    }
    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([a-z0-9_.-]+)$/i.exec(line)
    if (aliasMatch?.[1] !== undefined && aliasMatch[2] !== undefined) {
      ensureStateNode(aliasMatch[2], aliasMatch[1].trim())
      continue
    }
    const transMatch = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line)
    if (transMatch?.[1] !== undefined && transMatch[2] !== undefined) {
      const activeSg = sgStack[sgStack.length - 1]
      let fromId: string
      if (transMatch[1] === '[*]') {
        startCount += 1
        fromId = `start_${startCount}`
        nodes.set(fromId, { id: fromId, label: '', shape: 'start-dot', subgraphId: activeSg?.id })
        if (activeSg !== undefined) activeSg.nodeIds.push(fromId)
      } else {
        fromId = ensureStateNode(transMatch[1])
      }
      let toId: string
      if (transMatch[2] === '[*]') {
        endCount += 1
        toId = `end_${endCount}`
        nodes.set(toId, { id: toId, label: '', shape: 'end-dot', subgraphId: activeSg?.id })
        if (activeSg !== undefined) activeSg.nodeIds.push(toId)
      } else {
        toId = ensureStateNode(transMatch[2])
      }
      edges.push({
        from: fromId,
        to: toId,
        label: transMatch[3]?.trim() || undefined,
        dashed: false,
        thick: false,
        bidirectional: false,
        arrowless: false,
      })
      continue
    }
    const descMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line)
    if (descMatch?.[1] !== undefined && descMatch[2] !== undefined) {
      ensureStateNode(descMatch[1], `${descMatch[1]}: ${descMatch[2].trim()}`)
    }
  }

  return renderFlowGraphSvg(
    {
      dir,
      nodes,
      edges,
      subgraphs,
      classDefs: new Map(),
      nodeStyles: new Map(),
      nodeClasses: new Map(),
      diagramKind: 'state',
    },
    prefixId,
  )
}

/* -------------------------------------------------------------------------- */
/*  4. Gantt Chart                                                            */
/* -------------------------------------------------------------------------- */

interface GanttTask {
  readonly id?: string | undefined
  readonly name: string
  readonly section: string
  readonly status: 'done' | 'active' | 'crit' | 'milestone' | 'normal'
  readonly startDay: number
  readonly endDay: number
}

function parseIsoDay(raw: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (m === null) return undefined
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : undefined
}

function parseDurationDays(raw: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(d|w|h|m)$/i.exec(raw.trim())
  if (m === null) return undefined
  const val = Number(m[1])
  if (!Number.isFinite(val)) return undefined
  const unit = (m[2] ?? 'd').toLowerCase()
  if (unit === 'w') return val * 7
  if (unit === 'h') return Math.max(0.25, val / 24)
  if (unit === 'm') return val * 30
  return val
}

function formatDayTick(dayNumber: number, isEpochDate: boolean): string {
  if (!isEpochDate) return `+${Math.round(dayNumber)}`
  const date = new Date(dayNumber * 86_400_000)
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

function renderMermaidGantt(source: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^gantt\b/i.test(lines[0] ?? '')) return undefined

  let title: string | undefined
  let currentSection = ''
  const tasks: GanttTask[] = []
  const endById = new Map<string, number>()
  let cursorDay = 0
  let usesCalendarDates = false

  for (const line of lines.slice(1)) {
    const titleMatch = /^title\s+(.+)$/i.exec(line)
    if (titleMatch?.[1] !== undefined) {
      title = titleMatch[1].trim()
      continue
    }
    const secMatch = /^section\s+(.+)$/i.exec(line)
    if (secMatch?.[1] !== undefined) {
      currentSection = secMatch[1].trim()
      continue
    }
    if (/^(?:dateFormat|axisFormat|excludes|includes|todayMarker|tickInterval|weekday)\b/i.test(line)) continue

    const colon = line.indexOf(':')
    if (colon === -1) continue
    const name = line.slice(0, colon).trim()
    const metaParts = line.slice(colon + 1).split(',').map(s => s.trim()).filter(Boolean)
    if (name === '' || metaParts.length === 0) continue

    let status: GanttTask['status'] = 'normal'
    let id: string | undefined
    let startDay: number | undefined
    let endDay: number | undefined
    let durationDays: number | undefined

    for (const part of metaParts) {
      const lower = part.toLowerCase()
      if (lower === 'done' || lower === 'active' || lower === 'crit' || lower === 'milestone') {
        if (status === 'normal' || lower === 'milestone' || lower === 'crit') status = lower
        continue
      }
      const afterMatch = /^after\s+([a-z0-9_.-]+)$/i.exec(part)
      if (afterMatch?.[1] !== undefined) {
        startDay = endById.get(afterMatch[1]) ?? cursorDay
        continue
      }
      const parsedDate = parseIsoDay(part)
      if (parsedDate !== undefined) {
        usesCalendarDates = true
        if (startDay === undefined) startDay = parsedDate
        else endDay = parsedDate
        continue
      }
      const dur = parseDurationDays(part)
      if (dur !== undefined) {
        durationDays = dur
        continue
      }
      if (/^[A-Za-z0-9_.-]+$/.test(part) && id === undefined) {
        id = part
      }
    }

    const resolvedStart = startDay ?? cursorDay
    const resolvedEnd = endDay !== undefined
      ? Math.max(resolvedStart + (status === 'milestone' ? 0 : 0.5), endDay)
      : resolvedStart + (status === 'milestone' ? 0 : (durationDays ?? 3))

    tasks.push({ id, name, section: currentSection, status, startDay: resolvedStart, endDay: resolvedEnd })
    if (id !== undefined) endById.set(id, resolvedEnd)
    cursorDay = Math.max(cursorDay, resolvedEnd)
  }

  if (tasks.length === 0) return undefined

  const minDay = Math.min(...tasks.map(t => t.startDay))
  const maxDay = Math.max(minDay + 1, ...tasks.map(t => Math.max(t.endDay, t.startDay + 1)))
  const span = maxDay - minDay

  const labelColW = 168
  const plotW = 460
  const padRight = 28
  const width = labelColW + plotW + padRight
  const titleH = title !== undefined ? 30 : 8
  const axisH = 26
  const rowH = 30
  const height = titleH + axisH + tasks.length * rowH + 22
  const xFor = (day: number): number => labelColW + ((day - minDay) / span) * plotW

  const ticks = 5
  const tickValues = Array.from({ length: ticks + 1 }, (_, i) => minDay + (span * i) / ticks)

  const barFill = (st: GanttTask['status']): string => {
    switch (st) {
      case 'done': return 'var(--dsw-success-fg)'
      case 'active': return 'var(--dsw-accent)'
      case 'crit': return 'var(--dsw-danger-fg)'
      case 'milestone': return 'var(--dsw-warn-fg)'
      default: return 'var(--dsw-accent-text)'
    }
  }

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="gantt">
      {title !== undefined && (
        <text x={width / 2} y="20" textAnchor="middle" fill="var(--dsw-text-1)" fontSize="13.5" fontWeight="600">
          {title}
        </text>
      )}
      {tickValues.map((day, i) => {
        const tx = xFor(day)
        return (
          <g key={`tick-${i}`}>
            <line
              x1={tx}
              y1={titleH + axisH}
              x2={tx}
              y2={height - 14}
              stroke="var(--dsw-border-subtle)"
              strokeDasharray="3 3"
            />
            <text x={tx} y={titleH + 17} textAnchor="middle" fill="var(--dsw-text-3)" fontSize="10.5">
              {formatDayTick(day, usesCalendarDates)}
            </text>
          </g>
        )
      })}
      <line x1={labelColW} y1={titleH + axisH} x2={width - padRight} y2={titleH + axisH} stroke="var(--dsw-border-default)" />
      {tasks.map((task, idx) => {
        const y = titleH + axisH + idx * rowH
        const prevSec = idx > 0 ? tasks[idx - 1]?.section : undefined
        const showSec = task.section !== '' && task.section !== prevSec
        const x1 = xFor(task.startDay)
        const x2 = xFor(task.endDay)
        const barW = Math.max(8, x2 - x1)
        const fill = barFill(task.status)
        return (
          <g key={`task-${idx}`} data-gantt-status={task.status}>
            {idx % 2 === 1 && (
              <rect x="8" y={y} width={width - 16} height={rowH} rx="4" fill="var(--dsw-bg-subtle)" opacity="0.6" />
            )}
            <text x="14" y={y + 19} fill="var(--dsw-text-1)" fontSize="11.5" fontWeight={showSec ? '600' : '400'}>
              {clampText(showSec ? `${task.section} · ${task.name}` : task.name, 22)}
            </text>
            {task.status === 'milestone' ? (
              <polygon
                points={`${x1},${y + 7} ${x1 + 8},${y + 15} ${x1},${y + 23} ${x1 - 8},${y + 15}`}
                fill={fill}
              />
            ) : (
              <rect x={x1} y={y + 6} width={barW} height="18" rx="5" fill={fill} />
            )}
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'gantt', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  5. Pie Chart                                                              */
/* -------------------------------------------------------------------------- */

function renderMermaidPie(source: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  const header = lines[0] ?? ''
  if (!/^pie\b/i.test(header)) return undefined

  let title: string | undefined
  const inlineTitle = /^pie(?:\s+showData)?\s+title\s+(.+)$/i.exec(header)
  if (inlineTitle?.[1] !== undefined) title = inlineTitle[1].trim()

  const slices: { readonly label: string; readonly value: number }[] = []
  for (const line of lines.slice(1)) {
    const tMatch = /^title\s+(.+)$/i.exec(line)
    if (tMatch?.[1] !== undefined) {
      title = tMatch[1].trim()
      continue
    }
    const sMatch = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line)
    if (sMatch?.[1] !== undefined && sMatch[2] !== undefined) {
      const value = Number(sMatch[2])
      if (Number.isFinite(value) && value > 0) {
        slices.push({ label: sMatch[1].trim(), value })
      }
    }
  }
  if (slices.length === 0) return undefined

  const total = slices.reduce((sum, s) => sum + s.value, 0)
  const radius = 84
  const cx = 114
  const topOffset = title !== undefined ? 36 : 16
  const cy = topOffset + radius + 8
  const legendX = 232
  const legendRowH = 24
  const width = 440
  const height = Math.max(cy + radius + 24, topOffset + slices.length * legendRowH + 28)

  let startAngle = -Math.PI / 2
  const arcs = slices.map((slice, idx) => {
    const frac = slice.value / total
    const sweep = frac * Math.PI * 2
    const endAngle = startAngle + sweep
    const x1 = cx + radius * Math.cos(startAngle)
    const y1 = cy + radius * Math.sin(startAngle)
    const x2 = cx + radius * Math.cos(endAngle)
    const y2 = cy + radius * Math.sin(endAngle)
    const largeArc = sweep > Math.PI ? 1 : 0
    const d = `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`
    startAngle = endAngle
    return {
      ...slice,
      pct: Math.round(frac * 1000) / 10,
      color: paletteColor(idx),
      d,
      fullCircle: slices.length === 1,
    }
  })

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="pie">
      {title !== undefined && (
        <text x={width / 2} y="22" textAnchor="middle" fill="var(--dsw-text-1)" fontSize="13.5" fontWeight="600">
          {title}
        </text>
      )}
      {arcs.map((arc, idx) => (
        <g key={`slice-${idx}`} data-pie-slice={arc.label}>
          {arc.fullCircle ? (
            <circle cx={cx} cy={cy} r={radius} fill={arc.color} stroke="var(--dsw-bg-surface)" strokeWidth="2" />
          ) : (
            <path d={arc.d} fill={arc.color} stroke="var(--dsw-bg-surface)" strokeWidth="2" />
          )}
          <title>{`${arc.label}: ${arc.value.toLocaleString('en-US')} (${arc.pct}%)`}</title>
        </g>
      ))}
      {arcs.map((arc, idx) => {
        const y = topOffset + 16 + idx * legendRowH
        return (
          <g key={`leg-${idx}`}>
            <rect x={legendX} y={y - 9} width="12" height="12" rx="3" fill={arc.color} />
            <text x={legendX + 18} y={y + 1} fill="var(--dsw-text-1)" fontSize="11.5" fontWeight="500">
              {clampText(arc.label, 18)}
            </text>
            <text x={width - 14} y={y + 1} textAnchor="end" fill="var(--dsw-text-3)" fontSize="11">
              {`${arc.value.toLocaleString('en-US')} (${arc.pct}%)`}
            </text>
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'pie', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  6. Entity-Relationship Diagram (erDiagram)                                */
/* -------------------------------------------------------------------------- */

interface ErAttribute {
  readonly type: string
  readonly name: string
  readonly key?: string | undefined
}

interface ErEntity {
  readonly name: string
  readonly attributes: ErAttribute[]
}

interface ErRelation {
  readonly from: string
  readonly to: string
  readonly leftCard: string
  readonly rightCard: string
  readonly dashed: boolean
  readonly label: string
}

function renderMermaidEr(source: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^erDiagram\b/i.test(lines[0] ?? '')) return undefined

  const entities = new Map<string, ErEntity>()
  const relations: ErRelation[] = []
  const ensureEntity = (name: string): ErEntity => {
    let ent = entities.get(name)
    if (ent === undefined) {
      ent = { name, attributes: [] }
      entities.set(name, ent)
    }
    return ent
  }

  let activeEntity: ErEntity | undefined
  for (const line of lines.slice(1)) {
    if (activeEntity !== undefined) {
      if (line === '}') {
        activeEntity = undefined
        continue
      }
      const attrMatch = /^([A-Za-z0-9_<>\[\]-]+)\s+([A-Za-z0-9_-]+)(?:\s+(PK|FK|UK))?/.exec(line)
      if (attrMatch?.[1] !== undefined && attrMatch[2] !== undefined) {
        activeEntity.attributes.push({ type: attrMatch[1], name: attrMatch[2], key: attrMatch[3] })
      }
      continue
    }
    const blockStart = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line)
    if (blockStart?.[1] !== undefined) {
      activeEntity = ensureEntity(blockStart[1])
      continue
    }
    const relMatch = /^([A-Za-z0-9_-]+)\s+([|}o]{2})(--|\.\.)([|{o]{2})\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line)
    if (relMatch !== null) {
      const [, from, leftCard, connector, rightCard, to, rawLabel] = relMatch
      if (from && leftCard && connector && rightCard && to && rawLabel) {
        ensureEntity(from)
        ensureEntity(to)
        relations.push({
          from,
          to,
          leftCard,
          rightCard,
          dashed: connector === '..',
          label: rawLabel.replace(/^["']|["']$/g, '').trim(),
        })
      }
    }
  }
  if (entities.size === 0) return undefined

  const list = [...entities.values()]
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(list.length))))
  const cardW = 190
  const gapX = 76
  const gapY = 58
  const pad = 28
  const rowH = 22
  const headH = 30

  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>()
  const rowCount = Math.ceil(list.length / cols)
  const rowHeights = Array.from({ length: rowCount }, (_, r) => {
    let maxH = headH + 16
    for (let c = 0; c < cols; c += 1) {
      const ent = list[r * cols + c]
      if (ent === undefined) continue
      maxH = Math.max(maxH, headH + Math.max(1, ent.attributes.length) * rowH + 10)
    }
    return maxH
  })

  let curY = pad
  for (let r = 0; r < rowCount; r += 1) {
    const rHeight = rowHeights[r] ?? 60
    for (let c = 0; c < cols; c += 1) {
      const ent = list[r * cols + c]
      if (ent === undefined) continue
      const h = headH + Math.max(1, ent.attributes.length) * rowH + 10
      boxes.set(ent.name, { x: pad + c * (cardW + gapX), y: curY, w: cardW, h })
    }
    curY += rHeight + gapY
  }

  const width = pad * 2 + cols * cardW + Math.max(0, cols - 1) * gapX
  const height = Math.max(140, curY - gapY + pad)

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="er">
      {relations.map((rel, idx) => {
        const b1 = boxes.get(rel.from)
        const b2 = boxes.get(rel.to)
        if (b1 === undefined || b2 === undefined) return null
        const x1 = b1.x + b1.w / 2
        const y1 = b1.y + b1.h / 2
        const x2 = b2.x + b2.w / 2
        const y2 = b2.y + b2.h / 2
        const mx = (x1 + x2) / 2
        const my = (y1 + y2) / 2
        const labelText = `${rel.leftCard} ${rel.label} ${rel.rightCard}`
        const lw = Math.max(60, estimateTextWidth(labelText, 6.2) + 16)
        return (
          <g key={`er-rel-${idx}`}>
            <path
              d={`M ${x1} ${y1} Q ${mx} ${y1}, ${mx} ${my} T ${x2} ${y2}`}
              fill="none"
              stroke="var(--dsw-text-3)"
              strokeWidth="1.5"
              strokeDasharray={rel.dashed ? '4 4' : undefined}
            />
            <rect
              x={mx - lw / 2}
              y={my - 10}
              width={lw}
              height="20"
              rx="10"
              fill="var(--dsw-bg-surface)"
              stroke="var(--dsw-border-subtle)"
            />
            <text x={mx} y={my + 4} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="10">
              {labelText}
            </text>
          </g>
        )
      })}
      {list.map((ent) => {
        const box = boxes.get(ent.name)
        if (box === undefined) return null
        return (
          <g key={ent.name} data-mermaid-entity={ent.name}>
            <HeadedBox box={box} headH={headH} />
            <line x1={box.x} y1={box.y + headH} x2={box.x + box.w} y2={box.y + headH} stroke="var(--dsw-border-default)" />
            <text x={box.x + box.w / 2} y={box.y + 19} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="12" fontWeight="700">
              {ent.name}
            </text>
            {ent.attributes.map((attr, aIdx) => {
              const ay = box.y + headH + 17 + aIdx * rowH
              return (
                <g key={`attr-${aIdx}`}>
                  <text x={box.x + 10} y={ay} fill="var(--dsw-accent-text)" fontSize="10.5">
                    {attr.type}
                  </text>
                  <text x={box.x + 76} y={ay} fill="var(--dsw-text-1)" fontSize="10.5">
                    {clampText(attr.name, 14)}
                  </text>
                  {attr.key !== undefined && (
                    <text x={box.x + box.w - 10} y={ay} textAnchor="end" fill="var(--dsw-warn-fg)" fontSize="9.5" fontWeight="700">
                      {attr.key}
                    </text>
                  )}
                </g>
              )
            })}
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'er', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  7. Class Diagram (classDiagram)                                           */
/* -------------------------------------------------------------------------- */

interface UmlClass {
  readonly name: string
  stereotype?: string | undefined
  readonly fields: string[]
  readonly methods: string[]
}

interface UmlRelation {
  readonly from: string
  readonly to: string
  readonly kind: 'inheritance' | 'composition' | 'aggregation' | 'association'
  readonly dashed: boolean
  readonly label?: string | undefined
}

function classifyUmlOp(op: string): { kind: UmlRelation['kind']; dashed: boolean; flip: boolean } {
  const dashed = op.includes('..')
  if (op.includes('<|')) return { kind: 'inheritance', dashed, flip: true }
  if (op.includes('|>')) return { kind: 'inheritance', dashed, flip: false }
  if (op.startsWith('*')) return { kind: 'composition', dashed, flip: true }
  if (op.endsWith('*')) return { kind: 'composition', dashed, flip: false }
  if (op.startsWith('o')) return { kind: 'aggregation', dashed, flip: true }
  if (op.endsWith('o')) return { kind: 'aggregation', dashed, flip: false }
  if (op.startsWith('<')) return { kind: 'association', dashed, flip: true }
  return { kind: 'association', dashed, flip: false }
}

const UML_OPS = '<\\|--|--\\|>|<\\|\\.\\.|\\.\\.\\|>|\\*--|--\\*|o--|--o|<--|-->|<\\.\\.|\\.\\.>|--|\\.\\.'
const UML_RELATION_RE = new RegExp(`^([A-Za-z0-9_$-]+)\\s+(${UML_OPS})\\s+([A-Za-z0-9_$-]+)(?:\\s*:\\s*(.+))?$`)

function renderMermaidClass(source: string, prefixId: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^classDiagram\b/i.test(lines[0] ?? '')) return undefined

  const classes = new Map<string, UmlClass>()
  const relations: UmlRelation[] = []
  const ensureClass = (name: string): UmlClass => {
    let cls = classes.get(name)
    if (cls === undefined) {
      cls = { name, fields: [], methods: [] }
      classes.set(name, cls)
    }
    return cls
  }

  let activeClass: UmlClass | undefined
  for (const line of lines.slice(1)) {
    if (activeClass !== undefined) {
      if (line === '}') {
        activeClass = undefined
        continue
      }
      if (/^<<.+>>$/.test(line)) activeClass.stereotype = line
      else if (line.includes('(')) activeClass.methods.push(line)
      else activeClass.fields.push(line)
      continue
    }
    const clsBlock = /^class\s+([A-Za-z0-9_$-]+)\s*\{$/.exec(line)
    if (clsBlock?.[1] !== undefined) {
      activeClass = ensureClass(clsBlock[1])
      continue
    }
    const clsOnly = /^class\s+([A-Za-z0-9_$-]+)$/.exec(line)
    if (clsOnly?.[1] !== undefined) {
      ensureClass(clsOnly[1])
      continue
    }
    const relMatch = UML_RELATION_RE.exec(line)
    if (relMatch?.[1] !== undefined && relMatch[2] !== undefined && relMatch[3] !== undefined) {
      ensureClass(relMatch[1])
      ensureClass(relMatch[3])
      const meta = classifyUmlOp(relMatch[2])
      relations.push({
        from: meta.flip ? relMatch[3] : relMatch[1],
        to: meta.flip ? relMatch[1] : relMatch[3],
        kind: meta.kind,
        dashed: meta.dashed,
        label: relMatch[4]?.trim() || undefined,
      })
      continue
    }
    const memberLine = /^([A-Za-z0-9_$-]+)\s*:\s*(.+)$/.exec(line)
    if (memberLine?.[1] !== undefined && memberLine[2] !== undefined) {
      const cls = ensureClass(memberLine[1])
      const member = memberLine[2].trim()
      if (/^<<.+>>$/.test(member)) cls.stereotype = member
      else if (member.includes('(')) cls.methods.push(member)
      else cls.fields.push(member)
    }
  }

  if (classes.size === 0) return undefined

  const list = [...classes.values()]
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(list.length))))
  const boxW = 204
  const gapX = 68
  const gapY = 56
  const pad = 28
  const lineH = 19

  const heightOf = (cls: UmlClass): number => {
    const head = cls.stereotype !== undefined ? 44 : 30
    const fH = cls.fields.length > 0 ? cls.fields.length * lineH + 10 : 8
    const mH = cls.methods.length > 0 ? cls.methods.length * lineH + 10 : 8
    return head + fH + mH
  }

  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>()
  const rowCount = Math.ceil(list.length / cols)
  let curY = pad
  for (let r = 0; r < rowCount; r += 1) {
    let maxH = 54
    for (let c = 0; c < cols; c += 1) {
      const cls = list[r * cols + c]
      if (cls !== undefined) maxH = Math.max(maxH, heightOf(cls))
    }
    for (let c = 0; c < cols; c += 1) {
      const cls = list[r * cols + c]
      if (cls === undefined) continue
      boxes.set(cls.name, { x: pad + c * (boxW + gapX), y: curY, w: boxW, h: heightOf(cls) })
    }
    curY += maxH + gapY
  }

  const width = pad * 2 + cols * boxW + Math.max(0, cols - 1) * gapX
  const height = Math.max(140, curY - gapY + pad)
  const inheritId = `${prefixId}-uml-inherit`
  const compId = `${prefixId}-uml-comp`
  const aggId = `${prefixId}-uml-agg`
  const assocId = `${prefixId}-uml-assoc`

  const markerFor = (kind: UmlRelation['kind']): string => {
    switch (kind) {
      case 'inheritance': return `url(#${inheritId})`
      case 'composition': return `url(#${compId})`
      case 'aggregation': return `url(#${aggId})`
      default: return `url(#${assocId})`
    }
  }

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="class">
      <defs>
        <marker id={inheritId} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto">
          <path d="M 1 1 L 11 6 L 1 11 Z" fill="var(--dsw-bg-surface)" stroke="var(--dsw-accent)" strokeWidth="1.4" />
        </marker>
        <marker id={compId} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto">
          <path d="M 1 6 L 6 2 L 11 6 L 6 10 Z" fill="var(--dsw-accent)" />
        </marker>
        <marker id={aggId} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto">
          <path d="M 1 6 L 6 2 L 11 6 L 6 10 Z" fill="var(--dsw-bg-surface)" stroke="var(--dsw-accent)" strokeWidth="1.4" />
        </marker>
        <marker id={assocId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="var(--dsw-text-2)" strokeWidth="1.5" />
        </marker>
      </defs>

      {relations.map((rel, idx) => {
        const b1 = boxes.get(rel.from)
        const b2 = boxes.get(rel.to)
        if (b1 === undefined || b2 === undefined) return null
        const x1 = b1.x + b1.w / 2
        const y1 = b1.y + b1.h
        const x2 = b2.x + b2.w / 2
        const y2 = b2.y
        const sameRow = Math.abs(b1.y - b2.y) < 12
        const sx = sameRow ? (b1.x < b2.x ? b1.x + b1.w : b1.x) : x1
        const sy = sameRow ? b1.y + b1.h / 2 : (b1.y < b2.y ? y1 : b1.y)
        const ex = sameRow ? (b1.x < b2.x ? b2.x : b2.x + b2.w) : x2
        const ey = sameRow ? b2.y + b2.h / 2 : (b1.y < b2.y ? y2 : b2.y + b2.h)
        const mx = (sx + ex) / 2
        const my = (sy + ey) / 2
        return (
          <g key={`crel-${idx}`}>
            <path
              d={sameRow ? `M ${sx} ${sy} L ${ex} ${ey}` : `M ${sx} ${sy} C ${sx} ${my}, ${ex} ${my}, ${ex} ${ey}`}
              fill="none"
              stroke="var(--dsw-text-2)"
              strokeWidth="1.5"
              strokeDasharray={rel.dashed ? '4 4' : undefined}
              markerEnd={markerFor(rel.kind)}
            />
            {rel.label !== undefined && (
              <text x={mx} y={my - 5} textAnchor="middle" fill="var(--dsw-text-3)" fontSize="10.5">
                {rel.label}
              </text>
            )}
          </g>
        )
      })}

      {list.map((cls) => {
        const box = boxes.get(cls.name)
        if (box === undefined) return null
        const headH = cls.stereotype !== undefined ? 44 : 30
        const fieldsH = cls.fields.length > 0 ? cls.fields.length * lineH + 10 : 8
        return (
          <g key={cls.name} data-mermaid-class={cls.name}>
            <HeadedBox box={box} headH={headH} />
            {cls.stereotype !== undefined && (
              <text x={box.x + box.w / 2} y={box.y + 15} textAnchor="middle" fill="var(--dsw-accent-text)" fontSize="10">
                {cls.stereotype}
              </text>
            )}
            <text
              x={box.x + box.w / 2}
              y={box.y + (cls.stereotype !== undefined ? 33 : 19)}
              textAnchor="middle"
              fill="var(--dsw-text-1)"
              fontSize="12"
              fontWeight="700"
            >
              {cls.name}
            </text>
            <line x1={box.x} y1={box.y + headH} x2={box.x + box.w} y2={box.y + headH} stroke="var(--dsw-border-default)" />
            {cls.fields.map((f, fIdx) => (
              <text key={`f-${fIdx}`} x={box.x + 10} y={box.y + headH + 16 + fIdx * lineH} fill="var(--dsw-text-2)" fontSize="10.5">
                {clampText(f, 26)}
              </text>
            ))}
            <line
              x1={box.x}
              y1={box.y + headH + fieldsH}
              x2={box.x + box.w}
              y2={box.y + headH + fieldsH}
              stroke="var(--dsw-border-subtle)"
            />
            {cls.methods.map((m, mIdx) => (
              <text
                key={`m-${mIdx}`}
                x={box.x + 10}
                y={box.y + headH + fieldsH + 16 + mIdx * lineH}
                fill="var(--dsw-text-1)"
                fontSize="10.5"
              >
                {clampText(m, 26)}
              </text>
            ))}
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'class', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  8. Mindmap (hierarchical radial / tree layout)                            */
/* -------------------------------------------------------------------------- */

interface MindmapNode {
  readonly id: string
  readonly label: string
  readonly depth: number
  readonly branchIndex: number
  readonly children: MindmapNode[]
}

function cleanMindmapLabel(raw: string): string {
  const trimmed = raw.trim()
  const withId = /^[A-Za-z0-9_.-]+\s*(?:\(\((.+)\)\)|\(\[(.+)\]\)|\{\{(.+)\}\}|\)(.+)\(|\((.+)\)|\[(.+)\])$/.exec(trimmed)
  if (withId !== null) {
    const inner = withId[1] ?? withId[2] ?? withId[3] ?? withId[4] ?? withId[5] ?? withId[6]
    if (inner !== undefined) return inner.trim()
  }
  const unwrapped = trimmed
    .replace(/^\(\((.+)\)\)$/, '$1')
    .replace(/^\(\[(.+)\]\)$/, '$1')
    .replace(/^\{\{(.+)\}\}$/, '$1')
    .replace(/^\)(.+)\($/, '$1')
    .replace(/^\((.+)\)$/, '$1')
    .replace(/^\[(.+)\]$/, '$1')
  return unwrapped.trim()
}

function renderMermaidMindmap(source: string): RenderedMermaidDiagram | undefined {
  const rawLines = source.split(/\r?\n/)
  const nonEmpty: { indent: number; text: string }[] = []
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('%%')) continue
    const indent = raw.search(/\S/)
    nonEmpty.push({ indent: indent < 0 ? 0 : indent, text: trimmed })
  }
  if (!/^mindmap\b/i.test(nonEmpty[0]?.text ?? '')) return undefined

  const itemLines = nonEmpty.slice(1)
  if (itemLines.length === 0) return undefined

  let counter = 0
  const rootItem = itemLines[0]
  if (rootItem === undefined) return undefined
  const root: MindmapNode = {
    id: 'mm-0',
    label: cleanMindmapLabel(rootItem.text),
    depth: 0,
    branchIndex: 0,
    children: [],
  }
  const stack: { indent: number; node: MindmapNode }[] = [{ indent: rootItem.indent, node: root }]

  for (const line of itemLines.slice(1)) {
    while (stack.length > 1 && (stack[stack.length - 1]?.indent ?? 0) >= line.indent) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]?.node ?? root
    counter += 1
    const depth = parent.depth + 1
    const branchIndex = depth === 1 ? parent.children.length : parent.branchIndex
    const node: MindmapNode = {
      id: `mm-${counter}`,
      label: cleanMindmapLabel(line.text),
      depth,
      branchIndex,
      children: [],
    }
    parent.children.push(node)
    stack.push({ indent: line.indent, node })
  }

  // Assign vertical leaf slots and horizontal depth columns for a crisp balanced tree.
  const leafGap = 44
  const colStep = 172
  const padX = 32
  const padY = 28

  const pos = new Map<string, { x: number; y: number; w: number; h: number }>()
  let leafY = padY
  let maxX = 0
  let maxY = 0

  const layout = (node: MindmapNode): number => {
    const w = Math.min(156, Math.max(84, estimateTextWidth(clampText(node.label, 20), 6.8) + 26))
    const h = node.depth === 0 ? 40 : 32
    const x = padX + node.depth * colStep
    let cy: number
    if (node.children.length === 0) {
      cy = leafY + h / 2
      leafY += leafGap
    } else {
      const childYs = node.children.map(layout)
      const firstY = childYs[0] ?? leafY
      const lastY = childYs[childYs.length - 1] ?? leafY
      cy = (firstY + lastY) / 2
    }
    const y = cy - h / 2
    pos.set(node.id, { x, y, w, h })
    maxX = Math.max(maxX, x + w)
    maxY = Math.max(maxY, y + h)
    return cy
  }

  layout(root)
  const width = Math.ceil(maxX + padX)
  const height = Math.ceil(Math.max(120, maxY + padY))

  const edges: { parent: MindmapNode; child: MindmapNode }[] = []
  const allNodes: MindmapNode[] = []
  const collect = (node: MindmapNode): void => {
    allNodes.push(node)
    for (const child of node.children) {
      edges.push({ parent: node, child })
      collect(child)
    }
  }
  collect(root)

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="mindmap">
      {edges.map(({ parent, child }, idx) => {
        const p1 = pos.get(parent.id)
        const p2 = pos.get(child.id)
        if (p1 === undefined || p2 === undefined) return null
        const x1 = p1.x + p1.w
        const y1 = p1.y + p1.h / 2
        const x2 = p2.x
        const y2 = p2.y + p2.h / 2
        const mx = (x1 + x2) / 2
        return (
          <path
            key={`mm-e-${idx}`}
            d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke={paletteColor(child.branchIndex)}
            strokeWidth={child.depth === 1 ? '2' : '1.4'}
            opacity="0.85"
          />
        )
      })}
      {allNodes.map((node) => {
        const p = pos.get(node.id)
        if (p === undefined) return null
        const isRoot = node.depth === 0
        const accent = paletteColor(node.branchIndex)
        return (
          <g key={node.id} data-mermaid-mindmap-depth={node.depth}>
            <rect
              x={p.x}
              y={p.y}
              width={p.w}
              height={p.h}
              rx={p.h / 2}
              fill={isRoot ? 'var(--dsw-accent)' : 'var(--dsw-bg-elevated)'}
              stroke={isRoot ? 'var(--dsw-accent)' : accent}
              strokeWidth={isRoot ? '1.6' : '1.4'}
            />
            <text
              x={p.x + p.w / 2}
              y={p.y + p.h / 2 + 4}
              textAnchor="middle"
              fill={isRoot ? 'var(--dsw-accent-fg)' : 'var(--dsw-text-1)'}
              fontSize={isRoot ? '12.5' : '11.5'}
              fontWeight={isRoot ? '700' : '500'}
            >
              {clampText(node.label, 19)}
            </text>
          </g>
        )
      })}
    </svg>
  )

  return { kind: 'mindmap', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  9. XY Chart (xychart-beta: bar + line axes & series)                      */
/* -------------------------------------------------------------------------- */

function parseNumberList(raw: string): number[] {
  const out: number[] = []
  for (const part of raw.split(',')) {
    const num = Number(part.trim())
    if (Number.isFinite(num)) out.push(num)
  }
  return out
}

/** The smallest round number at or above a positive value, for the top of a scale. */
function roundUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value))
  return ([1, 1.5, 2, 3, 4, 5, 6, 8, 10].find(step => step * unit >= value) ?? 10) * unit
}

/** A line that follows the pointer or the arrow keys over the plot and writes the exact values. */
function PlotReader({ left, top, width, height, texts }: {
  left: number
  top: number
  width: number
  height: number
  texts: readonly string[]
}) {
  const [at, setAt] = useState<number>()
  const slot = width / texts.length
  const x = at === undefined ? 0 : left + slot * (at + 0.5)
  const after = at !== undefined && at < texts.length / 2
  return (
    <g>
      {at !== undefined && (
        <g data-xychart-reading="" pointerEvents="none">
          <line x1={x} y1={top} x2={x} y2={top + height} stroke="var(--dsw-border-strong)" />
          <text x={after ? x + 8 : x - 8} y={top + 12} textAnchor={after ? 'start' : 'end'} fill="var(--dsw-text-1)" fontSize="11.5"
            paintOrder="stroke" stroke="var(--dsw-bg-canvas)" strokeWidth="4" role="status">
            {texts[at]}
          </text>
        </g>
      )}
      <rect
        x={left} y={top} width={width} height={height} fill="transparent" tabIndex={0} role="img"
        aria-label={at === undefined ? texts.join('; ') : texts[at]}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          if (box.width === 0) return
          setAt(Math.min(texts.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * texts.length))))
        }}
        onPointerLeave={() => { setAt(undefined) }}
        onBlur={() => { setAt(undefined) }}
        onKeyDown={(event) => {
          const next = event.key === 'ArrowLeft' ? (at ?? texts.length) - 1
            : event.key === 'ArrowRight' ? (at ?? -1) + 1
              : event.key === 'Home' ? 0 : event.key === 'End' ? texts.length - 1 : undefined
          if (next === undefined) return
          event.preventDefault()
          setAt(Math.min(texts.length - 1, Math.max(0, next)))
        }}
      />
    </g>
  )
}

function renderMermaidXyChart(source: string): RenderedMermaidDiagram | undefined {
  const lines = stripMermaidComments(source)
  if (!/^xychart-beta\b/i.test(lines[0] ?? '')) return undefined

  let title: string | undefined
  let xLabels: string[] = []
  let yLabel: string | undefined
  let yMin: number | undefined
  let yMax: number | undefined
  const series: { readonly kind: 'bar' | 'line'; readonly values: number[] }[] = []

  for (const line of lines.slice(1)) {
    const tMatch = /^title\s+"?([^"]+)"?$/i.exec(line)
    if (tMatch?.[1] !== undefined) {
      title = tMatch[1].trim()
      continue
    }
    const xCatMatch = /^x-axis(?:\s+"[^"]*")?\s+\[([^\]]+)\]/i.exec(line)
    if (xCatMatch?.[1] !== undefined) {
      xLabels = xCatMatch[1].split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
      continue
    }
    const xRangeMatch = /^x-axis(?:\s+"[^"]*")?\s+([+-]?\d+(?:\.\d+)?)\s*-->\s*([+-]?\d+(?:\.\d+)?)/i.exec(line)
    if (xRangeMatch?.[1] !== undefined && xRangeMatch[2] !== undefined) {
      const start = Number(xRangeMatch[1])
      const end = Number(xRangeMatch[2])
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        const steps = 4
        xLabels = Array.from({ length: steps + 1 }, (_, i) => String(Math.round((start + ((end - start) * i) / steps) * 10) / 10))
      }
      continue
    }
    const yAxisMatch = /^y-axis(?:\s+"([^"]+)")?(?:\s+([+-]?\d+(?:\.\d+)?)\s*-->\s*([+-]?\d+(?:\.\d+)?))?/i.exec(line)
    if (yAxisMatch !== null) {
      if (yAxisMatch[1] !== undefined) yLabel = yAxisMatch[1].trim()
      if (yAxisMatch[2] !== undefined && yAxisMatch[3] !== undefined) {
        yMin = Number(yAxisMatch[2])
        yMax = Number(yAxisMatch[3])
      }
      continue
    }
    const barMatch = /^bar\s+\[([^\]]+)\]/i.exec(line)
    if (barMatch?.[1] !== undefined) {
      const values = parseNumberList(barMatch[1])
      if (values.length > 0) series.push({ kind: 'bar', values })
      continue
    }
    const lineMatch = /^line\s+\[([^\]]+)\]/i.exec(line)
    if (lineMatch?.[1] !== undefined) {
      const values = parseNumberList(lineMatch[1])
      if (values.length > 0) series.push({ kind: 'line', values })
    }
  }

  if (series.length === 0) return undefined
  const pointCount = Math.max(xLabels.length, ...series.map(s => s.values.length))
  if (pointCount === 0) return undefined
  if (xLabels.length < pointCount) {
    for (let i = xLabels.length; i < pointCount; i += 1) xLabels.push(String(i + 1))
  }

  const allVals = series.flatMap(s => s.values)
  const minVal = yMin ?? Math.min(0, ...allVals)
  const maxVal = yMax ?? minVal + roundUp(Math.max(minVal + 1, ...allVals) - minVal)
  const range = Math.max(1e-6, maxVal - minVal)

  const padLeft = yLabel !== undefined ? 64 : 48
  const padRight = 24
  const padTop = title !== undefined ? 42 : 20
  const padBottom = 38
  const plotW = Math.max(320, pointCount * 68)
  const plotH = 176
  const width = padLeft + plotW + padRight
  const height = padTop + plotH + padBottom

  const slotW = plotW / pointCount
  const cxOf = (idx: number): number => padLeft + idx * slotW + slotW / 2
  const yOf = (val: number): number => padTop + plotH - ((val - minVal) / range) * plotH

  const yTicks = 2
  const barSeries = series.filter(s => s.kind === 'bar')
  const barGroupW = Math.min(Math.max(1, barSeries.length) * 17, slotW * 0.62)
  const singleBarW = barSeries.length > 0 ? Math.min(14, Math.max(4, barGroupW / barSeries.length - 3)) : 0

  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="xychart">
      {title !== undefined && (
        <text x={width / 2} y="22" textAnchor="middle" fill="var(--dsw-text-1)" fontSize="13.5" fontWeight="600">
          {title}
        </text>
      )}
      {yLabel !== undefined && (
        <text
          x="16"
          y={padTop + plotH / 2}
          textAnchor="middle"
          fill="var(--dsw-text-3)"
          fontSize="11"
          transform={`rotate(-90 16 ${padTop + plotH / 2})`}
        >
          {yLabel}
        </text>
      )}
      {Array.from({ length: yTicks + 1 }, (_, i) => {
        const val = minVal + (range * i) / yTicks
        const gy = yOf(val)
        return (
          <g key={`yt-${i}`}>
            <line x1={padLeft} y1={gy} x2={padLeft + plotW} y2={gy} stroke="var(--dsw-border-subtle)" />
            <text x={padLeft - 8} y={gy + 4} textAnchor="end" fill="var(--dsw-text-3)" fontSize="10.5">
              {Math.round(val * 10) / 10}
            </text>
          </g>
        )
      })}

      {barSeries.map((s, bIdx) => (
        <g key={`bar-s-${bIdx}`} data-xychart-series="bar">
          {s.values.map((val, pIdx) => {
            const top = yOf(val)
            const base = yOf(Math.max(0, minVal))
            const h = Math.max(2, Math.abs(base - top))
            const x = cxOf(pIdx) - barGroupW / 2 + bIdx * (singleBarW + 3)
            return (
              <rect
                key={`b-${pIdx}`}
                x={x}
                y={Math.min(top, base)}
                width={singleBarW}
                height={h}
                rx="2"
                fill={paletteColor(bIdx)}
              />
            )
          })}
        </g>
      ))}

      {series.filter(s => s.kind === 'line').map((s, lIdx) => {
        const color = paletteColor(barSeries.length + lIdx)
        const pathD = s.values.map((val, pIdx) => `${pIdx === 0 ? 'M' : 'L'} ${cxOf(pIdx)} ${yOf(val)}`).join(' ')
        return (
          <g key={`line-s-${lIdx}`} data-xychart-series="line">
            <path d={pathD} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        )
      })}

      {xLabels.map((lbl, idx) => (
        <text key={`xl-${idx}`} x={cxOf(idx)} y={padTop + plotH + 20} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">
          {clampText(lbl, 12)}
        </text>
      ))}
      <PlotReader
        left={padLeft} top={padTop} width={plotW} height={plotH}
        texts={xLabels.map((lbl, idx) => `${lbl}: ${series
          .flatMap(entry => entry.values[idx] === undefined ? [] : [entry.values[idx].toLocaleString('en-US')]).join(' / ')}`)}
      />
    </svg>
  )

  return { kind: 'xychart', width, height, svg }
}

/* -------------------------------------------------------------------------- */
/*  Public Mermaid Dispatcher                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Parse and render a Mermaid diagram source string to a theme-aware React SVG.
 * Never throws on malformed input; returns `undefined` so callers can fall back
 * cleanly to a syntax-highlighted source block.
 * @param source - Raw Mermaid source text.
 * @param prefixId - Stable unique SVG id prefix (e.g. from `useId()`) preventing marker id collisions.
 * @returns Rendered diagram metadata and SVG element, or undefined when unsupported/malformed.
 */
export function renderMermaidSvg(source: string, prefixId = 'mmd'): RenderedMermaidDiagram | undefined {
  const trimmed = source.trim()
  if (trimmed === '') return undefined
  const firstLine = stripMermaidComments(trimmed)[0] ?? ''
  if (/^(?:flowchart|graph)\b/i.test(firstLine)) return renderMermaidFlowchart(trimmed, prefixId)
  if (/^sequenceDiagram\b/i.test(firstLine)) return renderMermaidSequence(trimmed, prefixId)
  if (/^stateDiagram(?:-v2)?\b/i.test(firstLine)) return renderMermaidState(trimmed, prefixId)
  if (/^gantt\b/i.test(firstLine)) return renderMermaidGantt(trimmed)
  if (/^pie\b/i.test(firstLine)) return renderMermaidPie(trimmed)
  if (/^erDiagram\b/i.test(firstLine)) return renderMermaidEr(trimmed)
  if (/^classDiagram\b/i.test(firstLine)) return renderMermaidClass(trimmed, prefixId)
  if (/^mindmap\b/i.test(firstLine)) return renderMermaidMindmap(trimmed)
  if (/^xychart-beta\b/i.test(firstLine)) return renderMermaidXyChart(trimmed)
  return undefined
}
