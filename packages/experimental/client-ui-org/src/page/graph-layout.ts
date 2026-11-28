/** Force layout of the organization graph. */

import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationNodeDatum,
} from 'd3-force'
import { SPACE_NODE, type OrgGraph, type OrgGraphEdge } from './graph-model.ts'

/** Simulation state of one node. */
export interface LayoutNode extends SimulationNodeDatum {
  readonly key: string
}

/** A settled position. */
export interface Point {
  readonly x: number
  readonly y: number
}

const LINK_DISTANCE: Record<OrgGraphEdge['kind'], number> = {
  HAS_TEAM: 150, SUB_TEAM: 120, HAS_ROLE: 80, HOLDS_ROLE: 60, UNASSIGNED_AGENT: 190, UNASSIGNED_MEMBER: 190,
}

const SETTLE_TICKS = 300
const ADJUST_TICKS = 120

/**
 * Build a stopped simulation. Nodes keep earlier positions; pinned nodes and the Space node stay fixed.
 * @param graph - filtered graph.
 * @param previous - positions from the last layout.
 * @param pins - positions the user dragged nodes to.
 * @returns the settled simulation and its nodes by key.
 */
export function layoutGraph(
  graph: OrgGraph, previous: ReadonlyMap<string, Point>, pins: ReadonlyMap<string, Point>,
): { readonly simulation: Simulation<LayoutNode, undefined>; readonly nodes: ReadonlyMap<string, LayoutNode> } {
  const nodes = graph.nodes.map((node): LayoutNode => {
    const pin = pins.get(node.key) ?? (node.key === SPACE_NODE ? { x: 0, y: 0 } : undefined)
    return { key: node.key, ...previous.get(node.key), ...(pin === undefined ? {} : { ...pin, fx: pin.x, fy: pin.y }) }
  })
  const links = graph.edges.map(edge => ({ source: edge.from, target: edge.to, kind: edge.kind }))
  const simulation = forceSimulation(nodes)
    .force('link', forceLink<LayoutNode, typeof links[number]>(links).id(node => node.key)
      .distance(link => LINK_DISTANCE[link.kind]).strength(0.6))
    .force('charge', forceManyBody().strength(-320))
    .force('collide', forceCollide(34))
    .force('x', forceX(0).strength(0.05))
    .force('y', forceY(0).strength(0.07))
    .stop()
  const familiar = graph.nodes.every(node => previous.has(node.key))
  simulation.tick(familiar ? ADJUST_TICKS : SETTLE_TICKS)
  return { simulation, nodes: new Map(nodes.map(node => [node.key, node])) }
}

/**
 * Current positions of a layout.
 * @param nodes - simulation nodes by key.
 * @returns a snapshot of positions.
 */
export function positionsOf(nodes: ReadonlyMap<string, LayoutNode>): Map<string, Point> {
  /* v8 ignore next -- d3-force assigns x and y to every node when the simulation is created. */
  return new Map([...nodes].map(([key, node]) => [key, { x: node.x ?? 0, y: node.y ?? 0 }]))
}
