/**
 * Org chart canvas: a left-to-right tree laid out in JS (Space → circles → roles / sub-circles) on a dot-grid surface with
 * raised node cards, bezier connectors, a mini-map and a zoom card. Pan with drag or wheel, zoom with Ctrl/Cmd+wheel or the card.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from 'react'
import { Avatar, Button, IconChevronDown, IconMinus, IconOrg, IconPlus, Tooltip, cx } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { CIRCLE_CATS, heartbeatTone, hireRoute, type CircleView, type OrgData, type RoleView } from './model.ts'
import css from './orgCanvas.module.css'

const W_ROOT = 212
const W_NODE = 280
const GAP_Y = 14
const PAD = 56

interface LNode { id: string; kind: 'root' | 'circle' | 'role'; x: number; y: number; w: number; h: number; color: string; circle?: CircleView; role?: RoleView; nested?: boolean }
interface LEdge { id: string; d: string; color: string }
interface Layout { nodes: LNode[]; edges: LEdge[]; width: number; height: number }
const GAP_COL = 36
const INDENT = 26
const GAP_ROOT = 64

const roleHeight = (v: RoleView): number => 46 + Math.max(1, v.holders.length) * 42 + 4

/** Top-down layout: the Space on top, one column per top-level circle, roles and sub-circles stacked and indented inside it. */
function layoutTree(tree: readonly CircleView[], folded: ReadonlySet<string>): Layout {
  const nodes: LNode[] = []
  const edges: LEdge[] = []
  const colW = W_NODE + GAP_COL
  const totalW = Math.max(W_ROOT, tree.length * colW - GAP_COL)
  const rootY = PAD
  const colTop = rootY + 52 + GAP_ROOT
  let maxY = colTop
  const root: LNode = { id: 'root', kind: 'root', x: PAD + totalW / 2 - W_ROOT / 2, y: rootY, w: W_ROOT, h: 52, color: 'slate' }
  nodes.push(root)
  /** Place a circle at (x, y) with the given width; returns the bottom edge of everything placed. */
  const placeCircle = (v: CircleView, x: number, y: number, w: number, color: string, nested: boolean): { node: LNode; bottom: number } => {
    const h = nested ? 112 : 136
    const node: LNode = { id: `c:${v.circle.id}`, kind: 'circle', x, y, w, h, color, circle: v, nested }
    nodes.push(node)
    let cy = y + h + GAP_Y
    if (!folded.has(v.circle.id)) {
      const railX = x + 18
      const kidX = x + INDENT
      const kidW = w - INDENT
      const link = (child: LNode): void => {
        const my = child.y + child.h / 2
        edges.push({ id: `${node.id}>${child.id}`, d: `M${railX} ${node.y + node.h} V${my - 12} Q${railX} ${my} ${railX + 12} ${my} H${child.x}`, color })
      }
      for (const r of v.roles) {
        const rn: LNode = { id: `r:${r.role.id}`, kind: 'role', x: kidX, y: cy, w: kidW, h: roleHeight(r), color, role: r }
        nodes.push(rn)
        link(rn)
        cy += rn.h + GAP_Y
      }
      for (const c of v.children) {
        const placed = placeCircle(c, kidX, cy, kidW, color, true)
        link(placed.node)
        cy = placed.bottom + GAP_Y
      }
    }
    maxY = Math.max(maxY, cy - GAP_Y)
    return { node, bottom: cy - GAP_Y }
  }
  tree.forEach((c, i) => {
    const color = CIRCLE_CATS[i % CIRCLE_CATS.length] as string
    const { node } = placeCircle(c, PAD + i * colW, colTop, W_NODE, color, false)
    const x1 = root.x + root.w / 2
    const y1 = root.y + root.h
    const x2 = node.x + node.w / 2
    const y2 = node.y
    const dy = (y2 - y1) * 0.55
    edges.push({ id: `root>${node.id}`, d: `M${x1} ${y1} C${x1} ${y1 + dy} ${x2} ${y2 - dy} ${x2} ${y2}`, color })
  })
  return { nodes, edges, width: PAD * 2 + totalW, height: maxY + PAD }
}

function RoleNode({ n }: { n: LNode }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const v = n.role as RoleView
  const open = (): void => { navigate(`/org/role/${v.role.id}`) }
  return (
    <div className={cx(css.node, css.role, v.vacant && css.vacant)} style={{ '--x': `${n.x}px`, '--y': `${n.y}px`, '--w': `${n.w}px`, '--h': `${n.h}px`, '--nc': `var(--dsx-cat-${n.color})` } as CSSProperties}
      role="button" tabIndex={0} aria-label={`${loc(v.role.name, lang)}${v.vacant ? ' · ' + t('org.vacant') : ''}`} onClick={open}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open() } }}>
      <span className={css.roleTop}>
        <span className={css.roleName}>{loc(v.role.name, lang)}</span>
        {v.role.kind === 'temporary' && <span className={css.tag}>{t('org.kind.temporary')}</span>}
      </span>
      {v.holders.map((h) => {
        const r = h.resident
        const name = loc(h.name, lang)
        return (
          <span key={h.assignment.id} className={css.holder}>
            <span className={css.avatarWrap} data-state={r?.state}><Avatar kind={h.kind} name={name} size={28} /></span>
            <span className={css.holderText}>
              <span className={css.holderName}>{name}</span>
              {r ? (
                <span className={css.holderMeta}>
                  <span className={css.beat} data-tone={heartbeatTone(r)} aria-hidden="true" />
                  <span>{r.paused ? t('org.paused') : relativeTime(r.heartbeatAt, lang)}</span>
                  <span className={css.autonomy} data-level={h.assignment.autonomy}>{t(`org.autonomy.${h.assignment.autonomy}`)}</span>
                </span>
              ) : h.member ? <span className={css.holderMeta}>{loc(h.member.title, lang)}</span> : null}
            </span>
            {r && <span className={css.cost}>{f.money(Math.round(r.stats.cost))}</span>}
          </span>
        )
      })}
      {v.vacant && (
        <span className={css.vacantRow}>
          <span className={css.vacantDot} aria-hidden="true" />
          <span className={css.vacantText}>{t('org.vacant')}</span>
          <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); navigate(hireRoute(v.role.id, v.role.circleId)) }}>{t('org.hire')}</Button>
        </span>
      )}
    </div>
  )
}

function CircleNode({ n, folded, toggle }: { n: LNode; folded: boolean; toggle: (id: string) => void }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const v = n.circle as CircleView
  const r = v.rollup
  const kids = v.roles.length + v.children.length
  const name = loc(v.circle.name, lang)
  const used = r.budget > 0 ? Math.min(1, r.cost / r.budget) : 0
  return (
    <div className={cx(css.node, css.circle, n.nested && css.nested)} data-folded={folded || undefined} style={{ '--x': `${n.x}px`, '--y': `${n.y}px`, '--w': `${n.w}px`, '--h': `${n.h}px`, '--nc': `var(--dsx-cat-${n.color})` } as CSSProperties}>
      <span className={css.stripe} aria-hidden="true" />
      <div className={css.circleHead}>
        <span className={css.circleDot} aria-hidden="true" />
        <button type="button" className={css.circleName} onClick={() => { navigate(`/org/circle/${v.circle.id}`) }}>{name}</button>
        {kids > 0 && (
          <button type="button" className={css.fold} aria-expanded={!folded} aria-label={t(folded ? 'org.expand' : 'org.collapse', { name })} onClick={() => { toggle(v.circle.id) }}>
            {kids}<IconChevronDown size={12} className={css.foldIcon} />
          </button>
        )}
      </div>
      {!n.nested && <p className={css.circlePurpose}>{loc(v.circle.purpose, lang)}</p>}
      <div className={css.chips}>
        <span className={css.chip}>{t('org.rollup.roles', { n: r.roles })}</span>
        {r.vacancies > 0 && <span className={cx(css.chip, css.chipWarn)}>{t('org.rollup.vacancies', { n: r.vacancies })}</span>}
        {r.agents > 0 && (
          <Tooltip label={t('org.rollup.costTip', { spent: f.money(Math.round(r.cost)), budget: f.money(r.budget) })}>
            <span className={cx(css.chip, css.chipAgent)}>{t('org.rollup.agents', { n: r.agents })} · {f.money(Math.round(r.cost))}</span>
          </Tooltip>
        )}
      </div>
      {r.budget > 0 && !n.nested && <span className={css.budget} aria-hidden="true"><span className={css.budgetFill} data-hot={used > 0.85 || undefined} style={{ '--used': `${Math.round(used * 100)}%` } as CSSProperties} /></span>}
    </div>
  )
}

interface View { tx: number; ty: number; z: number }
const MINI_W = 176
const MINI_H = 112
const clampZ = (z: number): number => Math.max(0.3, Math.min(1.6, Math.round(z * 100) / 100))

/** Pannable, zoomable org chart tree. */
export function OrgCanvas({ data, spaceName }: { data: OrgData; spaceName: string }) {
  const t = useT()
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [view, setView] = useState<View>({ tx: 0, ty: 0, z: 1 })
  const [smooth, setSmooth] = useState(false)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const vp = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const sized = useRef(false)
  const layout = useMemo(() => layoutTree(data.tree, folded), [data.tree, folded])
  const toggle = useCallback((id: string): void => { setFolded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n }) }, [])

  const fitView = useCallback((w: number, h: number): View => {
    const z = clampZ(Math.min(1, (w - 24) / layout.width, (h - 24) / layout.height))
    return { z, tx: Math.max(12, (w - layout.width * z) / 2), ty: Math.max(12, (h - layout.height * z) / 2) }
  }, [layout.width, layout.height])
  const startView = useCallback((w: number, h: number): View => {
    const z = clampZ(Math.max(0.72, Math.min(1, (w - 24) / layout.width)))
    return { z, tx: Math.max(12, (w - layout.width * z) / 2), ty: h > layout.height * z ? Math.max(12, (h - layout.height * z) / 2) : 12 }
  }, [layout.width, layout.height])
  const animate = (v: View): void => { setSmooth(true); setView(v) }

  useLayoutEffect(() => {
    const el = vp.current
    if (!el) return
    const measure = (): void => { setSize({ w: el.clientWidth, h: el.clientHeight }) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])
  useEffect(() => { if (!sized.current && size.w > 0) { sized.current = true; setView(startView(size.w, size.h)) } }, [size, startView])

  const zoomAt = useCallback((factor: number, cx0: number, cy0: number, glide: boolean): void => {
    setView((v) => {
      const z = clampZ(v.z * factor)
      const k = z / v.z
      return { z, tx: cx0 - (cx0 - v.tx) * k, ty: cy0 - (cy0 - v.ty) * k }
    })
    setSmooth(glide)
  }, [])

  useEffect(() => {
    const el = vp.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top, false)
      else { setSmooth(false); setView((v) => ({ ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY })) }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener('wheel', onWheel) }
  }, [zoomAt])

  const down = (e: RPointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest('button,[role=button],a')) return
    drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }
    setSmooth(false)
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: RPointerEvent<HTMLDivElement>): void => { const d = drag.current; if (d) setView((v) => ({ ...v, tx: d.tx + e.clientX - d.x, ty: d.ty + e.clientY - d.y })) }
  const up = (): void => { drag.current = null }
  const key = (e: RKeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return
    const step = 48
    const pan = (dx: number, dy: number): void => { e.preventDefault(); setSmooth(false); setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy })) }
    if (e.key === 'ArrowLeft') pan(step, 0)
    else if (e.key === 'ArrowRight') pan(-step, 0)
    else if (e.key === 'ArrowUp') pan(0, step)
    else if (e.key === 'ArrowDown') pan(0, -step)
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(1.15, size.w / 2, size.h / 2, true) }
    else if (e.key === '-') { e.preventDefault(); zoomAt(1 / 1.15, size.w / 2, size.h / 2, true) }
    else if (e.key === '0') { e.preventDefault(); animate(fitView(size.w, size.h)) }
  }

  const ms = Math.min(MINI_W / layout.width, MINI_H / layout.height)
  const miniGo = (e: RPointerEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = (e.clientX - r.left - (MINI_W - layout.width * ms) / 2) / ms
    const py = (e.clientY - r.top - (MINI_H - layout.height * ms) / 2) / ms
    setSmooth(false)
    setView((v) => ({ ...v, tx: size.w / 2 - px * v.z, ty: size.h / 2 - py * v.z }))
  }
  const miniDrag = useRef(false)

  return (
    <div className={css.stage}>
      <div ref={vp} className={css.viewport} data-smooth={smooth || undefined} style={{ '--tx': `${view.tx}px`, '--ty': `${view.ty}px`, '--z': view.z } as CSSProperties}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key} tabIndex={0} role="group" aria-label={t('org.chartLabel')} aria-describedby="org-canvas-hint">
        <div className={css.canvas} style={{ '--cw': `${layout.width}px`, '--ch': `${layout.height}px` } as CSSProperties}>
          <svg className={css.edges} width={layout.width} height={layout.height} aria-hidden="true">
            {layout.edges.map((e) => <path key={e.id} d={e.d} className={css.edge} style={{ '--nc': `var(--dsx-cat-${e.color})` } as CSSProperties} />)}
          </svg>
          {layout.nodes.map((n) => n.kind === 'root' ? (
            <div key={n.id} className={cx(css.node, css.rootNode)} style={{ '--x': `${n.x}px`, '--y': `${n.y}px`, '--w': `${n.w}px`, '--h': `${n.h}px` } as CSSProperties}><span className={css.rootIcon}><IconOrg size={16} /></span><span className={css.rootName}>{spaceName}</span></div>
          ) : n.kind === 'circle' ? <CircleNode key={n.id} n={n} folded={folded.has((n.circle as CircleView).circle.id)} toggle={toggle} /> : <RoleNode key={n.id} n={n} />)}
        </div>
      </div>
      <span id="org-canvas-hint" className={css.srOnly}>{t('org.canvasHint')}</span>
      <div className={css.zoomCard} role="group" aria-label={t('org.zoom')}>
        <Button size="sm" variant="ghost" iconOnly aria-label={t('org.zoomOut')} icon={<IconMinus size={14} />} onClick={() => { zoomAt(1 / 1.2, size.w / 2, size.h / 2, true) }} />
        <span className={css.zoomVal}>{Math.round(view.z * 100)}%</span>
        <Button size="sm" variant="ghost" iconOnly aria-label={t('org.zoomIn')} icon={<IconPlus size={14} />} onClick={() => { zoomAt(1.2, size.w / 2, size.h / 2, true) }} />
        <span className={css.zoomSep} aria-hidden="true" />
        <Button size="sm" variant="ghost" onClick={() => { animate(fitView(size.w, size.h)) }}>{t('org.fit')}</Button>
      </div>
      <div className={css.mini} style={{ '--mw': `${MINI_W}px`, '--mh': `${MINI_H}px`, '--ms': ms } as CSSProperties} role="presentation" aria-hidden="true" title={t('org.minimap')}
        onPointerDown={(e) => { miniDrag.current = true; e.currentTarget.setPointerCapture(e.pointerId); miniGo(e) }} onPointerMove={(e) => { if (miniDrag.current) miniGo(e) }} onPointerUp={() => { miniDrag.current = false }}>
        <div className={css.miniInner} style={{ '--ox': `${(MINI_W - layout.width * ms) / 2}px`, '--oy': `${(MINI_H - layout.height * ms) / 2}px` } as CSSProperties}>
          {layout.nodes.map((n) => <span key={n.id} className={css.miniNode} data-kind={n.kind} style={{ '--x': `${n.x}px`, '--y': `${n.y}px`, '--w': `${n.w}px`, '--h': `${n.h}px`, '--nc': n.kind === 'root' ? 'var(--dsx-text-2)' : `var(--dsx-cat-${n.color})` } as CSSProperties} />)}
          <span className={css.miniView} style={{ '--x': `${-view.tx / view.z}px`, '--y': `${-view.ty / view.z}px`, '--w': `${size.w / view.z}px`, '--h': `${size.h / view.z}px` } as CSSProperties} />
        </div>
      </div>
    </div>
  )
}
