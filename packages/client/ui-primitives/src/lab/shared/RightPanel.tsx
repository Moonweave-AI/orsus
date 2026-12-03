/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { IconButton } from '../Button.tsx'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useIndicator } from '../motion.ts'
import type { LabIcon } from '../types.ts'
import { useLabT, type LabCopyKey } from './copy.ts'
import css from '../lab.module.css'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePanelDock } from './Overlay.tsx'
import { FileText, Folder, Globe, GitCompare, GripVertical, ListChecks, Maximize2, MessageSquare, Minus, Package, Plus, SquareTerminal, X, type LucideIcon, PanelRightClose, Pin } from 'lucide-react'
import { Popover } from './Popover.tsx'

/** Tools a Session right panel can host. Plan and Output are not here: they are floating panels (see FloatingPanel). */
export type ToolKind = 'files' | 'browser' | 'terminal' | 'changes' | 'sidechat' | 'artifacts' | 'tasks'
export interface ToolDef { kind: ToolKind; icon: LucideIcon; labelKey: LabCopyKey; hint: string; multi: boolean }
/** Launcher order; the position is the shortcut digit (Cmd+Alt+1 to 7). `multi` tools may have several tabs. */
export const TOOLS: ToolDef[] = [
  { kind: 'changes', icon: GitCompare, labelKey: 'kChanges', hint: '1', multi: false },
  { kind: 'browser', icon: Globe, labelKey: 'kBrowser', hint: '2', multi: true },
  { kind: 'files', icon: Folder, labelKey: 'kFiles', hint: '3', multi: false },
  { kind: 'terminal', icon: SquareTerminal, labelKey: 'kTerminal', hint: '4', multi: true },
  { kind: 'sidechat', icon: MessageSquare, labelKey: 'kSideChat', hint: '5', multi: true },
  { kind: 'artifacts', icon: Package, labelKey: 'kArtifacts', hint: '6', multi: false },
  { kind: 'tasks', icon: ListChecks, labelKey: 'kBackgroundTasks', hint: '7', multi: false },
]
export interface PanelTab { id: string; kind: ToolKind; title?: string | undefined }

/** Tab state for a right-panel host: open (re-activates a single-instance tool), close, reorder. Persisted per `storeKey`. Default is closed (no tabs): the host renders nothing until a tool is opened or the agent produces changes to review. */
export function useRightPanel(storeKey: string, initial: ToolKind[] = []) {
  const [tabs, setTabs] = useState<PanelTab[]>(() => {
    try { const r = localStorage.getItem(`rp.${storeKey}`); if (r) return JSON.parse(r) as PanelTab[] } catch (error) { void error }
    return initial.map((kind, i) => ({ id: `${kind}-${i}`, kind }))
  })
  const [active, setActive] = useState<string | null>(tabs[0]?.id ?? null)
  const seq = useRef(100)
  useEffect(() => { try { localStorage.setItem(`rp.${storeKey}`, JSON.stringify(tabs)) } catch (error) { void error } }, [tabs, storeKey])
  const open = useCallback((kind: ToolKind) => {
    const def = TOOLS.find(x => x.kind === kind)!
    const existing = tabs.find(x => x.kind === kind)
    if (existing && !def.multi) { setActive(existing.id); return }
    const id = `${kind}-${++seq.current}`; setTabs(p => [...p, { id, kind }]); setActive(id)
  }, [tabs])
  const close = useCallback((id: string) => {
    const i = tabs.findIndex(x => x.id === id); const n = tabs.filter(x => x.id !== id)
    setTabs(n); setActive(a => (a === id ? n[Math.min(i, n.length - 1)]?.id ?? null : a))
  }, [tabs])
  const move = useCallback((id: string, to: number) =>{  setTabs((p) => { const i = p.findIndex(x => x.id === id); if (i < 0) return p; const n = [...p]; const [m] = n.splice(i, 1); n.splice(Math.max(0, Math.min(to, n.length)), 0, m!); return n }) }, [])
  return { tabs, active, setActive, open, close, move }
}

/**
 * Right panel of a Session: tab strip (closable; drag or Alt+Shift+Left/Right to reorder; arrows move focus; Delete closes), a "+" launcher listing the tools, and the active tool's content.
 * Shortcuts, from anywhere: Cmd/Ctrl+Alt+1..7 open a tool, Cmd/Ctrl+Alt+W closes the active tab, Cmd/Ctrl+Alt+[ and ] switch tabs. Esc is never bound.
 */
export function RightPanelHost({ panel, render, onCollapse, titleFor }: { panel: ReturnType<typeof useRightPanel>; render: (tab: PanelTab) => ReactNode; onCollapse?: (() => void) | undefined; titleFor?: (tab: PanelTab) => string | undefined }) {
  const t = useLabT()
  const { tabs, active, setActive, open, close, move } = panel
  const dock = usePanelDock()
  const [launch, setLaunch] = useState(false)
  const [drag, setDrag] = useState<string | null>(null)
  const launchRef = useRef<HTMLButtonElement>(null)
  const label = (tab: PanelTab) => { const d = TOOLS.find(x => x.kind === tab.kind)!; return titleFor?.(tab) ?? tab.title ?? t(d.labelKey) }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey) return
      const tool = TOOLS.find(x => e.code === `Digit${x.hint}`)
      if (tool) { e.preventDefault(); open(tool.kind); return }
      const i = tabs.findIndex(x => x.id === active)
      if (e.code === 'KeyW' && active) { e.preventDefault(); close(active) }
      else if (e.code === 'BracketRight' && tabs.length) { e.preventDefault(); setActive(tabs[(i + 1) % tabs.length]!.id) }
      else if (e.code === 'BracketLeft' && tabs.length) { e.preventDefault(); setActive(tabs[(i - 1 + tabs.length) % tabs.length]!.id) }
    }
    addEventListener('keydown', key); return () =>{  removeEventListener('keydown', key) }
  }, [tabs, active, open, close, setActive])
  const onTabKey = (e: React.KeyboardEvent, tab: PanelTab, i: number) => {
    const row = e.currentTarget.parentElement
    const focus = (n: number) => row?.querySelectorAll<HTMLElement>('[role="tab"]')[n]?.focus()
    if (e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); const to = Math.max(0, Math.min(i + (e.key === 'ArrowRight' ? 1 : -1), tabs.length - 1)); move(tab.id, to); requestAnimationFrame(() => focus(to)) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); focus((i + 1) % tabs.length) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focus((i - 1 + tabs.length) % tabs.length) }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); close(tab.id) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActive(tab.id) }
  }
  const cur = tabs.find(x => x.id === active)
  const tabsRef = useIndicator<HTMLDivElement>('[aria-selected="true"]', active)
  return (
    <div className={css.rp}>
      <div className={css.rpBar}>
        <div ref={tabsRef} className={css.rpTabs} role="tablist" aria-label={t('rightPanel')}>
          {tabs.map((tab, i) => {
            const d = TOOLS.find(x => x.kind === tab.kind)!
            return (
              <div key={tab.id} role="tab" tabIndex={tab.id === active ? 0 : -1} aria-selected={tab.id === active} className={css.rpTab} data-drag={drag === tab.id || undefined} draggable
                onClick={() =>{  setActive(tab.id) }} onKeyDown={(e) =>{  onTabKey(e, tab, i) }}
                onDragStart={(e) => { setDrag(tab.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() =>{  setDrag(null) }}
                onDragOver={(e) => { if (drag) e.preventDefault() }} onDrop={() => { if (drag && drag !== tab.id) move(drag, i); setDrag(null) }}>
                <I icon={d.icon} size={14} /><span className={css.trunc}>{label(tab)}</span>
                <button type="button" className={css.rpX} tabIndex={-1} aria-label={t('closeTab')} onClick={(e) => { e.stopPropagation(); close(tab.id) }}><X size={12} /></button>
              </div>
            )
          })}
        </div>
        <button ref={launchRef} type="button" className={css.rpPlus} aria-haspopup="menu" aria-expanded={launch} aria-label={t('addTool')} onClick={() =>{  setLaunch(o => !o) }}><Plus size={16} /></button>
        {dock && <IconButton icon={dock.docked ? PanelRightClose : Pin} label={dock.docked ? t('unpinFloatOverPage') : t('pinBesidePage')} size="xs" onClick={dock.toggle} />}
        {onCollapse && <IconButton icon={Minus} label={t('collapsePanel')} size="xs" onClick={onCollapse} />}
        <Popover anchor={launchRef} open={launch} onClose={() =>{  setLaunch(false) }} align="end" width={232} label={t('addTool')}>
          {TOOLS.map(d => (
            <button key={d.kind} type="button" role="menuitem" tabIndex={-1} className={css.menuItem} onClick={() => { open(d.kind); setLaunch(false) }}>
              <I icon={d.icon} size={14} />{t(d.labelKey)}<span className={css.sc}><kbd className={css.kbd}>⌘⌥{d.hint}</kbd></span>
            </button>
          ))}
        </Popover>
      </div>
      <div className={css.rpBody} role="tabpanel">{cur ? <div key={cur.id} className={css.rpPane}>{render(cur)}</div> : <div className={cx(css.rpEmpty, css.tUiReg, css.c3)}>{t('useToAddATool')}</div>}</div>
    </div>
  )
}

/* ---------- Floating panels (Plan, Output) ---------- */
export type Corner = 'tl' | 'tr' | 'bl' | 'br'
interface FloatState { corner: Corner | null; x: number; y: number; collapsed: boolean }
const SNAP = 72

/**
 * Floating panel inside the nearest `FloatLayer`. Drag the header to move; releasing within 72px of a corner docks it there (Alt+Shift+Right cycles corners from the keyboard); the minimize button or a header double-click collapses it to its header; state persists per `id`.
 * Plan and Output use this instead of right-panel tabs so they stay visible beside any tool.
 */
export function FloatingPanel({ id, title, icon = FileText, defaultCorner = 'br', width = 320, height = 280, defaultCollapsed = true, onClose, children, actions }: { id: string; title: string; icon?: LabIcon | undefined; defaultCorner?: Corner | undefined; width?: number | undefined; height?: number | undefined; defaultCollapsed?: boolean | undefined; onClose?: (() => void) | undefined; children: ReactNode; actions?: ReactNode | undefined }) {
  const t = useLabT()
  const key = `fp.${id}`
  const [st, setSt] = useState<FloatState>(() => { try { const r = localStorage.getItem(key); if (r) return JSON.parse(r) as FloatState } catch (error) { void error } return { corner: defaultCorner, x: 0, y: 0, collapsed: defaultCollapsed } })
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(st)) } catch (error) { void error } }, [st, key])
  const el = useRef<HTMLDivElement>(null)
  const startDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    const box = el.current!
    const par = box.offsetParent as HTMLElement
    const pr = par.getBoundingClientRect()
    const r = box.getBoundingClientRect()
    const dx = e.clientX - r.left, dy = e.clientY - r.top
    const clampX = (x: number) => Math.max(0, Math.min(x, pr.width - r.width))
    const clampY = (y: number) => Math.max(0, Math.min(y, pr.height - r.height))
    const move = (ev: PointerEvent) =>{  setSt(s => ({ ...s, corner: null, x: clampX(ev.clientX - pr.left - dx), y: clampY(ev.clientY - pr.top - dy) })) }
    const up = (ev: PointerEvent) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up)
      const x = clampX(ev.clientX - pr.left - dx), y = clampY(ev.clientY - pr.top - dy)
      const right = pr.width - (x + r.width), bottom = pr.height - (y + r.height)
      const h = x < SNAP ? 'l' : right < SNAP ? 'r' : null; const v = y < SNAP ? 't' : bottom < SNAP ? 'b' : null
      if (h && v) setSt(s => ({ ...s, corner: (v + h) as Corner }))
    }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  }
  const dock = (e: React.KeyboardEvent) => {
    const order: Corner[] = ['br', 'bl', 'tl', 'tr']
    if (e.altKey && e.shiftKey && e.key === 'ArrowRight') { e.preventDefault(); setSt(s => ({ ...s, corner: order[(order.indexOf(s.corner ?? 'br') + 1) % 4]! })) }
  }
  const pos = st.corner ? { [st.corner[0] === 't' ? 'top' : 'bottom']: 16, [st.corner[1] === 'l' ? 'left' : 'right']: 16 } : { top: st.y, left: st.x }
  return (
    <div ref={el} className={css.fp} data-collapsed={st.collapsed || undefined} role="dialog" aria-label={title} tabIndex={-1} onKeyDown={dock} style={{ ...pos, width: st.collapsed ? 220 : width, height: st.collapsed ? undefined : height }}>
      <div className={css.fpH} onPointerDown={startDrag} onDoubleClick={() =>{  setSt(s => ({ ...s, collapsed: !s.collapsed })) }}>
        <GripVertical size={14} className={css.c3} /><I icon={icon} size={14} /><span className={cx(css.tUi, css.c1, css.grow, css.trunc)}>{title}</span>{actions}
        <IconButton icon={st.collapsed ? Maximize2 : Minus} label={st.collapsed ? t('expand') : t('collapse')} size="xs" onClick={() =>{  setSt(s => ({ ...s, collapsed: !s.collapsed })) }} />
        {onClose && <IconButton icon={X} label={t('close')} size="xs" onClick={onClose} />}
      </div>
      {!st.collapsed && <div className={css.fpB}>{children}</div>}
    </div>
  )
}
/** Positioned region that floating panels live in; place it around the Session conversation area. */
export function FloatLayer({ children }: { children: ReactNode }) { return <div className={css.floatLayer}>{children}</div> }
