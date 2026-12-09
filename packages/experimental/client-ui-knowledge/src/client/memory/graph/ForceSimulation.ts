/**
 * Physics Force-Directed Layout Engine for the Knowledge Graph.
 * Combines a pool-allocated Barnes-Hut quadtree for O(N log N) repulsion, a spatial-hash grid for
 * O(N) non-overlap collision resolution, Hookean topology springs, gentle community centroid cohesion,
 * and automatic sleep when kinetic energy settles.
 */

/** Minimal node descriptor consumed by {@link ForceSimulation}. */
export interface SimNodeInput {
  readonly id: string
  readonly radius: number
  readonly mass: number
  readonly communityIndex: number
  readonly degree: number
}

/** Minimal weighted edge descriptor consumed by {@link ForceSimulation}. */
export interface SimEdgeInput {
  readonly source: string
  readonly target: string
  readonly weight: number
}

/** Tunable physics multipliers controlled from Memory Settings. */
export interface SimPhysicsParams {
  readonly repulsion: number
  readonly linkDistance: number
  readonly collisionGap: number
}

function hashId(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function organicCoord(seed: number, spread: number): readonly [number, number] {
  const u1 = Math.max(1e-6, ((seed ^ 0x9e3779b9) >>> 0) / 4294967296)
  const u2 = ((Math.imul(seed, 2246822519) >>> 0) / 4294967296)
  const r = Math.sqrt(-2 * Math.log(u1)) * spread * 0.45
  const theta = u2 * Math.PI * 2
  return [Math.cos(theta) * r, Math.sin(theta) * r]
}

class BarnesHutTree {
  private cap = 0
  private count = 0
  private cx = new Float64Array(0)
  private cy = new Float64Array(0)
  private half = new Float64Array(0)
  private mass = new Float64Array(0)
  private comX = new Float64Array(0)
  private comY = new Float64Array(0)
  private body = new Int32Array(0)
  private c0 = new Int32Array(0)
  private c1 = new Int32Array(0)
  private c2 = new Int32Array(0)
  private c3 = new Int32Array(0)
  private readonly stack = new Int32Array(256)

  private ensureCapacity(minCap: number): void {
    if (this.cap >= minCap) return
    const next = Math.max(minCap, this.cap * 2, 1024)
    const growF = (a: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => {
      const b = new Float64Array(next)
      b.set(a)
      return b
    }
    const growI = (a: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> => {
      const b = new Int32Array(next)
      b.set(a)
      return b
    }
    this.cx = growF(this.cx)
    this.cy = growF(this.cy)
    this.half = growF(this.half)
    this.mass = growF(this.mass)
    this.comX = growF(this.comX)
    this.comY = growF(this.comY)
    this.body = growI(this.body)
    this.c0 = growI(this.c0)
    this.c1 = growI(this.c1)
    this.c2 = growI(this.c2)
    this.c3 = growI(this.c3)
    this.cap = next
  }

  private alloc(cx: number, cy: number, half: number): number {
    if (this.count >= this.cap) this.ensureCapacity(this.count + 1024)
    const idx = this.count++
    this.cx[idx] = cx
    this.cy[idx] = cy
    this.half[idx] = half
    this.mass[idx] = 0
    this.comX[idx] = 0
    this.comY[idx] = 0
    this.body[idx] = -1
    this.c0[idx] = -1
    this.c1[idx] = -1
    this.c2[idx] = -1
    this.c3[idx] = -1
    return idx
  }

  build(n: number, xs: Float64Array, ys: Float64Array, ms: Float64Array): void {
    this.count = 0
    if (n === 0) return
    this.ensureCapacity(Math.max(1024, n * 4))

    let minX = xs[0] ?? 0
    let maxX = minX
    let minY = ys[0] ?? 0
    let maxY = minY
    for (let i = 1; i < n; i++) {
      const x = xs[i] ?? 0
      const y = ys[i] ?? 0
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const cx = (minX + maxX) * 0.5
    const cy = (minY + maxY) * 0.5
    const half = Math.max(64, (maxX - minX) * 0.5, (maxY - minY) * 0.5) + 16
    this.alloc(cx, cy, half)

    for (let i = 0; i < n; i++) {
      this.insert(0, i, xs[i] ?? 0, ys[i] ?? 0, ms[i] ?? 1, xs, ys, ms, 0)
    }

    for (let q = 0; q < this.count; q++) {
      const m = this.mass[q] ?? 0
      if (m > 0) {
        this.comX[q] = (this.comX[q] ?? 0) / m
        this.comY[q] = (this.comY[q] ?? 0) / m
      }
    }
  }

  private quadrant(node: number, px: number, py: number): number {
    const right = px >= (this.cx[node] ?? 0) ? 1 : 0
    const bottom = py >= (this.cy[node] ?? 0) ? 2 : 0
    return right | bottom
  }

  private getOrCreateChild(node: number, q: number): number {
    const arr = q === 0 ? this.c0 : q === 1 ? this.c1 : q === 2 ? this.c2 : this.c3
    let child = arr[node] ?? -1
    if (child !== -1) return child
    const h2 = (this.half[node] ?? 0) * 0.5
    const ncx = (this.cx[node] ?? 0) + ((q & 1) ? h2 : -h2)
    const ncy = (this.cy[node] ?? 0) + ((q & 2) ? h2 : -h2)
    child = this.alloc(ncx, ncy, h2)
    if (q === 0) this.c0[node] = child
    else if (q === 1) this.c1[node] = child
    else if (q === 2) this.c2[node] = child
    else this.c3[node] = child
    return child
  }

  private insert(
    root: number,
    bodyIdx: number,
    px: number,
    py: number,
    pm: number,
    xs: Float64Array,
    ys: Float64Array,
    ms: Float64Array,
    depth: number,
  ): void {
    let cur = root
    let d = depth
    while (d < 22) {
      this.mass[cur] = (this.mass[cur] ?? 0) + pm
      this.comX[cur] = (this.comX[cur] ?? 0) + px * pm
      this.comY[cur] = (this.comY[cur] ?? 0) + py * pm

      const b = this.body[cur] ?? -1
      if (b === -1) {
        this.body[cur] = bodyIdx
        return
      }
      if (b >= 0) {
        const ex = xs[b] ?? 0
        const ey = ys[b] ?? 0
        if (Math.abs(ex - px) < 0.01 && Math.abs(ey - py) < 0.01) return
        this.body[cur] = -2
        const eq = this.quadrant(cur, ex, ey)
        const eChild = this.getOrCreateChild(cur, eq)
        this.insert(eChild, b, ex, ey, ms[b] ?? 1, xs, ys, ms, d + 1)
      }
      const q = this.quadrant(cur, px, py)
      cur = this.getOrCreateChild(cur, q)
      d++
    }
  }

  applyRepulsion(
    i: number,
    px: number,
    py: number,
    strength: number,
    theta2: number,
    soft2: number,
    outFx: Float64Array,
    outFy: Float64Array,
  ): void {
    if (this.count === 0) return
    let fx = 0
    let fy = 0
    const stack = this.stack
    let sp = 0
    stack[sp++] = 0

    while (sp > 0) {
      const q = stack[--sp] ?? 0
      const m = this.mass[q] ?? 0
      if (m <= 0) continue
      const b = this.body[q] ?? -1
      if (b === i) continue

      const dx = (this.comX[q] ?? 0) - px
      const dy = (this.comY[q] ?? 0) - py
      const d2 = dx * dx + dy * dy + soft2
      const w = (this.half[q] ?? 0) * 2

      if (b >= 0 || (w * w) / d2 < theta2) {
        const invDist = 1 / Math.sqrt(d2)
        const f = (strength * m) / d2
        fx -= dx * invDist * f
        fy -= dy * invDist * f
      } else {
        const c0 = this.c0[q] ?? -1
        const c1 = this.c1[q] ?? -1
        const c2 = this.c2[q] ?? -1
        const c3 = this.c3[q] ?? -1
        if (c0 !== -1 && sp < stack.length) stack[sp++] = c0
        if (c1 !== -1 && sp < stack.length) stack[sp++] = c1
        if (c2 !== -1 && sp < stack.length) stack[sp++] = c2
        if (c3 !== -1 && sp < stack.length) stack[sp++] = c3
      }
    }

    outFx[i] = (outFx[i] ?? 0) + fx
    outFy[i] = (outFy[i] ?? 0) + fy
  }
}

/** Barnes-Hut + Spatial-Hash force-directed layout simulation with spatial position preservation. */
export class ForceSimulation {
  /** Number of simulated nodes. */
  n = 0
  /** Node identifiers indexed by buffer slot. */
  ids: string[] = []
  /** Lookup map from node identifier to buffer slot index. */
  idToIndex = new Map<string, number>()

  /** World X coordinates per node. */
  x = new Float64Array(0)
  /** World Y coordinates per node. */
  y = new Float64Array(0)
  /** Velocity X components per node. */
  vx = new Float64Array(0)
  /** Velocity Y components per node. */
  vy = new Float64Array(0)
  /** Accumulated force X per node. */
  fx = new Float64Array(0)
  /** Accumulated force Y per node. */
  fy = new Float64Array(0)
  /** Base world radii per node. */
  radius = new Float64Array(0)
  /** Inertial masses per node. */
  mass = new Float64Array(0)
  /** Incident edge counts per node. */
  degree = new Int32Array(0)
  /** Topic cluster palette indices per node. */
  commIdx = new Int32Array(0)
  /** Per-node drag pin flags (`1` when held by pointer). */
  pinned = new Uint8Array(0)

  /** Number of active spring edges. */
  edgeCount = 0
  /** Source node index per edge. */
  edgeSrc = new Int32Array(0)
  /** Target node index per edge. */
  edgeDst = new Int32Array(0)
  /** Spring stiffness weight per edge. */
  edgeWeight = new Float32Array(0)

  /** Current simulation cooling alpha in `[0, 1]`. */
  alpha = 0
  /** True when the simulation has settled and stopped ticking. */
  sleeping = true
  /** Buffer index of the currently dragged node, or `-1`. */
  draggingIndex = -1

  private params: SimPhysicsParams = { repulsion: 1, linkDistance: 1, collisionGap: 1 }
  private readonly tree = new BarnesHutTree()
  private readonly globalPositions = new Map<string, { readonly x: number; readonly y: number }>()
  private readonly commSumX = new Float64Array(16)
  private readonly commSumY = new Float64Array(16)
  private readonly commCnt = new Int32Array(16)

  /**
   * Update force multipliers and optionally reheat when values change.
   * @param next - updated physics multipliers.
   * @param reheat - force reheat even if multipliers are unchanged.
   */
  setParams(next: SimPhysicsParams, reheat = false): void {
    const changed = Math.abs(next.repulsion - this.params.repulsion) > 1e-4
      || Math.abs(next.linkDistance - this.params.linkDistance) > 1e-4
      || Math.abs(next.collisionGap - this.params.collisionGap) > 1e-4
    this.params = next
    if (changed || reheat) this.reheat(0.75)
  }

  /**
   * Replace active nodes and edges while preserving Global positions across scope transitions.
   * @param nodes - node physics inputs.
   * @param edges - edge spring inputs.
   * @param options - preservation and Local focus anchoring options.
   */
  setGraph(
    nodes: readonly SimNodeInput[],
    edges: readonly SimEdgeInput[],
    options?: {
      readonly preservePositions?: boolean
      readonly scope?: 'global' | 'local'
      readonly prevScope?: 'global' | 'local'
      readonly centerNodeId?: string | null
    },
  ): void {
    const preserve = options?.preservePositions ?? true
    const prevScope = options?.prevScope ?? 'global'
    const nextScope = options?.scope ?? 'global'
    if (preserve && this.n > 0 && prevScope === 'global') {
      for (let i = 0; i < this.n; i++) {
        const id = this.ids[i]
        if (id !== undefined) this.globalPositions.set(id, { x: this.x[i] ?? 0, y: this.y[i] ?? 0 })
      }
    } else if (!preserve) {
      this.globalPositions.clear()
    }

    const n = nodes.length
    this.n = n
    this.ids = new Array<string>(n)
    this.idToIndex.clear()

    this.x = new Float64Array(n)
    this.y = new Float64Array(n)
    this.vx = new Float64Array(n)
    this.vy = new Float64Array(n)
    this.fx = new Float64Array(n)
    this.fy = new Float64Array(n)
    this.radius = new Float64Array(n)
    this.mass = new Float64Array(n)
    this.degree = new Int32Array(n)
    this.commIdx = new Int32Array(n)
    this.pinned = new Uint8Array(n)

    const spread = Math.max(160, Math.sqrt(Math.max(1, n)) * 52)
    let newNodeCount = 0

    for (let i = 0; i < n; i++) {
      const node = nodes[i]
      if (node === undefined) continue
      this.ids[i] = node.id
      this.idToIndex.set(node.id, i)
      this.radius[i] = node.radius
      this.mass[i] = Math.max(0.8, node.mass)
      this.degree[i] = node.degree
      this.commIdx[i] = node.communityIndex & 15

      const prev = preserve && nextScope === 'global' ? this.globalPositions.get(node.id) : undefined
      if (prev !== undefined) {
        this.x[i] = prev.x
        this.y[i] = prev.y
      } else {
        newNodeCount++
        if (options?.centerNodeId && node.id === options.centerNodeId) {
          this.x[i] = 0
          this.y[i] = 0
        } else {
          const seed = hashId(node.id)
          const [ox, oy] = organicCoord(seed, spread)
          const cSeed = hashId(`comm:${node.communityIndex}`)
          const [cx, cy] = organicCoord(cSeed, spread * 0.42)
          this.x[i] = ox + cx
          this.y[i] = oy + cy
        }
      }
    }

    const validSrc: number[] = []
    const validDst: number[] = []
    const validW: number[] = []
    for (const e of edges) {
      const si = this.idToIndex.get(e.source)
      const ti = this.idToIndex.get(e.target)
      if (si === undefined || ti === undefined || si === ti) continue
      validSrc.push(si)
      validDst.push(ti)
      validW.push(e.weight)
    }
    this.edgeCount = validSrc.length
    this.edgeSrc = Int32Array.from(validSrc)
    this.edgeDst = Int32Array.from(validDst)
    this.edgeWeight = Float32Array.from(validW)

    if (n > 0 && newNodeCount > 0) {
      this.alpha = 1.0
      this.sleeping = false
      const warmupSteps = n <= 160 ? 60 : n <= 1200 ? 18 : 5
      for (let k = 0; k < warmupSteps; k++) this.tick()
    } else {
      this.alpha = 0
      this.sleeping = true
    }
  }

  /**
   * Wake the simulation with a fresh cooling alpha.
   * @param targetAlpha - minimum alpha energy to inject.
   */
  reheat(targetAlpha = 0.85): void {
    if (this.n === 0) return
    this.alpha = Math.max(this.alpha, targetAlpha)
    this.sleeping = false
  }

  /**
   * Pin one node under the pointer at the start of a drag gesture.
   * @param index - node index.
   * @param wx - world x coordinate.
   * @param wy - world y coordinate.
   */
  startDrag(index: number, wx: number, wy: number): void {
    if (index < 0 || index >= this.n) return
    this.draggingIndex = index
    this.pinned[index] = 1
    this.x[index] = wx
    this.y[index] = wy
    this.vx[index] = 0
    this.vy[index] = 0
    this.alpha = Math.max(this.alpha, 0.28)
    this.sleeping = false
  }

  /**
   * Move the currently dragged node in world coordinates.
   * @param wx - world x coordinate.
   * @param wy - world y coordinate.
   */
  moveDrag(wx: number, wy: number): void {
    const i = this.draggingIndex
    if (i < 0 || i >= this.n) return
    this.x[i] = wx
    this.y[i] = wy
    this.vx[i] = 0
    this.vy[i] = 0
    this.alpha = Math.max(this.alpha, 0.24)
    this.sleeping = false
  }

  /** Release the dragged node and allow local forces to cool smoothly. */
  endDrag(): void {
    const i = this.draggingIndex
    if (i >= 0 && i < this.n) this.pinned[i] = 0
    this.draggingIndex = -1
    this.alpha = Math.min(this.alpha, 0.22)
  }

  /**
   * Advance the simulation by one symplectic integration step.
   * @returns true while the simulation remains active.
   */
  tick(): boolean {
    const n = this.n
    if (n === 0 || (this.sleeping && this.draggingIndex < 0)) {
      this.sleeping = true
      return false
    }

    const alpha = this.draggingIndex >= 0 ? Math.max(this.alpha, 0.2) : this.alpha
    this.fx.fill(0)
    this.fy.fill(0)

    const theta = n <= 500 ? 0.75 : n <= 2500 ? 0.98 : 1.25
    const theta2 = theta * theta
    const repStrength = (n > 2000 ? 480 : n > 300 ? 920 : 1650) * this.params.repulsion
    const soft2 = 32 * 32

    this.tree.build(n, this.x, this.y, this.mass)
    for (let i = 0; i < n; i++) {
      this.tree.applyRepulsion(i, this.x[i] ?? 0, this.y[i] ?? 0, repStrength, theta2, soft2, this.fx, this.fy)
    }

    const baseLen = (n > 2000 ? 52 : n > 300 ? 74 : 96) * this.params.linkDistance
    const linkStiffness = n > 2000 ? 0.055 : 0.068
    for (let e = 0; e < this.edgeCount; e++) {
      const s = this.edgeSrc[e] ?? 0
      const t = this.edgeDst[e] ?? 0
      const dx = (this.x[t] ?? 0) - (this.x[s] ?? 0)
      const dy = (this.y[t] ?? 0) - (this.y[s] ?? 0)
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.001
      const degScale = 1 + 0.14 * Math.log1p(((this.degree[s] ?? 0) + (this.degree[t] ?? 0)) * 0.5)
      const desired = baseLen * degScale
      const w = 0.55 + (this.edgeWeight[e] ?? 1) * 0.45
      const force = (dist - desired) * linkStiffness * w
      const ux = (dx / dist) * force
      const uy = (dy / dist) * force
      this.fx[s] = (this.fx[s] ?? 0) + ux
      this.fy[s] = (this.fy[s] ?? 0) + uy
      this.fx[t] = (this.fx[t] ?? 0) - ux
      this.fy[t] = (this.fy[t] ?? 0) - uy
    }

    this.commSumX.fill(0)
    this.commSumY.fill(0)
    this.commCnt.fill(0)
    for (let i = 0; i < n; i++) {
      const c = this.commIdx[i] ?? 0
      this.commSumX[c] = (this.commSumX[c] ?? 0) + (this.x[i] ?? 0)
      this.commSumY[c] = (this.commSumY[c] ?? 0) + (this.y[i] ?? 0)
      this.commCnt[c] = (this.commCnt[c] ?? 0) + 1
    }
    const clusterPull = 0.012
    for (let i = 0; i < n; i++) {
      const c = this.commIdx[i] ?? 0
      const cnt = this.commCnt[c] ?? 0
      if (cnt > 1) {
        const cx = (this.commSumX[c] ?? 0) / cnt
        const cy = (this.commSumY[c] ?? 0) / cnt
        this.fx[i] = (this.fx[i] ?? 0) + (cx - (this.x[i] ?? 0)) * clusterPull
        this.fy[i] = (this.fy[i] ?? 0) + (cy - (this.y[i] ?? 0)) * clusterPull
      }
    }

    const centerStrength = n > 2000 ? 0.009 : 0.014
    for (let i = 0; i < n; i++) {
      this.fx[i] = (this.fx[i] ?? 0) - (this.x[i] ?? 0) * centerStrength
      this.fy[i] = (this.fy[i] ?? 0) - (this.y[i] ?? 0) * centerStrength
    }

    const minGap = (n > 2000 ? 12 : 20) * this.params.collisionGap
    const cellSize = Math.max(44, 2 * (18 + minGap))
    const invCell = 1 / cellSize
    const grid = new Map<number, number[]>()

    for (let i = 0; i < n; i++) {
      const gx = Math.floor((this.x[i] ?? 0) * invCell)
      const gy = Math.floor((this.y[i] ?? 0) * invCell)
      const key = ((gx + 32768) << 16) ^ (gy + 32768)
      const bucket = grid.get(key)
      if (bucket !== undefined) bucket.push(i)
      else grid.set(key, [i])
    }

    const colStrength = 0.52
    for (let i = 0; i < n; i++) {
      const gx = Math.floor((this.x[i] ?? 0) * invCell)
      const gy = Math.floor((this.y[i] ?? 0) * invCell)
      const ri = this.radius[i] ?? 8
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const key = ((gx + ox + 32768) << 16) ^ (gy + oy + 32768)
          const bucket = grid.get(key)
          if (bucket === undefined) continue
          for (let bIdx = 0; bIdx < bucket.length; bIdx++) {
            const j = bucket[bIdx] ?? -1
            if (j <= i) continue
            let dx = (this.x[j] ?? 0) - (this.x[i] ?? 0)
            let dy = (this.y[j] ?? 0) - (this.y[i] ?? 0)
            let dist = Math.sqrt(dx * dx + dy * dy)
            const minDist = ri + (this.radius[j] ?? 8) + minGap
            if (dist < minDist) {
              if (dist < 0.001) {
                const a = (hashId(`${i}:${j}`) % 360) * (Math.PI / 180)
                dx = Math.cos(a)
                dy = Math.sin(a)
                dist = 1
              }
              const overlap = (minDist - dist) * colStrength
              const ux = (dx / dist) * overlap
              const uy = (dy / dist) * overlap
              if ((this.pinned[i] ?? 0) === 0) {
                this.x[i] = (this.x[i] ?? 0) - ux * 0.5
                this.y[i] = (this.y[i] ?? 0) - uy * 0.5
              }
              if ((this.pinned[j] ?? 0) === 0) {
                this.x[j] = (this.x[j] ?? 0) + ux * 0.5
                this.y[j] = (this.y[j] ?? 0) + uy * 0.5
              }
            }
          }
        }
      }
    }

    const damping = 0.76
    const maxSpeed = 48
    let maxStep = 0

    for (let i = 0; i < n; i++) {
      if ((this.pinned[i] ?? 0) !== 0) {
        this.vx[i] = 0
        this.vy[i] = 0
        continue
      }
      const invM = 1 / Math.max(0.5, this.mass[i] ?? 1)
      let nvx = ((this.vx[i] ?? 0) + (this.fx[i] ?? 0) * invM * alpha) * damping
      let nvy = ((this.vy[i] ?? 0) + (this.fy[i] ?? 0) * invM * alpha) * damping
      const spd = Math.sqrt(nvx * nvx + nvy * nvy)
      if (spd > maxSpeed) {
        const s = maxSpeed / spd
        nvx *= s
        nvy *= s
      }
      this.vx[i] = nvx
      this.vy[i] = nvy
      this.x[i] = (this.x[i] ?? 0) + nvx
      this.y[i] = (this.y[i] ?? 0) + nvy
      if (spd > maxStep) maxStep = spd
    }

    if (this.draggingIndex < 0) {
      const decay = n > 2000 ? 0.945 : 0.968
      this.alpha *= decay
      if (this.alpha < 0.005 || (this.alpha < 0.04 && maxStep < 0.06)) {
        this.alpha = 0
        this.sleeping = true
        return false
      }
    }
    return true
  }

  /**
   * Compute the axis-aligned bounding box enclosing all simulated nodes.
   * @returns world bounds or null when empty.
   */
  getBounds(): { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null {
    if (this.n === 0) return null
    let minX = (this.x[0] ?? 0) - (this.radius[0] ?? 8)
    let maxX = (this.x[0] ?? 0) + (this.radius[0] ?? 8)
    let minY = (this.y[0] ?? 0) - (this.radius[0] ?? 8)
    let maxY = (this.y[0] ?? 0) + (this.radius[0] ?? 8)
    for (let i = 1; i < this.n; i++) {
      const rx = this.radius[i] ?? 8
      const nx = this.x[i] ?? 0
      const ny = this.y[i] ?? 0
      if (nx - rx < minX) minX = nx - rx
      if (nx + rx > maxX) maxX = nx + rx
      if (ny - rx < minY) minY = ny - rx
      if (ny + rx > maxY) maxY = ny + rx
    }
    return { minX, minY, maxX, maxY }
  }
}
