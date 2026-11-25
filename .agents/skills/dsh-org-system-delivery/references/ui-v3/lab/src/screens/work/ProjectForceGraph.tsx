/**
 * Neo4j-style interactive Force-Directed Project Relationship Graph (C2 Graph tab).
 * Connects Project ↔ Milestones ↔ Tasks ↔ Agents & People ↔ Linked Sessions with live spring-charge physics,
 * free node dragging, 1-hop hover neighborhood illumination, entity filtering, and side node inspection.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconClose, IconRefresh, StatusChip } from '../../ds/index.ts'
import { loc, useFormat, useLang } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { useStore, type Project, type Task } from '../../store/index.ts'
import { effStatus, isOpen, usePersonOptions } from './model.ts'
import css from './projectForceGraph.module.css'

type NodeKind = 'project' | 'milestone' | 'task' | 'agent' | 'person' | 'session'
type RelKind = 'HAS_MILESTONE' | 'IN_MILESTONE' | 'CONTAINS_TASK' | 'ASSIGNED_TO' | 'OWNS' | 'EXECUTED_IN'

interface GraphNode {
  id: string
  kind: NodeKind
  label: string
  sub?: string
  meta?: string
  status?: string
  href?: string
  color: string
  r: number
  x: number
  y: number
  vx: number
  vy: number
  pinned?: boolean
}

interface GraphEdge {
  id: string
  source: string
  target: string
  rel: RelKind
}

const KIND_COLOR: Record<NodeKind, string> = {
  project: '#4f46e5',
  milestone: '#d97706',
  task: '#0284c7',
  agent: '#7c3aed',
  person: '#0d9488',
  session: '#e11d48',
}

const KIND_LABEL: Record<NodeKind, { zh: string; en: string }> = {
  project: { zh: '项目', en: 'Project' },
  milestone: { zh: '里程碑', en: 'Milestone' },
  task: { zh: '任务', en: 'Task' },
  agent: { zh: '智能体', en: 'Agent' },
  person: { zh: '成员', en: 'Person' },
  session: { zh: '会话', en: 'Session' },
}

const REL_LABEL: Record<RelKind, { zh: string; en: string }> = {
  HAS_MILESTONE: { zh: '包含里程碑', en: 'HAS_MILESTONE' },
  IN_MILESTONE: { zh: '归属阶段', en: 'IN_MILESTONE' },
  CONTAINS_TASK: { zh: '包含任务', en: 'CONTAINS_TASK' },
  ASSIGNED_TO: { zh: '负责', en: 'ASSIGNED_TO' },
  OWNS: { zh: '项目负责', en: 'OWNS' },
  EXECUTED_IN: { zh: '执行会话', en: 'EXECUTED_IN' },
}

const clampZ = (z: number): number => Math.min(2.2, Math.max(0.32, z))

export function ProjectForceGraph({ project, tasks }: { project: Project; tasks: Task[] }) {
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const options = usePersonOptions()
  const sessions = useStore((s) => s.c.sessions)

  const vpRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 920, h: 560 })
  const [view, setView] = useState({ tx: 460, ty: 280, z: 0.92 })
  const [expanded, setExpanded] = useState(false)
  const [showLabels, setShowLabels] = useState(true)
  const [hiddenKinds, setHiddenKinds] = useState<Set<NodeKind>>(new Set())
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const nodesRef = useRef<GraphNode[]>([])
  const edgesRef = useRef<GraphEdge[]>([])
  const energyRef = useRef(1)
  const draggingRef = useRef<{ id: string; moved: boolean } | null>(null)
  const panningRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null)
  const latestRef = useRef({ project, tasks, options, sessions, f })
  latestRef.current = { project, tasks, options, sessions, f }

  const taskSig = tasks.map((x) => `${x.id}:${x.status}:${x.assigneeId ?? ''}`).join('|')
  const msSig = project.milestones.map((m) => `${m.id}:${m.done ? 1 : 0}`).join('|')

  useEffect(() => {
    const { project: proj, tasks: tks, options: opts, sessions: sess, f: fmt } = latestRef.current
    const prev = new Map(nodesRef.current.map((n) => [n.id, n]))
    const nodes: GraphNode[] = []
    const edges: GraphEdge[] = []
    const seen = new Set<string>()
    const addNode = (n: Omit<GraphNode, 'vx' | 'vy'>): void => {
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

    const pId = `proj:${proj.id}`
    addNode({
      id: pId,
      kind: 'project',
      label: loc(proj.name, lang),
      sub: proj.key,
      meta: loc(proj.goal, lang),
      color: KIND_COLOR.project,
      r: 30,
      x: 0,
      y: 0,
    })

    // Milestones ring
    const sortedMs = [...proj.milestones].sort((a, b) => a.due.localeCompare(b.due))
    sortedMs.forEach((m, i) => {
      const a = (i / Math.max(1, sortedMs.length)) * Math.PI * 2 - Math.PI / 2
      const mid = `ms:${m.id}`
      addNode({
        id: mid,
        kind: 'milestone',
        label: loc(m.title, lang),
        sub: fmt.date(m.due, 'monthDay'),
        status: m.done ? (zh ? '已完成' : 'Done') : (zh ? '进行中' : 'Active'),
        color: m.done ? '#10b981' : KIND_COLOR.milestone,
        r: 22,
        x: Math.cos(a) * 165,
        y: Math.sin(a) * 145,
      })
      edges.push({ id: `e:${pId}->${mid}`, source: pId, target: mid, rel: 'HAS_MILESTONE' })
    })

    // Tasks
    const shownTasks = (expanded ? tks : tks.filter(isOpen)).slice(0, expanded ? 36 : 14)
    shownTasks.forEach((tk, i) => {
      const tid = `task:${tk.id}`
      const st = effStatus(tk)
      const msMatch = sortedMs.find((m, idx) => tk.due && tk.due <= m.due && (idx === 0 || tk.due > (sortedMs[idx - 1]?.due ?? '')))
      const parentId = msMatch ? `ms:${msMatch.id}` : pId
      const parentNode = nodes.find((n) => n.id === parentId)
      const angle = ((i * 2.39996) % (Math.PI * 2))
      const tColor = st === 'done' ? '#10b981' : st === 'review' ? '#8b5cf6' : st === 'doing' ? '#0284c7' : '#64748b'
      addNode({
        id: tid,
        kind: 'task',
        label: loc(tk.title, lang),
        sub: tk.key,
        meta: loc(tk.description, lang),
        status: st,
        href: `${ROUTES.work}/task/${tk.id}`,
        color: tColor,
        r: 18,
        x: (parentNode?.x ?? 0) + Math.cos(angle) * 125,
        y: (parentNode?.y ?? 0) + Math.sin(angle) * 115,
      })
      edges.push({
        id: `e:${parentId}->${tid}`,
        source: parentId,
        target: tid,
        rel: msMatch ? 'IN_MILESTONE' : 'CONTAINS_TASK',
      })

      if (tk.assigneeId) {
        const who = opts.find((o) => o.id === tk.assigneeId)
        if (who) {
          const wid = `who:${who.id}`
          addNode({
            id: wid,
            kind: who.kind === 'agent' ? 'agent' : 'person',
            label: who.name,
            sub: who.role || (who.kind === 'agent' ? (zh ? '智能体' : 'Agent') : (zh ? '成员' : 'Member')),
            href: who.kind === 'agent' ? `/resident/${who.id}` : `/members/person/${who.id}`,
            color: who.kind === 'agent' ? KIND_COLOR.agent : KIND_COLOR.person,
            r: 20,
            x: (parentNode?.x ?? 0) + Math.cos(angle + 0.5) * 235,
            y: (parentNode?.y ?? 0) + Math.sin(angle + 0.5) * 215,
          })
          edges.push({ id: `e:${wid}->${tid}`, source: wid, target: tid, rel: 'ASSIGNED_TO' })
        }
      }

      if (tk.run) {
        const linkedSess = sess.find((s) => !s.deletedAt && loc(s.title, lang).includes(tk.key)) ?? sess[0]
        if (linkedSess) {
          const sid = `sess:${linkedSess.id}`
          addNode({
            id: sid,
            kind: 'session',
            label: loc(linkedSess.title, lang),
            sub: linkedSess.model,
            href: ROUTES.session(linkedSess.id),
            color: KIND_COLOR.session,
            r: 16,
            x: (parentNode?.x ?? 0) + Math.cos(angle - 0.6) * 240,
            y: (parentNode?.y ?? 0) + Math.sin(angle - 0.6) * 220,
          })
          edges.push({ id: `e:${tid}->${sid}`, source: tid, target: sid, rel: 'EXECUTED_IN' })
        }
      }
    })

    // Project owner
    const owner = opts.find((o) => o.id === proj.ownerId)
    if (owner) {
      const oid = `who:${owner.id}`
      addNode({
        id: oid,
        kind: owner.kind === 'agent' ? 'agent' : 'person',
        label: owner.name,
        sub: zh ? '项目负责人' : 'Project owner',
        href: owner.kind === 'agent' ? `/resident/${owner.id}` : `/members/person/${owner.id}`,
        color: owner.kind === 'agent' ? KIND_COLOR.agent : KIND_COLOR.person,
        r: 21,
        x: -170,
        y: -140,
      })
      edges.push({ id: `e:${oid}->${pId}`, source: oid, target: pId, rel: 'OWNS' })
    }

    nodesRef.current = nodes
    edgesRef.current = edges
    energyRef.current = 1
    setTick((x) => x + 1)
  }, [project.id, project.revision, msSig, taskSig, expanded, lang, zh])

  // Resize observer
  useEffect(() => {
    const el = vpRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect
      if (r && r.width > 100 && r.height > 100) setSize({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])

  // Fit viewport with generous top/bottom/side insets
  const fit = useCallback(() => {
    const nodes = nodesRef.current
    if (nodes.length === 0) return
    const padX = 88
    const padTop = 88
    const padBot = 82
    const minX = Math.min(...nodes.map((n) => n.x - n.r - 44))
    const maxX = Math.max(...nodes.map((n) => n.x + n.r + 44))
    const minY = Math.min(...nodes.map((n) => n.y - n.r - 28))
    const maxY = Math.max(...nodes.map((n) => n.y + n.r + 42))
    const bw = Math.max(240, maxX - minX)
    const bh = Math.max(240, maxY - minY)
    const usableW = Math.max(200, size.w - padX * 2)
    const usableH = Math.max(200, size.h - padTop - padBot)
    const z = clampZ(Math.min(1.05, usableW / bw, usableH / bh))
    const cx0 = (minX + maxX) / 2
    const cy0 = (minY + maxY) / 2
    setView({ z, tx: size.w / 2 - cx0 * z, ty: padTop + usableH / 2 - cy0 * z })
  }, [size.w, size.h])

  // Auto-fit once layout settles briefly
  useEffect(() => {
    const timer = setTimeout(fit, 380)
    return () => { clearTimeout(timer) }
  }, [fit, project.id, expanded])

  // Force simulation loop
  useEffect(() => {
    let raf = 0
    const step = (): void => {
      const nodes = nodesRef.current
      const edges = edgesRef.current
      if (nodes.length > 0 && (energyRef.current > 0.008 || draggingRef.current !== null)) {
        const byId = new Map(nodes.map((n) => [n.id, n]))
        const alpha = draggingRef.current ? Math.max(0.28, energyRef.current) : energyRef.current
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i]!
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j]!
            let dx = b.x - a.x
            let dy = b.y - a.y
            const d2 = dx * dx + dy * dy + 1
            const dist = Math.sqrt(d2)
            const minSep = (a.r + b.r) * 3.1
            const rep = (d2 < minSep * minSep ? 8400 : 3200) / d2
            dx /= dist; dy /= dist
            if (!a.pinned) { a.vx -= dx * rep * alpha; a.vy -= dy * rep * alpha }
            if (!b.pinned) { b.vx += dx * rep * alpha; b.vy += dy * rep * alpha }
          }
        }
        for (const e of edges) {
          const s = byId.get(e.source)
          const t = byId.get(e.target)
          if (!s || !t) continue
          const dx = t.x - s.x
          const dy = t.y - s.y
          const dist = Math.sqrt(dx * dx + dy * dy) || 1
          const targetLen = e.rel === 'HAS_MILESTONE' ? 165 : e.rel === 'ASSIGNED_TO' ? 115 : 132
          const force = (dist - targetLen) * 0.048 * alpha
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          if (!s.pinned) { s.vx += fx; s.vy += fy }
          if (!t.pinned) { t.vx -= fx; t.vy -= fy }
        }
        for (const n of nodes) {
          if (n.pinned) { n.vx = 0; n.vy = 0; continue }
          const grav = n.kind === 'project' ? 0.08 : 0.006
          n.vx = (n.vx - n.x * grav * alpha) * 0.82
          n.vy = (n.vy - n.y * grav * alpha) * 0.82
          n.x += n.vx
          n.y += n.vy
        }
        if (!draggingRef.current) energyRef.current *= 0.96
        setTick((x) => x + 1)
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(raf) }
  }, [])

  // Wheel zoom/pan
  useEffect(() => {
    const el = vpRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) {
        const cx0 = e.clientX - r.left
        const cy0 = e.clientY - r.top
        const factor = Math.exp(-e.deltaY * 0.008)
        setView((v) => {
          const z = clampZ(v.z * factor)
          const k = z / v.z
          return { z, tx: cx0 - (cx0 - v.tx) * k, ty: cy0 - (cy0 - v.ty) * k }
        })
      } else {
        setView((v) => ({ ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY }))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener('wheel', onWheel) }
  }, [])

  void tick
  const visibleNodes = nodesRef.current.filter((n) => !hiddenKinds.has(n.kind))
  const visibleIds = new Set(visibleNodes.map((n) => n.id))
  const visibleEdges = edgesRef.current.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target))
  const nodeById = new Map(visibleNodes.map((n) => [n.id, n]))

  const focusId = hoverId ?? selectedId
  const neighbors = useMemo(() => {
    if (!focusId) return null
    const set = new Set<string>([focusId])
    for (const e of visibleEdges) {
      if (e.source === focusId) set.add(e.target)
      if (e.target === focusId) set.add(e.source)
    }
    return set
  }, [focusId, visibleEdges])

  const selectedNode = selectedId ? nodeById.get(selectedId) : undefined
  const selectedEdges = selectedNode ? visibleEdges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id) : []

  const onNodePointerDown = (e: React.PointerEvent, id: string): void => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const n = nodesRef.current.find((x) => x.id === id)
    if (n) n.pinned = true
    draggingRef.current = { id, moved: false }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const vp = vpRef.current
    if (!vp) return
    if (draggingRef.current) {
      const r = vp.getBoundingClientRect()
      const wx = (e.clientX - r.left - view.tx) / view.z
      const wy = (e.clientY - r.top - view.ty) / view.z
      const n = nodesRef.current.find((x) => x.id === draggingRef.current?.id)
      if (n) {
        if (Math.hypot(n.x - wx, n.y - wy) > 3) draggingRef.current.moved = true
        n.x = wx; n.y = wy; n.vx = 0; n.vy = 0
        energyRef.current = 0.55
        setTick((x) => x + 1)
      }
      return
    }
    if (panningRef.current) {
      const p = panningRef.current
      setView((v) => ({ ...v, tx: p.tx + (e.clientX - p.sx), ty: p.ty + (e.clientY - p.sy) }))
    }
  }

  const onPointerUp = (): void => {
    if (draggingRef.current) {
      const { id, moved } = draggingRef.current
      draggingRef.current = null
      if (!moved) setSelectedId((cur) => (cur === id ? null : id))
    }
    panningRef.current = null
  }

  const toggleKind = (k: NodeKind): void => {
    setHiddenKinds((prev) => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }

  const relayout = (): void => {
    for (const n of nodesRef.current) {
      n.pinned = false
      if (n.kind !== 'project') {
        n.x += (Math.random() - 0.5) * 70
        n.y += (Math.random() - 0.5) * 70
      }
    }
    energyRef.current = 1
    setTimeout(fit, 420)
  }

  const kindsPresent = (['project', 'milestone', 'task', 'agent', 'person', 'session'] as NodeKind[]).filter((k) => nodesRef.current.some((n) => n.kind === k))

  return (
    <div className={css.shell}>
      <div
        ref={vpRef}
        className={css.viewport}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget || (e.target as Element).tagName === 'svg') {
            panningRef.current = { sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty }
          }
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        {/* Top floating Neo4j filter bar */}
        <div className={css.topBar}>
          <div className={css.chips}>
            {kindsPresent.map((k) => {
              const hidden = hiddenKinds.has(k)
              const count = nodesRef.current.filter((n) => n.kind === k).length
              return (
                <button key={k} type="button" className={css.chip} data-off={hidden || undefined} onClick={() => { toggleKind(k) }}>
                  <span className={css.dot} style={{ background: KIND_COLOR[k] }} />
                  <span>{zh ? KIND_LABEL[k].zh : KIND_LABEL[k].en}</span>
                  <span className={css.cnt}>{count}</span>
                </button>
              )
            })}
          </div>
          <div className={css.topActions}>
            <button type="button" className={css.toggleBtn} data-on={expanded || undefined} onClick={() => { setExpanded((x) => !x) }}>
              {expanded ? (zh ? '仅未完成任务' : 'Open tasks only') : (zh ? `展开全部 (${tasks.length})` : `Expand all (${tasks.length})`)}
            </button>
            <button type="button" className={css.toggleBtn} data-on={showLabels || undefined} onClick={() => { setShowLabels((x) => !x) }}>
              {zh ? '关系标签' : 'Edge labels'}
            </button>
          </div>
        </div>

        <svg className={css.svg} width={size.w} height={size.h} role="img" aria-label={zh ? '项目力导向关系图' : 'Project force-directed graph'}>
          <defs>
            <marker id="pfg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" />
            </marker>
          </defs>
          <g transform={`translate(${view.tx}, ${view.ty}) scale(${view.z})`}>
            {visibleEdges.map((e) => {
              const s = nodeById.get(e.source)
              const t = nodeById.get(e.target)
              if (!s || !t) return null
              const dx = t.x - s.x
              const dy = t.y - s.y
              const dist = Math.hypot(dx, dy) || 1
              const sx = s.x + (dx / dist) * (s.r + 3)
              const sy = s.y + (dy / dist) * (s.r + 3)
              const tx = t.x - (dx / dist) * (t.r + 8)
              const ty = t.y - (dy / dist) * (t.r + 8)
              const mx = (sx + tx) / 2
              const my = (sy + ty) / 2
              const active = !neighbors || (neighbors.has(e.source) && neighbors.has(e.target))
              return (
                <g key={e.id} className={css.edge} data-dim={!active || undefined}>
                  <line x1={sx} y1={sy} x2={tx} y2={ty} markerEnd="url(#pfg-arrow)" />
                  {showLabels && (
                    <g transform={`translate(${mx}, ${my})`}>
                      <rect x={-34} y={-8} width={68} height={16} rx={8} className={css.edgeBg} />
                      <text textAnchor="middle" dominantBaseline="central" className={css.edgeTxt}>
                        {zh ? REL_LABEL[e.rel].zh : REL_LABEL[e.rel].en}
                      </text>
                    </g>
                  )}
                </g>
              )
            })}

            {visibleNodes.map((n) => {
              const active = !neighbors || neighbors.has(n.id)
              const isSel = selectedId === n.id
              const short = n.label.length > 12 ? n.label.slice(0, 11) + '…' : n.label
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x}, ${n.y})`}
                  className={css.node}
                  data-dim={!active || undefined}
                  data-sel={isSel || undefined}
                  onPointerDown={(e) => { onNodePointerDown(e, n.id) }}
                  onMouseEnter={() => { setHoverId(n.id) }}
                  onMouseLeave={() => { setHoverId((cur) => (cur === n.id ? null : cur)) }}
                >
                  {isSel && <circle r={n.r + 6} fill="none" stroke={n.color} strokeWidth={2} strokeDasharray="4 3" />}
                  <circle r={n.r} fill={n.color} className={css.circle} />
                  <text textAnchor="middle" dominantBaseline="central" className={css.nodeIn}>
                    {n.kind === 'task' && n.sub ? n.sub : n.label.slice(0, 2)}
                  </text>
                  <text y={n.r + 14} textAnchor="middle" className={css.nodeLbl}>{short}</text>
                </g>
              )
            })}
          </g>
        </svg>

        {/* Bottom-left hint & Bottom-right zoom controls */}
        <div className={css.hint}>{zh ? '拖拽节点自由排布 · 点击节点查看详情与关联 · 滚轮平移 / ⌘+滚轮缩放' : 'Drag nodes freely · Click node to inspect · Scroll to pan / ⌘+scroll to zoom'}</div>
        <div className={css.controls}>
          <button type="button" onClick={relayout} title={zh ? '重新布局' : 'Re-layout'}><IconRefresh size={13} />{zh ? '重排' : 'Layout'}</button>
          <button type="button" onClick={fit}>{zh ? '适应' : 'Fit'}</button>
          <button type="button" onClick={() => { setView((v) => ({ ...v, z: clampZ(v.z * 0.85) })) }}>−</button>
          <span className={css.zoomPct}>{Math.round(view.z * 100)}%</span>
          <button type="button" onClick={() => { setView((v) => ({ ...v, z: clampZ(v.z * 1.18) })) }}>+</button>
        </div>
      </div>

      {/* Neo4j-style side inspector when a node is clicked */}
      {selectedNode && (
        <aside className={css.inspector} aria-label={zh ? '节点详情' : 'Node inspector'}>
          <div className={css.inspHead}>
            <span className={css.inspKind} style={{ background: selectedNode.color }}>
              {zh ? KIND_LABEL[selectedNode.kind].zh : KIND_LABEL[selectedNode.kind].en}
            </span>
            <button type="button" className={css.inspClose} aria-label={zh ? '关闭' : 'Close'} onClick={() => { setSelectedId(null) }}>
              <IconClose size={14} />
            </button>
          </div>
          <h4 className={css.inspTitle}>{selectedNode.label}</h4>
          {selectedNode.sub && <p className={css.inspSub}>{selectedNode.sub}</p>}
          {selectedNode.status && <div className={css.inspRow}><StatusChip status={selectedNode.status === 'done' ? 'done' : selectedNode.status === 'doing' ? 'running' : 'draft'} label={selectedNode.status} /></div>}
          {selectedNode.meta && <p className={css.inspMeta}>{selectedNode.meta}</p>}

          <div className={css.inspRelSec}>
            <h5>{zh ? `关联关系 (${selectedEdges.length})` : `Relationships (${selectedEdges.length})`}</h5>
            <ul>
              {selectedEdges.slice(0, 8).map((e) => {
                const otherId = e.source === selectedNode.id ? e.target : e.source
                const other = nodeById.get(otherId)
                if (!other) return null
                return (
                  <li key={e.id}>
                    <button type="button" className={css.relItem} onClick={() => { setSelectedId(other.id) }}>
                      <span className={css.dot} style={{ background: other.color }} />
                      <span className={css.relName}>{other.label}</span>
                      <span className={css.relTag}>{zh ? REL_LABEL[e.rel].zh : REL_LABEL[e.rel].en}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>

          {selectedNode.href && (
            <Button variant="primary" size="sm" onClick={() => { navigate(selectedNode.href!) }}>
              {zh ? '打开详情页' : 'Open detail'}
            </Button>
          )}
        </aside>
      )}
    </div>
  )
}
