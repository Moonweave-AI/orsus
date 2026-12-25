/** Left-to-right column layout for step and dependency graphs whose lines never cross a card. */

/** One card of the graph. */
export interface LayeredGraphNode {
  readonly id: string
  readonly width: number
  readonly height: number
}

/** One directed line between two cards. */
export interface LayeredGraphEdge {
  readonly from: string
  readonly to: string
}

/** Distances of the layout in px. */
export interface LayeredGraphOptions {
  /** Space between two columns, where lines bend; default 72. */
  readonly columnGap?: number
  /** Space between two cards of a column; default 16. */
  readonly rowGap?: number
}

/** Top left corner and column of one placed card. */
export interface LayeredGraphPosition {
  readonly x: number
  readonly y: number
  readonly column: number
}

/** One drawn line with its SVG path. */
export interface LayeredGraphLine extends LayeredGraphEdge {
  readonly path: string
}

/** A placed graph; all coordinates start at 0. */
export interface LayeredGraphLayout {
  readonly nodes: ReadonlyMap<string, LayeredGraphPosition>
  readonly edges: readonly LayeredGraphLine[]
  readonly width: number
  readonly height: number
}

/** A card, or the free lane a long line keeps in a column it passes. */
interface Cell {
  readonly key: string
  readonly column: number
  readonly height: number
  readonly lane: boolean
  readonly before: Cell[]
  readonly after: Cell[]
  centre: number
}

const LANE_HEIGHT = 8
const LANE_GAP = 4
const ORDER_SWEEPS = 8
const PLACE_SWEEPS = 6

/** Drop unknown ends, loops onto the same card, repeats, and lines that would close a circle. */
function forwardEdges(ids: readonly string[], edges: readonly LayeredGraphEdge[]): Map<string, Set<string>> {
  const next = new Map(ids.map(id => [id, new Set<string>()]))
  for (const { from, to } of edges) if (from !== to && next.has(to)) next.get(from)?.add(to)
  const state = new Map<string, 'open' | 'closed'>()
  const visit = (id: string): void => {
    state.set(id, 'open')
    const targets = next.get(id) ?? new Set<string>()
    for (const target of [...targets]) {
      if (state.get(target) === 'open') targets.delete(target)
      else if (state.get(target) === undefined) visit(target)
    }
    state.set(id, 'closed')
  }
  for (const id of ids) if (state.get(id) === undefined) visit(id)
  return next
}

/** Give every card the column after its last predecessor. */
function columnsOf(ids: readonly string[], next: ReadonlyMap<string, ReadonlySet<string>>): Map<string, number> {
  const open = new Map(ids.map(id => [id, 0]))
  for (const targets of next.values()) for (const target of targets) open.set(target, (open.get(target) ?? 0) + 1)
  const column = new Map(ids.map(id => [id, 0]))
  const queue = ids.filter(id => open.get(id) === 0)
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const target of next.get(id) ?? []) {
      column.set(target, Math.max(column.get(target) ?? 0, (column.get(id) ?? 0) + 1))
      const left = (open.get(target) ?? 1) - 1
      open.set(target, left)
      if (left === 0) queue.push(target)
    }
  }
  return column
}

/** Remove a line when a longer way over other cards already says the same. */
function dropImplied(ids: readonly string[], next: Map<string, Set<string>>, column: ReadonlyMap<string, number>): void {
  const reach = new Map<string, Set<string>>()
  for (const id of [...ids].sort((a, b) => (column.get(b) ?? 0) - (column.get(a) ?? 0))) {
    const direct = next.get(id) ?? new Set<string>()
    const beyond = new Set([...direct].flatMap(target => [...reach.get(target) ?? []]))
    for (const target of beyond) direct.delete(target)
    reach.set(id, new Set([...direct, ...beyond]))
  }
}

/** Count crossings between neighbouring columns in their present order. */
function crossings(columns: readonly (readonly Cell[])[]): number {
  let count = 0
  for (const cells of columns) {
    const ends = cells.flatMap(cell => cell.after.map(target => (columns[target.column] ?? []).indexOf(target)).sort((a, b) => a - b))
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) if ((ends[i] ?? 0) > (ends[j] ?? 0)) count++
  }
  return count
}

/** Order each column by the mean place of its neighbours and keep the order with the fewest crossings. */
function order(columns: Cell[][]): Cell[][] {
  let best = columns.map(cells => [...cells])
  let fewest = crossings(best)
  const now = columns.map(cells => [...cells])
  for (let sweep = 0; sweep < ORDER_SWEEPS && fewest > 0; sweep++) {
    const forward = sweep % 2 === 0
    const indexes = now.map((_, index) => index)
    for (const index of forward ? indexes : indexes.reverse()) {
      const cells = now[index] ?? []
      const beside = now[forward ? index - 1 : index + 1]
      if (beside === undefined) continue
      const place = new Map(cells.map((cell, position) => {
        const around = (forward ? cell.before : cell.after).map(other => beside.indexOf(other))
        return [cell, around.length === 0 ? position : around.reduce((sum, at) => sum + at, 0) / around.length] as const
      }))
      now[index] = [...cells].sort((a, b) => (place.get(a) ?? 0) - (place.get(b) ?? 0))
    }
    const found = crossings(now)
    if (found < fewest) {
      fewest = found
      best = now.map(cells => [...cells])
    }
  }
  return best
}

/** Move the cells of one column as near to their wishes as their order and distances allow. */
function settle(cells: readonly Cell[], wishes: readonly number[], rowGap: number): void {
  let offset = 0
  const offsets = cells.map((cell, index) => {
    const above = cells[index - 1]
    if (above !== undefined) offset += (above.height + cell.height) / 2 + (above.lane && cell.lane ? LANE_GAP : rowGap)
    return offset
  })
  const blocks: { sum: number; count: number }[] = []
  for (const [index, wish] of wishes.entries()) {
    let block = { sum: wish - (offsets[index] ?? 0), count: 1 }
    for (let last = blocks.at(-1); last !== undefined && last.sum / last.count >= block.sum / block.count; last = blocks.at(-1)) {
      block = { sum: last.sum + block.sum, count: last.count + block.count }
      blocks.pop()
    }
    blocks.push(block)
  }
  let index = 0
  for (const block of blocks) {
    for (let taken = 0; taken < block.count; taken++, index++) {
      const cell = cells[index]
      if (cell !== undefined) cell.centre = block.sum / block.count + (offsets[index] ?? 0)
    }
  }
}

const mean = (cells: readonly Cell[]): number => cells.reduce((sum, cell) => sum + cell.centre, 0) / cells.length

/**
 * Place cards in columns by dependency and draw lines that bend only between columns.
 * Implied and repeated lines are left out; a line that would close a circle is left out as well.
 * The result depends only on the input and its order, so equal data keeps equal places.
 * @param nodes - cards with their drawn size, in reading order.
 * @param edges - lines from an earlier card to a later one; ends without a card are skipped.
 * @param options - distances between columns and cards.
 * @returns card corners, SVG paths and the total size.
 */
export function layeredGraph(
  nodes: readonly LayeredGraphNode[], edges: readonly LayeredGraphEdge[], options: LayeredGraphOptions = {},
): LayeredGraphLayout {
  const { columnGap = 72, rowGap = 16 } = options
  const ids = [...new Set(nodes.map(node => node.id))]
  const size = new Map(nodes.map(node => [node.id, node]))
  const next = forwardEdges(ids, edges)
  const column = columnsOf(ids, next)
  dropImplied(ids, next, column)

  const columns: Cell[][] = Array.from({ length: Math.max(0, ...[...column.values()].map(at => at + 1)) }, () => [])
  const add = (key: string, at: number, height: number, lane: boolean): Cell => {
    const cell: Cell = { key, column: at, height, lane, before: [], after: [], centre: 0 }
    columns[at]?.push(cell)
    return cell
  }
  const cards = new Map(ids.map(id => [id, add(id, column.get(id) ?? 0, size.get(id)?.height ?? 0, false)]))
  const lines: { readonly from: string; readonly to: string; readonly cells: readonly Cell[] }[] = []
  for (const from of ids) {
    const start = cards.get(from)
    if (start === undefined) continue
    // Long lines of one card share a lane until they part.
    const lanes: Cell[] = []
    for (const to of next.get(from) ?? []) {
      const end = cards.get(to)
      if (end === undefined) continue
      const passed = end.column - start.column - 1
      while (lanes.length < passed) {
        const at = start.column + lanes.length + 1
        lanes.push(add(`${from} ${String(at)}`, at, LANE_HEIGHT, true))
      }
      const cells = [start, ...lanes.slice(0, passed), end]
      for (const [index, cell] of cells.entries()) {
        const following = cells[index + 1]
        if (following === undefined || cell.after.includes(following)) continue
        cell.after.push(following)
        following.before.push(cell)
      }
      lines.push({ from, to, cells })
    }
  }

  const ordered = order(columns)
  for (const cells of ordered) settle(cells, cells.map(() => 0), rowGap)
  for (let sweep = 0; sweep < PLACE_SWEEPS; sweep++) {
    for (const cells of sweep % 2 === 0 ? ordered : [...ordered].reverse()) {
      settle(cells, cells.map((cell) => {
        const around = [...cell.before, ...cell.after]
        return around.length === 0 ? cell.centre : mean(around)
      }), rowGap)
    }
  }

  const all = ordered.flat()
  const top = all.reduce((least, cell) => Math.min(least, cell.centre - cell.height / 2), Infinity)
  const bottom = all.reduce((most, cell) => Math.max(most, cell.centre + cell.height / 2), -Infinity)
  const widths = ordered.map(cells => Math.max(0, ...cells.map(cell => cell.lane ? 0 : size.get(cell.key)?.width ?? 0)))
  const lefts = widths.map((_, index) => widths.slice(0, index).reduce((sum, width) => sum + width + columnGap, 0))
  const round = (value: number): number => Math.round(value * 10) / 10
  const middle = (cell: Cell): number => round(cell.centre - top)

  const placed = new Map<string, LayeredGraphPosition>()
  for (const id of ids) {
    const cell = cards.get(id)
    if (cell !== undefined) {
      placed.set(id, { x: lefts[cell.column] ?? 0, y: round(cell.centre - top - cell.height / 2), column: cell.column })
    }
  }
  const drawn = lines.map(({ from, to, cells }) => {
    const start = (lefts[cells[0]?.column ?? 0] ?? 0) + (size.get(from)?.width ?? 0)
    const first = cells[0]
    let path = first === undefined ? '' : `M${String(start)} ${String(middle(first))}`
    for (const [index, cell] of cells.entries()) {
      const following = cells[index + 1]
      if (following === undefined) break
      const right = (lefts[cell.column] ?? 0) + (widths[cell.column] ?? 0)
      const left = lefts[following.column] ?? 0
      const half = (left - right) / 2
      path += ` H${String(right)} C${String(right + half)} ${String(middle(cell))} ${String(left - half)} ${String(middle(following))}`
      path += ` ${String(left)} ${String(middle(following))}`
    }
    return { from, to, path }
  })
  return {
    nodes: placed,
    edges: drawn,
    width: widths.reduce((sum, width) => sum + width, 0) + columnGap * Math.max(0, widths.length - 1),
    height: all.length === 0 ? 0 : round(bottom - top),
  }
}
