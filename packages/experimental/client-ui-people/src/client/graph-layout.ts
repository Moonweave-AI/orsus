/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Force layout of the organization graph: nodes for the workspace, teams, roles, and people, settled before first paint. */

import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'

/** Node kinds of the graph. */
export type GraphKind = 'root' | 'team' | 'role' | 'person' | 'agent'

/** One graph node; `x`/`y` are world coordinates and `vx`/`vy` the layout velocity. */
export interface GraphNode {
  readonly id: string
  readonly kind: GraphKind
  x: number
  y: number
  vx: number
  vy: number
  readonly w: number
  readonly h: number
  pin: boolean
  readonly label: string
  readonly vacant?: boolean
  readonly unassigned?: boolean
  /** Index of the node's team, for the category colour. */
  readonly hue?: number
  readonly team?: string
  /** Peek id the node opens; empty for the root and teams. */
  readonly open: string
}

/** One edge; `len` is the rest length and `k` the spring strength. */
export interface GraphEdge {
  readonly a: string
  readonly b: string
  readonly len: number
  readonly k: number
  readonly kind: 'team' | 'role' | 'holder' | 'owns' | 'loose'
}

/** The organization graph. */
export interface Graph {
  readonly nodes: GraphNode[]
  readonly edges: GraphEdge[]
}

const CJK = /[一-龥]/
const textWidth = (text: string): number => Array.from(text).reduce((total, char) => total + (CJK.test(char) ? 12.5 : 6.4), 0)

/**
 * Build the graph of a workspace.
 * @param workspace - label of the root node.
 * @param people - members and agents that are not retired.
 * @param roles - roles of the teams.
 * @param teams - organization teams.
 * @param peekPrefix - prefix of a vacant role's peek id.
 * @returns nodes at their starting positions and the edges between them.
 */
export function buildGraph(workspace: string, people: readonly PersonEntity[], roles: readonly RoleEntity[], teams: readonly TeamEntity[], peekPrefix: string): Graph {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const add = (node: Omit<GraphNode, 'vx' | 'vy' | 'pin'> & { pin?: boolean }): void => { nodes.push({ vx: 0, vy: 0, pin: false, ...node }) }
  const person = (item: PersonEntity, at: { readonly x: number; readonly y: number }, extra: { readonly team?: string; readonly unassigned?: boolean } = {}): void => {
    add({ id: `m:${item.id}`, kind: item.kind === 'agent' ? 'agent' : 'person', ...at, w: Math.max(44, textWidth(item.name) + 8), h: 58, label: item.name, open: item.id, ...extra })
  }
  add({ id: 'ws', kind: 'root', x: 0, y: 0, w: 40, h: 40, label: workspace, open: '', pin: true })
  teams.forEach((team, index) => {
    const angle = (Math.PI * 2 * index) / teams.length - Math.PI / 2 + 0.5
    const x = Math.cos(angle) * 330
    const y = Math.sin(angle) * 200
    add({ id: `t:${team.id}`, kind: 'team', x, y, w: 84, h: 84, label: team.name, hue: index % 6, team: team.id, open: '' })
    edges.push({ a: 'ws', b: `t:${team.id}`, len: 270, k: 0.16, kind: 'team' })
    const own = roles.filter(role => role.team === team.id)
    own.forEach((role, at) => {
      const roleAngle = angle + (at - (own.length - 1) / 2) * 0.95
      const rx = x + Math.cos(roleAngle) * 170
      const ry = y + Math.sin(roleAngle) * 110
      add({ id: `r:${role.id}`, kind: 'role', x: rx, y: ry, w: textWidth(role.name) + 26, h: 26, label: role.name, vacant: role.holder === undefined, open: role.holder ?? `${peekPrefix}${role.id}`, team: team.id })
      edges.push({ a: `t:${team.id}`, b: `r:${role.id}`, len: 128, k: 0.09, kind: 'role' })
      const holder = people.find(item => item.id === role.holder)
      if (holder === undefined) return
      if (!nodes.some(node => node.id === `m:${holder.id}`)) {
        person(holder, { x: rx + Math.cos(roleAngle) * 90, y: ry + Math.sin(roleAngle) * 80 }, { team: team.id })
      }
      edges.push({ a: `r:${role.id}`, b: `m:${holder.id}`, len: 76, k: 0.16, kind: 'holder' })
    })
  })
  for (const ownerId of new Set(teams.map(team => team.owner))) {
    const owner = people.find(item => item.id === ownerId)
    if (owner === undefined) continue
    const owned = teams.filter(team => team.owner === ownerId)
    if (!nodes.some(node => node.id === `m:${ownerId}`)) {
      const at = nodes.filter(node => owned.some(team => node.id === `t:${team.id}`))
      const cx = at.reduce((sum, node) => sum + node.x, 0) / owned.length
      const cy = at.reduce((sum, node) => sum + node.y, 0) / owned.length
      person(owner, { x: cx * 0.45, y: cy * 0.45 - 20 })
    }
    for (const team of owned) edges.push({ a: `m:${ownerId}`, b: `t:${team.id}`, len: 210, k: 0.03, kind: 'owns' })
  }
  const loose = people.filter(item => item.roleId === undefined && !nodes.some(node => node.id === `m:${item.id}`))
  loose.forEach((item, index) => {
    const angle = loose.length > 1 ? (index % 2 === 0 ? Math.PI * 0.86 : Math.PI * 0.14) : Math.PI * 0.5
    person(item, { x: Math.cos(angle) * 520, y: Math.sin(angle) * 250 + Math.floor(index / 2) * 90 }, { unassigned: true })
    edges.push({ a: 'ws', b: `m:${item.id}`, len: 420, k: 0.01, kind: 'loose' })
  })
  return { nodes, edges }
}

/**
 * Advance the layout one step.
 * @param nodes - nodes to move in place.
 * @param edges - springs between them.
 * @param alpha - cooling factor in [0, 1].
 */
export function step(nodes: GraphNode[], edges: readonly GraphEdge[], alpha: number): void {
  const byId = new Map(nodes.map(node => [node.id, node]))
  nodes.forEach((a, i) => {
    for (const b of nodes.slice(i + 1)) {
      let dx = b.x - a.x
      let dy = b.y - a.y
      const d2 = dx * dx + dy * dy + 0.01
      const d = Math.sqrt(d2)
      const force = (8200 / d2) * alpha
      dx /= d
      dy /= d
      a.vx -= dx * force; a.vy -= dy * force; b.vx += dx * force; b.vy += dy * force
      const ox = (a.w + b.w) / 2 + 14 - Math.abs(b.x - a.x)
      const oy = (a.h + b.h) / 2 + 10 - Math.abs(b.y - a.y)
      if (ox <= 0 || oy <= 0) continue
      if (ox < oy) {
        const side = Math.sign(b.x - a.x) || 1
        a.vx -= side * ox * 0.18; b.vx += side * ox * 0.18
      } else {
        const side = Math.sign(b.y - a.y) || 1
        a.vy -= side * oy * 0.18; b.vy += side * oy * 0.18
      }
    }
  })
  for (const edge of edges) {
    const a = byId.get(edge.a)
    const b = byId.get(edge.b)
    if (a === undefined || b === undefined) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const d = Math.sqrt(dx * dx + dy * dy) || 1
    const force = (d - edge.len) * edge.k * alpha * 3
    a.vx += (dx / d) * force; a.vy += (dy / d) * force; b.vx -= (dx / d) * force; b.vy -= (dy / d) * force
  }
  for (const node of nodes) {
    node.vx -= node.x * 0.004 * alpha
    node.vy -= node.y * 0.012 * alpha
    if (node.pin) { node.vx = 0; node.vy = 0; continue }
    node.vx *= 0.62; node.vy *= 0.62; node.x += node.vx; node.y += node.vy
  }
}

/**
 * Run the layout to rest.
 * @param graph - graph to settle in place.
 * @returns the same graph.
 */
export function settle(graph: Graph): Graph {
  for (let i = 0; i < 420; i += 1) step(graph.nodes, graph.edges, Math.max(0.06, 1 - i / 420))
  return graph
}
