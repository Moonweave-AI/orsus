/**
 * Neo4j-style Force-Directed Organization & Agents Graph (`OrgForceGraph`).
 * Displays EVERY entity in the Space without omission, distinguished by node color & ring style:
 *   - Space Root (`#4f46e5` Indigo)
 *   - Teams (`#0284c7` Sky Blue)
 *   - Filled Roles (`#0d9488` Teal)
 *   - Vacant Roles (`#f59e0b` Amber + dashed ring)
 *   - Assigned Agents (`#7c3aed` Violet)
 *   - Unassigned / Standalone Agents (`#d946ef` Fuchsia + dashed ring)
 *   - Assigned Members (`#10b981` Emerald)
 *   - Unassigned Members (`#64748b` Slate + dashed ring)
 * Clicking any node triggers in-place side-sheet callbacks on `#/org` with zero route navigation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconRefresh } from '../../ds/index.ts'
import { loc, useFormat, useLang } from '../../i18n/index.ts'
import type { OrgData } from './model.ts'
import css from './orgForceGraph.module.css'

export type OrgGraphFilter = 'all' | 'team' | 'role' | 'agent' | 'member'

type OrgNodeKind =
  | 'space'
  | 'team'
  | 'role-filled'
  | 'role-vacant'
  | 'agent-assigned'
  | 'agent-unassigned'
  | 'member-assigned'
  | 'member-unassigned'

type OrgRelKind = 'HAS_TEAM' | 'SUB_TEAM' | 'HAS_ROLE' | 'HOLDS_ROLE' | 'UNASSIGNED_AGENT' | 'UNASSIGNED_MEMBER'

interface GNode {
  id: string
  entityId: string
  kind: OrgNodeKind
  label: string
  sub?: string | undefined
  meta?: string | undefined
  dashed?: boolean | undefined
  color: string
  r: number
  x: number
  y: number
  vx: number
  vy: number
  pinned?: boolean | undefined
}

interface GEdge {
  id: string
  source: string
  target: string
  rel: OrgRelKind
  dashed?: boolean | undefined
}

const NODE_COLORS: Record<OrgNodeKind, string> = {
  space: '#4f46e5',
  team: '#0284c7',
  'role-filled': '#0d9488',
  'role-vacant': '#f59e0b',
  'agent-assigned': '#7c3aed',
  'agent-unassigned': '#d946ef',
  'member-assigned': '#10b981',
  'member-unassigned': '#64748b',
}

const KIND_LABELS: Record<OrgNodeKind, { zh: string; en: string }> = {
  space: { zh: '空间根节点', en: 'Space' },
  team: { zh: '团队', en: 'Team' },
  'role-filled': { zh: '已分配岗位', en: 'Filled role' },
  'role-vacant': { zh: '空缺岗位', en: 'Vacant role' },
  'agent-assigned': { zh: '在岗智能体', en: 'Assigned agent' },
  'agent-unassigned': { zh: '独立智能体（未绑岗）', en: 'Standalone agent' },
  'member-assigned': { zh: '在岗成员', en: 'Assigned member' },
  'member-unassigned': { zh: '独立成员（未绑岗）', en: 'Unassigned member' },
}

const REL_LABELS: Record<OrgRelKind, { zh: string; en: string }> = {
  HAS_TEAM: { zh: '下辖团队', en: 'HAS_TEAM' },
  SUB_TEAM: { zh: '子团队', en: 'SUB_TEAM' },
  HAS_ROLE: { zh: '设岗', en: 'HAS_ROLE' },
  HOLDS_ROLE: { zh: '担任', en: 'HOLDS_ROLE' },
  UNASSIGNED_AGENT: { zh: '独立智能体', en: 'STANDALONE' },
  UNASSIGNED_MEMBER: { zh: '未绑岗成员', en: 'UNASSIGNED' },
}

const clampZ = (z: number): number => Math.min(2.2, Math.max(0.32, z))

function matchesFilter(kind: OrgNodeKind, filter: OrgGraphFilter): boolean {
  if (filter === 'all' || kind === 'space') return true
  if (filter === 'team') return kind === 'team'
  if (filter === 'role') return kind === 'role-filled' || kind === 'role-vacant'
  if (filter === 'agent') return kind === 'agent-assigned' || kind === 'agent-unassigned'
  return kind === 'member-assigned' || kind === 'member-unassigned'
}

export function OrgForceGraph({
  data,
  spaceName,
  filter,
  search,
  onSelectTeam,
  onSelectRole,
  onSelectAgent,
  onSelectMember,
}: {
  data: OrgData
  spaceName: string
  filter: OrgGraphFilter
  search: string
  onSelectTeam: (id: string) => void
  onSelectRole: (id: string) => void
  onSelectAgent: (id: string) => void
  onSelectMember: (id: string) => void
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()

  const vpRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 960, h: 600 })
  const [view, setView] = useState({ tx: 480, ty: 300, z: 0.72 })
  const [showLabels, setShowLabels] = useState(true)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [, setTick] = useState(0)

  const nodesRef = useRef<GNode[]>([])
  const edgesRef = useRef<GEdge[]>([])
  const energyRef = useRef(1)
  const draggingRef = useRef<{ id: string; sx: number; sy: number; moved: boolean } | null>(null)
  const panningRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null)
  const latestRef = useRef({ data, f })
  latestRef.current = { data, f }

  const graphSig = useMemo(() => {
    const cs = data.circles.map((c) => `${c.id}:${loc(c.name, lang)}:${c.parentId ?? ''}`).join('|')
    const rs = data.roleViews.map((rv) => `${rv.role.id}:${loc(rv.role.name, lang)}:${rv.holders.map((h) => `${h.kind}:${h.id}`).join(',')}`).join('|')
    const ag = data.residents.filter((r) => r.state !== 'archived').map((r) => `${r.id}:${loc(r.name, lang)}:${r.model}`).join('|')
    const mb = data.members.map((m) => `${m.id}:${loc(m.name, lang)}`).join('|')
    return `${spaceName}__${cs}__${rs}__${ag}__${mb}`
  }, [data, spaceName, lang])

  useEffect(() => {
    const { data: curData, f: curFmt } = latestRef.current
    const prev = new Map(nodesRef.current.map((n) => [n.id, n]))
    const nodes: GNode[] = []
    const edges: GEdge[] = []
    const seen = new Set<string>()
    const addNode = (n: Omit<GNode, 'vx' | 'vy'>): void => {
      if (seen.has(n.id)) return
      seen.add(n.id)
      const old = prev.get(n.id)
      nodes.push({
        ...n,
        x: old ? old.x : n.x,
        y: old ? old.y : n.y,
        vx: 0,
        vy: 0,
        ...(old?.pinned ? { pinned: true } : {}),
      })
    }

    const rootId = 'space:root'
    addNode({
      id: rootId,
      entityId: 'root',
      kind: 'space',
      label: spaceName || 'Space',
      sub: zh ? `${curData.circles.length} 个团队 · ${curData.roleViews.length} 个岗位` : `${curData.circles.length} teams · ${curData.roleViews.length} roles`,
      color: NODE_COLORS.space,
      r: 28,
      x: 0,
      y: 0,
      pinned: true,
    })

    // Teams (Circles)
    const liveIds = new Set(curData.circles.map((c) => c.id))
    curData.circles.forEach((c, idx) => {
      const angle = (idx / Math.max(1, curData.circles.length)) * Math.PI * 2 - Math.PI / 2
      const radius = c.parentId ? 275 : 185
      const nid = `team:${c.id}`
      addNode({
        id: nid,
        entityId: c.id,
        kind: 'team',
        label: loc(c.name, lang),
        sub: loc(c.purpose, lang) || undefined,
        color: NODE_COLORS.team,
        r: c.parentId ? 20 : 23,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      })
      if (c.parentId && liveIds.has(c.parentId)) {
        edges.push({ id: `e:${c.parentId}->${c.id}`, source: `team:${c.parentId}`, target: nid, rel: 'SUB_TEAM' })
      } else {
        edges.push({ id: `e:root->${c.id}`, source: rootId, target: nid, rel: 'HAS_TEAM' })
      }
    })

    // Roles (both filled AND vacant)
    const assignedAgents = new Set<string>()
    const assignedMembers = new Set<string>()

    curData.roleViews.forEach((rv, idx) => {
      if (!rv.circle || rv.circle.archivedAt) return
      const angle = (idx / Math.max(1, curData.roleViews.length)) * Math.PI * 2
      const kind: OrgNodeKind = rv.vacant ? 'role-vacant' : 'role-filled'
      const rid = `role:${rv.role.id}`
      addNode({
        id: rid,
        entityId: rv.role.id,
        kind,
        label: loc(rv.role.name, lang),
        sub: rv.vacant ? (zh ? '空缺待分配' : 'Vacant') : rv.holders.map((h) => loc(h.name, lang)).join(', '),
        meta: curData.circleName(rv.role.circleId),
        dashed: rv.vacant,
        color: NODE_COLORS[kind],
        r: 17,
        x: Math.cos(angle) * 315,
        y: Math.sin(angle) * 315,
      })
      edges.push({ id: `e:team:${rv.role.circleId}->${rid}`, source: `team:${rv.role.circleId}`, target: rid, rel: 'HAS_ROLE', dashed: rv.vacant })

      for (const h of rv.holders) {
        if (h.kind === 'agent') assignedAgents.add(h.id)
        else assignedMembers.add(h.id)
      }
    })

    // Agents (both assigned AND standalone/unassigned!)
    const activeResidents = curData.residents.filter((r) => r.state !== 'archived')
    activeResidents.forEach((r, idx) => {
      const isAssigned = assignedAgents.has(r.id)
      const kind: OrgNodeKind = isAssigned ? 'agent-assigned' : 'agent-unassigned'
      const aid = `agent:${r.id}`
      const angle = (idx / Math.max(1, activeResidents.length)) * Math.PI * 2 + 0.35
      addNode({
        id: aid,
        entityId: r.id,
        kind,
        label: loc(r.name, lang),
        sub: r.model,
        meta: `${curFmt.money(Math.round(r.stats.cost))} · ${isAssigned ? (zh ? '已绑岗位' : 'Assigned') : (zh ? '独立未绑岗' : 'Standalone')}`,
        dashed: !isAssigned,
        color: NODE_COLORS[kind],
        r: 18,
        x: Math.cos(angle) * (isAssigned ? 415 : 225),
        y: Math.sin(angle) * (isAssigned ? 415 : 225),
      })
      if (!isAssigned) {
        edges.push({ id: `e:root->${aid}`, source: rootId, target: aid, rel: 'UNASSIGNED_AGENT', dashed: true })
      }
    })

    // Members (both assigned AND unassigned!)
    curData.members.forEach((m, idx) => {
      const isAssigned = assignedMembers.has(m.id)
      const kind: OrgNodeKind = isAssigned ? 'member-assigned' : 'member-unassigned'
      const mid = `member:${m.id}`
      const angle = (idx / Math.max(1, curData.members.length)) * Math.PI * 2 + 0.9
      addNode({
        id: mid,
        entityId: m.id,
        kind,
        label: loc(m.name, lang),
        sub: loc(m.title, lang) || m.email,
        meta: isAssigned ? (zh ? '已分配岗位' : 'Assigned') : (zh ? '未分配岗位' : 'Unassigned'),
        dashed: !isAssigned,
        color: NODE_COLORS[kind],
        r: 17,
        x: Math.cos(angle) * (isAssigned ? 415 : 240),
        y: Math.sin(angle) * (isAssigned ? 415 : 240),
      })
      if (!isAssigned) {
        edges.push({ id: `e:root->${mid}`, source: rootId, target: mid, rel: 'UNASSIGNED_MEMBER', dashed: true })
      }
    })

    // Role -> Holder edges
    for (const rv of curData.roleViews) {
      if (!rv.circle || rv.circle.archivedAt) continue
      const rid = `role:${rv.role.id}`
      for (const h of rv.holders) {
        const targetId = h.kind === 'agent' ? `agent:${h.id}` : `member:${h.id}`
        if (seen.has(targetId)) {
          edges.push({ id: `e:${rid}->${targetId}`, source: rid, target: targetId, rel: 'HOLDS_ROLE' })
        }
      }
    }

    nodesRef.current = nodes
    edgesRef.current = edges
    energyRef.current = 1
    setTick((v) => v + 1)
  }, [graphSig, spaceName, lang, zh])

  // ResizeObserver
  useEffect(() => {
    const el = vpRef.current
    if (!el) return
    const measure = (): void => {
      const w = el.clientWidth || 960
      const h = el.clientHeight || 600
      setSize({ w, h })
      setView((v) => (v.tx === 480 && v.ty === 300 ? { ...v, tx: w / 2, ty: h / 2 } : v))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])

  // Force simulation loop
  useEffect(() => {
    let raf = 0
    const step = (): void => {
      if (energyRef.current > 0.004 || draggingRef.current) {
        const ns = nodesRef.current
        const es = edgesRef.current
        const byId = new Map(ns.map((n) => [n.id, n]))

        for (let i = 0; i < ns.length; i++) {
          const a = ns[i]!
          for (let j = i + 1; j < ns.length; j++) {
            const b = ns[j]!
            let dx = b.x - a.x
            let dy = b.y - a.y
            let d2 = dx * dx + dy * dy
            if (d2 < 1) { dx = (Math.random() - 0.5) * 2; dy = (Math.random() - 0.5) * 2; d2 = 4 }
            const d = Math.sqrt(d2)
            const rep = 12500 / d2
            let fx = (dx / d) * rep
            let fy = (dy / d) * rep
            const minDist = a.r + b.r + 42
            if (d < minDist) {
              const push = (minDist - d) * 0.16
              fx += (dx / d) * push
              fy += (dy / d) * push
            }
            if (!a.pinned) { a.vx -= fx; a.vy -= fy }
            if (!b.pinned) { b.vx += fx; b.vy += fy }
          }
        }

        for (const e of es) {
          const s = byId.get(e.source)
          const tg = byId.get(e.target)
          if (!s || !tg) continue
          const dx = tg.x - s.x
          const dy = tg.y - s.y
          const d = Math.sqrt(dx * dx + dy * dy) || 1
          const ideal =
            e.rel === 'HAS_TEAM' ? 185
            : e.rel === 'SUB_TEAM' ? 140
            : e.rel === 'HAS_ROLE' ? 128
            : e.rel === 'HOLDS_ROLE' ? 110
            : 215
          const k = 0.044 * (d - ideal)
          const fx = (dx / d) * k
          const fy = (dy / d) * k
          if (!s.pinned) { s.vx += fx; s.vy += fy }
          if (!tg.pinned) { tg.vx -= fx; tg.vy -= fy }
        }

        for (const n of ns) {
          if (n.pinned) { n.vx = 0; n.vy = 0; continue }
          n.vx -= n.x * 0.0022
          n.vy -= n.y * 0.0022
          n.vx *= 0.8
          n.vy *= 0.8
          n.x += Math.max(-18, Math.min(18, n.vx))
          n.y += Math.max(-18, Math.min(18, n.vy))
        }

        if (!draggingRef.current) energyRef.current *= 0.965
        setTick((v) => (v + 1) % 1_000_000)
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(raf) }
  }, [])

  const q = search.trim().toLowerCase()
  const visibleNodes = nodesRef.current.filter((n) => {
    if (!matchesFilter(n.kind, filter)) return false
    if (!q || n.kind === 'space') return true
    return `${n.label} ${n.sub ?? ''} ${n.meta ?? ''}`.toLowerCase().includes(q)
  })
  const visibleSet = new Set(visibleNodes.map((n) => n.id))
  const visibleEdges = edgesRef.current.filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target))
  const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]))

  const activeId = hoverId ?? selectedId
  const neighborIds = useMemo(() => {
    if (!activeId) return null
    const set = new Set<string>([activeId])
    for (const e of visibleEdges) {
      if (e.source === activeId) set.add(e.target)
      if (e.target === activeId) set.add(e.source)
    }
    return set
  }, [activeId, visibleEdges])

  const fitView = useCallback(() => {
    if (visibleNodes.length === 0) return
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const n of visibleNodes) {
      minX = Math.min(minX, n.x - n.r - 48)
      maxX = Math.max(maxX, n.x + n.r + 48)
      minY = Math.min(minY, n.y - n.r - 48)
      maxY = Math.max(maxY, n.y + n.r + 48)
    }
    const bw = Math.max(240, maxX - minX)
    const bh = Math.max(200, maxY - minY)
    const z = clampZ(Math.min((size.w - 48) / bw, (size.h - 48) / bh, 1.15))
    const cx0 = (minX + maxX) / 2
    const cy0 = (minY + maxY) / 2
    setView({ z, tx: size.w / 2 - cx0 * z, ty: size.h / 2 - cy0 * z })
  }, [visibleNodes, size])

  const reheat = (): void => {
    for (const n of nodesRef.current) {
      if (n.kind !== 'space') n.pinned = false
    }
    energyRef.current = 1
  }

  useEffect(() => {
    const el = vpRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const factor = Math.exp(-e.deltaY * 0.0015)
      setView((v) => {
        const nz = clampZ(v.z * factor)
        const k = nz / v.z
        return { z: nz, tx: mx - (mx - v.tx) * k, ty: my - (my - v.ty) * k }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener('wheel', onWheel) }
  }, [])

  const openNodeSheet = (n: GNode): void => {
    if (n.kind === 'team') onSelectTeam(n.entityId)
    else if (n.kind === 'role-filled' || n.kind === 'role-vacant') onSelectRole(n.entityId)
    else if (n.kind === 'agent-assigned' || n.kind === 'agent-unassigned') onSelectAgent(n.entityId)
    else if (n.kind === 'member-assigned' || n.kind === 'member-unassigned') onSelectMember(n.entityId)
  }

  const countsByKind = useMemo(() => {
    const m: Record<OrgNodeKind, number> = {
      space: 0,
      team: 0,
      'role-filled': 0,
      'role-vacant': 0,
      'agent-assigned': 0,
      'agent-unassigned': 0,
      'member-assigned': 0,
      'member-unassigned': 0,
    }
    for (const n of nodesRef.current) m[n.kind]++
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphSig, nodesRef.current.length])

  return (
    <div className={css.wrap}>
      <div className={css.toolbar}>
        <div className={css.legend}>
          {([
            'team',
            'role-filled',
            'role-vacant',
            'agent-assigned',
            'agent-unassigned',
            'member-assigned',
            'member-unassigned',
          ] as const).map((k) => (
            <span
              key={k}
              className={css.pill}
              style={{ cursor: 'default' }}
            >
              <i
                className={css.dot}
                style={{
                  background: NODE_COLORS[k],
                  ...(k.includes('vacant') || k.includes('unassigned') ? { boxShadow: '0 0 0 1.5px #fff inset' } : {}),
                }}
              />
              <span>{KIND_LABELS[k][lang]}</span>
              <b style={{ fontSize: 11, opacity: 0.78 }}>{countsByKind[k]}</b>
            </span>
          ))}
        </div>

        <div className={css.controls}>
          <Button size="sm" variant="ghost" onClick={() => { setShowLabels((v) => !v) }}>
            {showLabels ? (zh ? '隐藏标签' : 'Hide labels') : (zh ? '显示标签' : 'Show labels')}
          </Button>
          <Button size="sm" variant="ghost" icon={<IconRefresh size={13} />} onClick={reheat}>
            {zh ? '重排力场' : 'Re-layout'}
          </Button>
          <Button size="sm" variant="ghost" onClick={fitView}>
            {zh ? '适应画布' : 'Fit'}
          </Button>
        </div>
      </div>

      <div className={css.stageRow}>
        <div
          ref={vpRef}
          className={css.viewport}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('[data-gnode]')) return
            panningRef.current = { sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            const drag = draggingRef.current
            if (drag) {
              if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) {
                drag.moved = true
                e.currentTarget.setPointerCapture(e.pointerId)
              }
              if (drag.moved) {
                const rect = e.currentTarget.getBoundingClientRect()
                const wx = (e.clientX - rect.left - view.tx) / view.z
                const wy = (e.clientY - rect.top - view.ty) / view.z
                const node = nodesRef.current.find((x) => x.id === drag.id)
                if (node) {
                  node.x = wx
                  node.y = wy
                  node.pinned = true
                  energyRef.current = Math.max(energyRef.current, 0.32)
                }
              }
              return
            }
            const pan = panningRef.current
            if (pan) {
              setView((v) => ({ ...v, tx: pan.tx + (e.clientX - pan.sx), ty: pan.ty + (e.clientY - pan.sy) }))
            }
          }}
          onPointerUp={() => {
            const drag = draggingRef.current
            if (drag && !drag.moved) {
              const clickedNode = nodesRef.current.find((x) => x.id === drag.id)
              if (clickedNode) {
                setSelectedId(clickedNode.id)
                if (clickedNode.kind !== 'space') openNodeSheet(clickedNode)
              }
            }
            draggingRef.current = null
            panningRef.current = null
          }}
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest('[data-gnode]')) setSelectedId(null)
          }}
        >
          <svg className={css.svg} width={size.w} height={size.h} role="img" aria-label={zh ? 'Neo4j 组织与智能体力导向图' : 'Neo4j Force-Directed Organization Graph'}>
            <defs>
              <marker id="org-fg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="currentColor" opacity="0.65" />
              </marker>
            </defs>
            <g transform={`translate(${view.tx},${view.ty}) scale(${view.z})`}>
              {visibleEdges.map((e) => {
                const s = nodeMap.get(e.source)
                const tg = nodeMap.get(e.target)
                if (!s || !tg) return null
                const dx = tg.x - s.x
                const dy = tg.y - s.y
                const dist = Math.hypot(dx, dy) || 1
                const x1 = s.x + (dx / dist) * (s.r + 2)
                const y1 = s.y + (dy / dist) * (s.r + 2)
                const x2 = tg.x - (dx / dist) * (tg.r + 7)
                const y2 = tg.y - (dy / dist) * (tg.r + 7)
                const active = activeId != null && (e.source === activeId || e.target === activeId)
                const dimmed = neighborIds != null && !active
                return (
                  <g key={e.id} className={css.edgeGroup} data-active={active || undefined} data-dim={dimmed || undefined}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      className={css.edgeLine}
                      strokeDasharray={e.dashed ? '5 4' : undefined}
                      markerEnd="url(#org-fg-arrow)"
                    />
                    {(active || view.z >= 1.1) && showLabels && (
                      <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} className={css.edgeLabel}>
                        {REL_LABELS[e.rel][lang]}
                      </text>
                    )}
                  </g>
                )
              })}

              {visibleNodes.map((n) => {
                const dimmed = neighborIds != null && !neighborIds.has(n.id)
                const isSel = selectedId === n.id
                return (
                  <g
                    key={n.id}
                    data-gnode={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    className={css.nodeGroup}
                    data-dim={dimmed || undefined}
                    data-selected={isSel || undefined}
                    onPointerEnter={() => { setHoverId(n.id) }}
                    onPointerLeave={() => { setHoverId((h) => (h === n.id ? null : h)) }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      draggingRef.current = { id: n.id, sx: e.clientX, sy: e.clientY, moved: false }
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                    }}
                  >
                    {isSel && <circle r={n.r + 6} fill="none" stroke={n.color} strokeWidth={2} strokeDasharray="3 3" opacity={0.9} />}
                    <circle
                      r={n.r}
                      fill={n.dashed ? 'color-mix(in srgb, ' + n.color + ' 26%, #18181b)' : n.color}
                      stroke={n.dashed ? n.color : '#fff'}
                      strokeWidth={n.dashed ? 2.2 : 1.8}
                      strokeDasharray={n.dashed ? '4 3' : undefined}
                      className={css.nodeCircle}
                    />
                    <text y={4} textAnchor="middle" className={css.nodeGlyph}>
                      {n.label.slice(0, 2).toUpperCase()}
                    </text>
                    {showLabels && (
                      <text y={n.r + 14} textAnchor="middle" className={css.nodeLabel}>
                        {n.label.length > 16 ? n.label.slice(0, 15) + '…' : n.label}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          </svg>

          <div className={css.hint}>
            {zh
              ? '拖拽节点可固定位置 · 滚轮缩放画布 · 点击任意团队 / 岗位（含空缺） / 智能体（含未分配） / 成员直接在右侧抽屉管理'
              : 'Drag nodes to pin · Scroll to zoom · Click any team, role (incl. vacant), agent (incl. standalone), or member to manage in drawer'}
          </div>
        </div>
      </div>
    </div>
  )
}
