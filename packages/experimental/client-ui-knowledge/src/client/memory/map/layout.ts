/** Positions of the Memory map: linked nodes near each other, no two names overlapping, no line across a foreign node. */
import type { MapLink, MapNode } from './graph.ts'

/** A point in map coordinates. */
export interface Point { readonly x: number; readonly y: number }

/** Size of one node. Its name stands below the circle, or above it when its only line leaves downwards. */
export interface NodeSize {
  readonly radius: number
  readonly labelWidth: number
  readonly labelHeight: number
  readonly above?: boolean
}

/** Placed map. */
export interface MapLayout {
  readonly at: ReadonlyMap<string, Point>
  readonly sizes: ReadonlyMap<string, NodeSize>
}

/** Rectangle in map coordinates. */
export interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

/** Space between a circle and its name. */
export const LABEL_GAP = 6
const LINE = 18
const AIR = 14
/** Width to height of the packed map, near that of the usual stage. */
const ASPECT = 1.35
/** Free space around a separate group, and how far one search step moves away from the middle. */
const GROUP_AIR = 26
const GROUP_STEP = 16
/** Largest group that is turned, and the turn from one to the next that never repeats a direction. */
const TURNED_MOST = 8
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const LABEL_MAX = { name: 132, memory: 156 } as const

/**
 * Width of a short text at 13 px, estimated per character so that the layout does not depend on a loaded font.
 * @param text - text on one line.
 * @returns estimated width in pixels.
 */
export function textWidth(text: string): number {
  let width = 0
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) > 0x2e7f) width += 13
    else width += /[A-Z@mw]/u.test(char) ? 9.2 : /[fijlrt.,:;' ]/u.test(char) ? 4.4 : 7.2
  }
  return width
}

/**
 * Size of a node: a name grows with its links, a memory is always small.
 * @param node - map node.
 * @param dots - whether memories are drawn as dots without their text.
 * @returns circle radius and the space its name takes.
 */
export function nodeSize(node: Pick<MapNode, 'kind' | 'title' | 'degree'>, dots = false): NodeSize {
  const memory = node.kind === 'memory'
  if (memory && dots) return { radius: 11, labelWidth: 0, labelHeight: 0 }
  const most = memory ? LABEL_MAX.memory : LABEL_MAX.name
  const width = textWidth(node.title)
  return {
    radius: memory ? 16 : Math.round(24 + Math.min(16, Math.sqrt(node.degree) * 5)),
    labelWidth: Math.min(most, Math.ceil(width) + 4),
    labelHeight: LINE * (width > most ? 2 : 1),
  }
}

/**
 * Widest box a name is drawn in. A name on two lines fills exactly its reserved space, so it never covers a circle next to it.
 * A name on one line may be a little wider than estimated before it breaks.
 * @param size - size of the node.
 * @returns width in pixels at text scale 1, padding included.
 */
export function nameWidth(size: NodeSize): number {
  return size.labelHeight > LINE ? size.labelWidth : (size.labelWidth || LABEL_MAX.memory) + 12
}

const joined = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
})

const middleOf = (box: Box): Point => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })

const boxAt = (at: Point, size: NodeSize, air = 0): Box => {
  const half = Math.max(size.radius, size.labelWidth / 2) + air
  const label = size.labelHeight === 0 ? 0 : LABEL_GAP + size.labelHeight
  return {
    left: at.x - half, right: at.x + half,
    top: at.y - size.radius - (size.above === true ? label : 0) - air, bottom: at.y + size.radius + (size.above === true ? 0 : label) + air,
  }
}

/**
 * Space one node takes with its name.
 * @param layout - placed map.
 * @param id - node id.
 * @returns its rectangle, or `undefined` when it is not placed.
 */
export function nodeBox(layout: MapLayout, id: string): Box | undefined {
  const at = layout.at.get(id)
  const size = layout.sizes.get(id)
  return at === undefined || size === undefined ? undefined : boxAt(at, size)
}

/**
 * Smallest rectangle around the given nodes.
 * @param layout - placed map.
 * @param ids - nodes to enclose.
 * @returns the rectangle, or `undefined` without a placed node.
 */
export function boundsOf(layout: MapLayout, ids: Iterable<string>): Box | undefined {
  let out: Box | undefined
  for (const id of ids) {
    const box = nodeBox(layout, id)
    if (box === undefined) continue
    out = out === undefined ? box : joined(out, box)
  }
  return out
}

interface Body { readonly id: string; size: NodeSize; readonly fixed: boolean; x: number; y: number }
interface Spring { readonly a: Body; readonly b: Body; readonly length: number }

/** Room for a relation's words between two circles. */
const springLength = (a: NodeSize, b: NodeSize, relation: string | undefined): number => {
  const dot = a.labelHeight === 0 || b.labelHeight === 0
  return a.radius + b.radius + (relation !== undefined ? Math.max(96, textWidth(relation) + 56) : dot ? 36 : 52)
}

/** Place a tree of nodes around its most linked one, each branch in its own wedge, so that branches start without crossings. */
function seed(bodies: readonly Body[], springs: readonly Spring[]): void {
  const next = new Map<Body, Spring[]>(bodies.map(body => [body, []]))
  for (const spring of springs) { next.get(spring.a)?.push(spring); next.get(spring.b)?.push(spring) }
  const byLinks = [...bodies].sort((a, b) => (next.get(b)?.length ?? 0) - (next.get(a)?.length ?? 0) || a.id.localeCompare(b.id))
  const root = byLinks.find(body => body.fixed) ?? byLinks[0]
  if (root === undefined) return
  const children = new Map<Body, { readonly body: Body; readonly length: number }[]>()
  const order: Body[] = [root]
  const seen = new Set(order)
  for (const body of order) {
    const own: { readonly body: Body; readonly length: number }[] = []
    for (const spring of next.get(body) ?? []) {
      const other = spring.a === body ? spring.b : spring.a
      if (seen.has(other)) continue
      seen.add(other)
      order.push(other)
      own.push({ body: other, length: spring.length })
    }
    children.set(body, own)
  }
  const leaves = new Map<Body, number>()
  for (const body of [...order].reverse()) {
    leaves.set(body, Math.max(1, (children.get(body) ?? []).reduce((sum, child) => sum + (leaves.get(child.body) ?? 1), 0)))
  }
  const wedge = new Map<Body, readonly [number, number]>([[root, [0, Math.PI * 2]]])
  for (const body of order) {
    const [from, to] = wedge.get(body) ?? [0, 0]
    let angle = from
    for (const child of children.get(body) ?? []) {
      const share = (to - from) * (leaves.get(child.body) ?? 1) / (leaves.get(body) ?? 1)
      wedge.set(child.body, [angle, angle + share])
      const middle = angle + share / 2
      if (!child.body.fixed) {
        child.body.x = body.x + Math.cos(middle) * child.length
        child.body.y = body.y + Math.sin(middle) * child.length
      }
      angle += share
    }
  }
}

function pushApart(a: Body, b: Body): void {
  if (a.fixed && b.fixed) return
  const [p, q] = [boxAt(a, a.size, AIR / 2), boxAt(b, b.size, AIR / 2)]
  const overX = Math.min(p.right, q.right) - Math.max(p.left, q.left)
  const overY = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
  if (overX <= 0 || overY <= 0) return
  const share = a.fixed || b.fixed ? 1 : 0.5
  if (overX < overY) {
    const by = (a.x < b.x || (a.x === b.x && a.id < b.id) ? -1 : 1) * overX * share
    if (!a.fixed) a.x += by
    if (!b.fixed) b.x -= by
  } else {
    const by = (a.y < b.y || (a.y === b.y && a.id < b.id) ? -1 : 1) * overY * share
    if (!a.fixed) a.y += by
    if (!b.fixed) b.y -= by
  }
}

/** Move a node off a line that is not its own. */
function clearLine(spring: Spring, body: Body): void {
  if (body.fixed || body === spring.a || body === spring.b) return
  const [dx, dy] = [spring.b.x - spring.a.x, spring.b.y - spring.a.y]
  const squared = dx * dx + dy * dy
  if (squared < 1) return
  // The middle of the circle together with its name.
  const cy = body.y + (body.size.above === true ? -1 : 1) * (LABEL_GAP + body.size.labelHeight) / 2
  const t = ((body.x - spring.a.x) * dx + (cy - spring.a.y) * dy) / squared
  if (t <= 0.02 || t >= 0.98) return
  const length = Math.sqrt(squared)
  const [nx, ny] = [-dy / length, dx / length]
  const away = (body.x - spring.a.x) * nx + (cy - spring.a.y) * ny
  const halfWidth = Math.max(body.size.radius, body.size.labelWidth / 2)
  const halfHeight = body.size.radius + (LABEL_GAP + body.size.labelHeight) / 2
  const need = Math.abs(nx) * halfWidth + Math.abs(ny) * halfHeight + 8
  if (Math.abs(away) >= need) return
  const by = (away < 0 ? -1 : 1) * (need - Math.abs(away)) * 0.5
  body.x += nx * by
  body.y += ny * by
}

function relax(bodies: readonly Body[], springs: readonly Spring[]): void {
  const rounds = bodies.length > 260 ? 160 : 320
  const step = bodies.map(() => ({ x: 0, y: 0 }))
  const index = new Map(bodies.map((body, at) => [body, at]))
  for (let round = 0; round < rounds; round += 1) {
    const heat = 1 - round / rounds
    for (const move of step) { move.x = 0; move.y = 0 }
    for (let i = 0; i < bodies.length; i += 1) {
      const [a, moveA] = [bodies[i], step[i]]
      if (a === undefined || moveA === undefined) continue
      for (let j = i + 1; j < bodies.length; j += 1) {
        const [b, moveB] = [bodies[j], step[j]]
        if (b === undefined || moveB === undefined) continue
        const [dx, dy] = [a.x - b.x || 0.01 * (i - j), a.y - b.y || 0.01]
        const force = Math.min(14, 9000 / (dx * dx + dy * dy))
        const distance = Math.hypot(dx, dy)
        moveA.x += dx / distance * force
        moveA.y += dy / distance * force
        moveB.x -= dx / distance * force
        moveB.y -= dy / distance * force
      }
      // A light pull to the middle, stronger from above and below, keeps the map wider than tall.
      moveA.x -= a.x * 0.006
      moveA.y -= a.y * 0.014
    }
    for (const { a, b, length } of springs) {
      const [dx, dy] = [b.x - a.x, b.y - a.y]
      const distance = Math.hypot(dx, dy) || 1
      const pull = (distance - length) * 0.09
      const [moveA, moveB] = [step[index.get(a) ?? -1], step[index.get(b) ?? -1]]
      if (moveA !== undefined) { moveA.x += dx / distance * pull; moveA.y += dy / distance * pull }
      if (moveB !== undefined) { moveB.x -= dx / distance * pull; moveB.y -= dy / distance * pull }
    }
    bodies.forEach((body, at) => {
      const move = step[at]
      if (move === undefined || body.fixed) return
      const most = 2 + 22 * heat
      const size = Math.hypot(move.x, move.y) || 1
      const scale = Math.min(1, most / size)
      body.x += move.x * scale
      body.y += move.y * scale
    })
    if (round > rounds / 3) settle(bodies, springs, 1)
  }
  turnNames(bodies, springs)
  settle(bodies, springs, 60)
  separate(bodies, springs)
  untangle(bodies, springs)
  turnNames(bodies, springs)
}

/** Put the name of a node with one line on the side away from that line, where the place is free. */
function turnNames(bodies: readonly Body[], springs: readonly Spring[]): void {
  for (const body of bodies) {
    const own = springs.filter(spring => spring.a === body || spring.b === body)
    const other = own.length !== 1 ? undefined : own[0]?.a === body ? own[0].b : own[0]?.a
    if (body.fixed || other === undefined) continue
    const above = other.y - body.y > Math.abs(other.x - body.x) * 0.5
    if (above === (body.size.above === true)) continue
    const turned = { ...body.size, above }
    const box = boxAt(body, turned)
    if (bodies.some(each => each !== body && boxesHit(box, boxAt(each, each.size)))) continue
    if (springs.some(spring => !own.includes(spring) && lineHits(spring.a, spring.b, box))) continue
    body.size = turned
  }
}

function settle(bodies: readonly Body[], springs: readonly Spring[], rounds: number): void {
  for (let round = 0; round < rounds; round += 1) {
    for (const spring of springs) for (const body of bodies) clearLine(spring, body)
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const [a, b] = [bodies[i], bodies[j]]
        if (a !== undefined && b !== undefined) pushApart(a, b)
      }
    }
  }
}

const boxesHit = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** Whether the straight line between two circles runs over a box. */
function lineHits(from: Point, to: Point, box: Box): boolean {
  let [enter, leave] = [0, 1]
  for (const [start, delta, low, high] of [
    [from.x, to.x - from.x, box.left, box.right], [from.y, to.y - from.y, box.top, box.bottom],
  ] as const) {
    if (Math.abs(delta) < 1e-6) { if (start < low || start > high) return false; continue }
    const [a, b] = [(low - start) / delta, (high - start) / delta]
    enter = Math.max(enter, Math.min(a, b))
    leave = Math.min(leave, Math.max(a, b))
  }
  return enter < leave
}

const side = (a: Point, b: Point, c: Point): number => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
const linesCross = (a: Point, b: Point, c: Point, d: Point): boolean =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0

/** Find the free place where a node's lines cross least, close to its linked nodes. Without a better place it stays. */
function findPlace(body: Body, placed: readonly Body[], springs: readonly Spring[], mustMove: boolean): void {
  const there = new Set(placed)
  const taken = placed.map(other => ({ body: other, box: boxAt(other, other.size, AIR / 2) }))
  const own = springs.flatMap(spring => spring.a === body ? [{ to: spring.b, length: spring.length }]
    : spring.b === body ? [{ to: spring.a, length: spring.length }] : []).filter(entry => there.has(entry.to))
  const others = springs.filter(spring => spring.a !== body && spring.b !== body && there.has(spring.a) && there.has(spring.b))
  const costAt = (at: Point, most: number): number => {
    const box = boxAt(at, body.size, AIR / 2)
    let cost = own.reduce((sum, { to, length }) => sum + Math.abs(Math.hypot(at.x - to.x, at.y - to.y) - length) / 60, 0)
    for (const spring of others) {
      if (cost >= most) return cost
      if (lineHits(spring.a, spring.b, box)) cost += 6
      for (const { to } of own) if (spring.a !== to && spring.b !== to && linesCross(at, to, spring.a, spring.b)) cost += 4
    }
    for (const { to } of own) for (const entry of taken) if (entry.body !== to && lineHits(at, to, entry.box)) cost += 6
    return cost
  }
  const near = own.length === 0 ? [{ x: body.x, y: body.y, length: 0 }] : own.map(({ to, length }) => ({ x: to.x, y: to.y, length }))
  const centre = { x: near.reduce((sum, at) => sum + at.x, 0) / near.length, y: near.reduce((sum, at) => sum + at.y, 0) / near.length }
  const first = near.length === 1 ? near[0]?.length ?? 0 : 0
  const towards = Math.atan2(body.y - centre.y, body.x - centre.x)
  let best: Point | undefined
  let least = mustMove ? Infinity : costAt(body, Infinity) - 1
  const [rings, gap, arc] = mustMove ? [60, 26, 16] : [9, 44, 34]
  for (let ring = 0; ring < rings && least > ring * 0.4; ring += 1) {
    const radius = first + ring * gap
    const turns = Math.max(12, Math.round(radius / arc))
    for (let turn = 0; turn < turns; turn += 1) {
      const angle = towards + (turn % 2 === 0 ? 1 : -1) * Math.ceil(turn / 2) * Math.PI * 2 / turns
      const at = { x: centre.x + Math.cos(angle) * radius, y: centre.y + Math.sin(angle) * radius }
      const box = boxAt(at, body.size, AIR / 2)
      if (taken.some(entry => boxesHit(box, entry.box))) continue
      const cost = costAt(at, least)
      if (cost < least) { best = at; least = cost }
    }
  }
  if (best !== undefined) { body.x = best.x; body.y = best.y }
}

/** Move nodes whose lines cross other lines or nodes to better places; leaves first, because they move freely. */
function untangle(bodies: readonly Body[], springs: readonly Spring[]): void {
  if (springs.length < 3 || springs.length > 260) return
  for (let pass = 0; pass < 3; pass += 1) {
    const tangled = new Map<Body, number>()
    springs.forEach((p, at) => {
      for (const q of springs.slice(at + 1)) {
        if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b || !linesCross(p.a, p.b, q.a, q.b)) continue
        for (const body of [p.a, p.b, q.a, q.b]) tangled.set(body, (tangled.get(body) ?? 0) + 1)
      }
      for (const body of bodies) {
        if (body === p.a || body === p.b || !lineHits(p.a, p.b, boxAt(body, body.size))) continue
        for (const each of [p.a, p.b, body]) tangled.set(each, (tangled.get(each) ?? 0) + 1)
      }
    })
    if (tangled.size === 0) return
    const links = (body: Body): number => springs.filter(spring => spring.a === body || spring.b === body).length
    const order = [...tangled.keys()].map(body => ({ body, links: links(body) }))
      .sort((a, b) => a.links - b.links || (tangled.get(b.body) ?? 0) - (tangled.get(a.body) ?? 0) || a.body.id.localeCompare(b.body.id))
    for (const { body } of order) findPlace(body, bodies.filter(other => other !== body), springs, false)
  }
}

/** Give every node that still touches another one a free place; large and well linked nodes stay. */
function separate(bodies: readonly Body[], springs: readonly Spring[]): void {
  const count = new Map<Body, number>()
  for (const { a, b } of springs) { count.set(a, (count.get(a) ?? 0) + 1); count.set(b, (count.get(b) ?? 0) + 1) }
  const placed: Body[] = []
  const order = [...bodies].sort((a, b) =>
    Number(b.fixed) - Number(a.fixed) || (count.get(b) ?? 0) - (count.get(a) ?? 0) || a.id.localeCompare(b.id))
  for (const body of order) {
    const box = boxAt(body, body.size)
    if (!body.fixed && placed.some(other => boxesHit(box, boxAt(other, other.size)))) findPlace(body, placed, springs, true)
    placed.push(body)
  }
}

/** Groups of nodes without a link between them, the largest first. */
function islands(bodies: readonly Body[], springs: readonly Spring[]): Body[][] {
  const root = new Map<Body, Body>()
  const find = (body: Body): Body => {
    let at = body
    for (let up = root.get(at); up !== undefined && up !== at; up = root.get(at)) at = up
    return at
  }
  for (const spring of springs) {
    const [a, b] = [find(spring.a), find(spring.b)]
    if (a !== b) root.set(a, b)
  }
  const groups = new Map<Body, Body[]>()
  for (const body of bodies) {
    const key = find(body)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [body])
    else group.push(body)
  }
  return [...groups.values()].sort((a, b) => b.length - a.length)
}

/** Turn a small group around its middle, so that groups of the same form do not look like the rows of a table. */
function turnGroup(group: readonly Body[], springs: readonly Spring[], angle: number): void {
  const { x: mx, y: my } = middleOf(group.map(body => boxAt(body, body.size)).reduce(joined))
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  for (const body of group) {
    const [x, y] = [body.x - mx, body.y - my]
    body.x = mx + x * cos - y * sin
    body.y = my + x * sin + y * cos
  }
  turnNames(group, springs)
  settle(group, springs, 40)
  separate(group, springs)
}

/**
 * Put separate groups around the largest one, or around what is already placed. Each takes the free place nearest to the
 * middle, searched from another side than the one before, so that all groups together read as one picture.
 */
function gather(groups: readonly Body[][], springsOf: (group: readonly Body[]) => readonly Spring[], kept: readonly Body[][]): void {
  const placed = kept.flat().map(body => boxAt(body, body.size))
  const lines = kept.flatMap(group => [...springsOf(group)])
  const middle = placed.length === 0 ? { x: 0, y: 0 } : middleOf(placed.reduce(joined))
  groups.forEach((group, index) => {
    const own = springsOf(group)
    const first = placed.length === 0
    if (!first && group.length > 1 && group.length <= TURNED_MOST) turnGroup(group, own, index * GOLDEN_ANGLE)
    const from = middleOf(group.map(body => boxAt(body, body.size)).reduce(joined))
    const fits = (x: number, y: number): boolean => {
      const moved = new Map(group.map(body => [body, { x: body.x + x, y: body.y + y }]))
      for (const [body, at] of moved) {
        const box = boxAt(at, body.size, GROUP_AIR)
        if (placed.some(other => boxesHit(box, other)) || lines.some(line => lineHits(line.a, line.b, box))) return false
      }
      return !own.some((spring) => {
        const [a, b] = [moved.get(spring.a), moved.get(spring.b)]
        return a !== undefined && b !== undefined
          && (placed.some(other => lineHits(a, b, other)) || lines.some(line => linesCross(a, b, line.a, line.b)))
      })
    }
    let [dx, dy] = [middle.x - from.x, middle.y - from.y]
    search: for (let reach = 0; !first; reach += GROUP_STEP) {
      for (let turn = 0; turn < 36; turn += 1) {
        const angle = index * GOLDEN_ANGLE + turn * Math.PI / 18
        const [x, y] = [middle.x - from.x + Math.cos(angle) * reach * ASPECT, middle.y - from.y + Math.sin(angle) * reach]
        if (fits(x, y)) { [dx, dy] = [x, y]; break search }
      }
    }
    for (const body of group) { body.x += dx; body.y += dy; placed.push(boxAt(body, body.size)) }
    lines.push(...own)
  })
}

/**
 * Place the shown nodes. The same input always gives the same picture.
 * @param nodes - shown nodes.
 * @param links - shown links.
 * @param before - positions to keep, so that opening a node does not move the others.
 * @param dots - whether memories are drawn as dots without their text.
 * @returns positions and sizes.
 */
export function layoutMap(nodes: readonly MapNode[], links: readonly MapLink[], before?: MapLayout, dots = false): MapLayout {
  const bodies: Body[] = nodes.map((node) => {
    const kept = before?.at.get(node.id)
    const size = nodeSize(node, dots)
    const above = before?.sizes.get(node.id)?.above
    return {
      id: node.id, size: above === undefined ? size : { ...size, above }, fixed: kept !== undefined, x: kept?.x ?? 0, y: kept?.y ?? 0,
    }
  })
  const byId = new Map(bodies.map(body => [body.id, body]))
  const pairs = new Map<string, Spring>()
  for (const link of links) {
    const [a, b] = [byId.get(link.source), byId.get(link.target)]
    if (a === undefined || b === undefined || a === b) continue
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`
    const length = springLength(a.size, b.size, link.relation)
    if ((pairs.get(key)?.length ?? 0) < length) pairs.set(key, { a, b, length })
  }
  const springs = [...pairs.values()]
  const groups = islands(bodies, springs)
  const springsOf = new Map<Body, Spring[]>()
  const groupOf = new Map<Body, Body>()
  for (const group of groups) for (const body of group) if (group[0] !== undefined) groupOf.set(body, group[0])
  for (const spring of springs) {
    const key = groupOf.get(spring.a)
    if (key === undefined) continue
    const list = springsOf.get(key)
    if (list === undefined) springsOf.set(key, [spring])
    else list.push(spring)
  }
  const ownSprings = (group: readonly Body[]): readonly Spring[] => group[0] === undefined ? [] : springsOf.get(group[0]) ?? []
  for (const group of groups) {
    const own = ownSprings(group)
    if (group.every(body => body.fixed)) continue
    if (!group.some(body => body.fixed)) { seed(group, own); relax(group, own); continue }
    // Added nodes look for free places; the known ones do not move.
    const placed = group.filter(body => body.fixed)
    const rest = new Set(group.filter(body => !body.fixed))
    while (rest.size > 0) {
      const near = (body: Body): Body | undefined => own
        .map(spring => spring.a === body ? spring.b : spring.b === body ? spring.a : undefined)
        .find(other => other !== undefined && placed.includes(other))
      const next = [...rest].find(body => near(body) !== undefined)
      const from = next === undefined ? undefined : near(next)
      if (next === undefined || from === undefined) break
      next.x = from.x * 1.2
      next.y = from.y * 1.2
      findPlace(next, bodies.filter(body => body.fixed || placed.includes(body)), own, true)
      placed.push(next)
      rest.delete(next)
    }
  }
  // Groups without a kept node gather around the picture that is already there.
  const kept = groups.filter(group => group.some(body => body.fixed))
  gather(groups.filter(group => !group.some(body => body.fixed)), ownSprings, kept)
  return {
    at: new Map(bodies.map(body => [body.id, { x: Math.round(body.x * 10) / 10, y: Math.round(body.y * 10) / 10 }])),
    sizes: new Map(bodies.map(body => [body.id, body.size])),
  }
}

/** Drawn line from rim to rim with room for an arrowhead, and the place of its words. */
export interface MapLine {
  readonly link: MapLink
  readonly path: string
  readonly from: Point
  readonly to: Point
  /** Middle of the line. */
  readonly middle: Point
  /** Direction of the words in degrees, never upside down. */
  readonly angle: number
  /** Direction of the arrowhead in degrees. */
  readonly head: number
  /** Free length between the circles. */
  readonly room: number
}

const degrees = (dy: number, dx: number): number => Math.atan2(dy, dx) * 180 / Math.PI

/**
 * Lines of the shown links. Several links between the same two nodes bend apart, and a line bends around a circle in its way.
 * @param links - shown links.
 * @param layout - placed map.
 * @returns drawable lines.
 */
export function linesOf(links: readonly MapLink[], layout: MapLayout): readonly MapLine[] {
  const pairs = new Map<string, MapLink[]>()
  for (const link of links) {
    const key = link.source < link.target ? `${link.source}|${link.target}` : `${link.target}|${link.source}`
    const list = pairs.get(key)
    if (list === undefined) pairs.set(key, [link])
    else list.push(link)
  }
  const circles = [...layout.at].map(([id, at]) => ({ id, at, radius: layout.sizes.get(id)?.radius ?? 0 }))
  /** Number of foreign circles a line bent by this much runs behind. */
  const hidden = (a: Point, b: Point, bend: number, link: MapLink): number => {
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const [cx, cy] = [(a.x + b.x) / 2 - (b.y - a.y) / length * bend * 2, (a.y + b.y) / 2 + (b.x - a.x) / length * bend * 2]
    const reach = length / 2 + Math.abs(bend)
    return circles.filter(({ id, at, radius }) => {
      if (id === link.source || id === link.target) return false
      if (Math.hypot(at.x - (a.x + b.x) / 2, at.y - (a.y + b.y) / 2) > reach + radius) return false
      for (let t = 0.04; t < 1; t += 0.04) {
        const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t]
        if (Math.hypot(p * a.x + q * cx + r * b.x - at.x, p * a.y + q * cy + r * b.y - at.y) < radius + 5) return true
      }
      return false
    }).length
  }
  const out: MapLine[] = []
  for (const group of pairs.values()) {
    group.forEach((link, index) => {
      const [a, b] = [layout.at.get(link.source), layout.at.get(link.target)]
      const [ra, rb] = [layout.sizes.get(link.source)?.radius, layout.sizes.get(link.target)?.radius]
      if (a === undefined || b === undefined || ra === undefined || rb === undefined) return
      const [dx, dy] = [b.x - a.x, b.y - a.y]
      const length = Math.hypot(dx, dy)
      if (length <= ra + rb + 4) return
      const flip = link.source < link.target ? 1 : -1
      let bend = (index - (group.length - 1) / 2) * 44 * flip
      if (group.length === 1) {
        // A line that would run behind a circle goes around it.
        let least = hidden(a, b, 0, link)
        for (const by of [18, -18, 32, -32, 48, -48, 66, -66]) {
          if (least === 0 || Math.abs(by) > length * 0.35) break
          const behind = hidden(a, b, by, link)
          if (behind < least) { least = behind; bend = by }
        }
      }
      const [nx, ny] = [-dy / length, dx / length]
      const control = { x: (a.x + b.x) / 2 + nx * bend * 2, y: (a.y + b.y) / 2 + ny * bend * 2 }
      const rim = (at: Point, radius: number): Point => {
        const [ox, oy] = [control.x - at.x, control.y - at.y]
        const far = Math.hypot(ox, oy) || 1
        return { x: at.x + ox / far * radius, y: at.y + oy / far * radius }
      }
      const from = rim(a, ra + 3)
      const to = rim(b, rb + 5)
      const angle = degrees(dy, dx)
      const middle = bend === 0
        ? { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
        : { x: (from.x + 2 * control.x + to.x) / 4, y: (from.y + 2 * control.y + to.y) / 4 }
      out.push({
        link, from, to, middle,
        path: bend === 0 ? `M${from.x} ${from.y}L${to.x} ${to.y}` : `M${from.x} ${from.y}Q${control.x} ${control.y} ${to.x} ${to.y}`,
        angle: angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle,
        head: bend === 0 ? angle : degrees(to.y - control.y, to.x - control.x),
        room: length - ra - rb,
      })
    })
  }
  return out
}

/**
 * Lines whose words fit: long enough, clear of every node and of the words already placed.
 * @param lines - drawn lines, the most important first.
 * @param layout - placed map.
 * @param scale - text size relative to the map, above 1 when the map is zoomed out.
 * @param among - nodes to keep clear of; all of them when absent.
 * @returns ids of links whose words are shown.
 */
export function wordsThatFit(lines: readonly MapLine[], layout: MapLayout, scale = 1, among?: ReadonlySet<string>): ReadonlySet<string> {
  const taken: Box[] = []
  for (const id of among ?? layout.at.keys()) {
    const box = nodeBox(layout, id)
    if (box !== undefined) taken.push(box)
  }
  const out = new Set<string>()
  for (const line of lines) {
    if (line.link.relation === undefined) continue
    const width = textWidth(line.link.relation) * 0.86 * scale
    if (width + 12 > line.room) continue
    const [cos, sin] = [Math.cos(line.angle * Math.PI / 180), Math.sin(line.angle * Math.PI / 180)]
    const parts: Box[] = [-0.5, -0.25, 0, 0.25, 0.5].map((at) => {
      const [x, y] = [line.middle.x + cos * width * at, line.middle.y + sin * width * at]
      return { left: x - 6 * scale, right: x + 6 * scale, top: y - 7 * scale, bottom: y + 7 * scale }
    })
    if (parts.some(part => taken.some(box => boxesHit(part, box)))) continue
    taken.push(...parts)
    out.add(line.link.id)
  }
  return out
}

/**
 * Names that fit when the map is zoomed out and names are drawn larger than the map: clear of other circles and names,
 * on their own side of the circle or else on the other one.
 * @param nodes - shown nodes, the most important first.
 * @param layout - placed map.
 * @param scale - text size relative to the map.
 * @returns shown names by node id, with the side they stand on.
 */
export function namesThatFit(nodes: readonly MapNode[], layout: MapLayout, scale: number): ReadonlyMap<string, 'above' | 'below'> {
  const taken: Box[] = []
  const circles = nodes.flatMap(({ id }) => {
    const [at, radius] = [layout.at.get(id), layout.sizes.get(id)?.radius]
    return at === undefined || radius === undefined ? []
      : [{ id, box: { left: at.x - radius, right: at.x + radius, top: at.y - radius, bottom: at.y + radius } }]
  })
  const out = new Map<string, 'above' | 'below'>()
  for (const node of nodes) {
    const [at, size] = [layout.at.get(node.id), layout.sizes.get(node.id)]
    if (at === undefined || size === undefined || size.labelWidth === 0) continue
    // A name on one line is drawn with 4 px more padding than the layout reserves.
    const [half, height] = [(size.labelWidth + (size.labelHeight > LINE ? 0 : 4)) * scale / 2, size.labelHeight * scale]
    const boxOn = (place: 'above' | 'below'): Box => {
      const top = place === 'above' ? at.y - size.radius - LABEL_GAP - height : at.y + size.radius + LABEL_GAP
      return { left: at.x - half, right: at.x + half, top, bottom: top + height }
    }
    const own = size.above === true ? 'above' : 'below'
    const place = scale <= 1 ? own : ([own, own === 'above' ? 'below' : 'above'] as const).find((each) => {
      const box = boxOn(each)
      return !taken.some(other => boxesHit(box, other)) && !circles.some(circle => circle.id !== node.id && boxesHit(box, circle.box))
    })
    if (place === undefined) continue
    taken.push(boxOn(place))
    out.set(node.id, place)
  }
  return out
}
