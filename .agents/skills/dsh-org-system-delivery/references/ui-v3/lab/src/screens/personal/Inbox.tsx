/**
 * Inbox (D6, P32 "Needs you" queue): sections by kind, open an item with its evidence, approve / reject / done,
 * Later with presets, reply, undo, keyboard j/k/a/r/e/h/z, bulk select and the "all clear" state.
 * The selected item lives in the route (`/inbox/:id`); on phones the list and the detail are separate pages.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Avatar, Button, Card, Checkbox, EmptyState, FilterBar, IconArrowRight, IconCheck, IconCheckCircle, IconClock, IconClose, IconInbox, IconRestore, IconSend, Kbd, Menu, Notice, SkeletonRows, StatusChip, TextArea, Tabs, Tooltip, confirm, cx, toast, type TabItem } from '../../ds/index.ts'
import { actions, isRemoteError, usePeople, useStore, type InboxItem, type Person } from '../../store/index.ts'
import { formatDate, loc, relativeTime, t as tr, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { openPeek } from '../../app/SidePeek.tsx'
import { useInSidePeek } from '../../app/sidePanelCoordinator.ts'
import { chrome } from '../../app/chrome.ts'
import { DECISION_KINDS, KIND_HUE, KIND_ICON, KIND_ORDER, STATIC_EVIDENCE, effectiveState, isDecision, laterPresets, reportError, useHasMethod, useInboxItems } from './model.ts'
import './i18n.ts'
import css from './inbox.module.css'

type Tab = 'needs' | 'open' | 'later' | 'done'
type Decision = 'approve' | 'reject' | 'done'
type Prev = Pick<InboxItem, 'state' | 'needsYou' | 'laterUntil'>

const snap = (i: InboxItem): Prev => ({ state: i.state, needsYou: i.needsYou, ...(i.laterUntil != null ? { laterUntil: i.laterUntil } : {}) })
const REF_ROUTE: Record<string, (id: string) => string> = { task: (id) => `/work/task/${id}`, requisition: () => ROUTES.org, offboarding: () => ROUTES.org, resident: (id) => `/resident/${id}` }

function useWho(): (id: string) => Person | undefined {
  const people = usePeople()
  return useCallback((id: string) => people.find((p) => p.id === id), [people])
}

function inTab(i: InboxItem, tab: Tab, now: number): boolean {
  const st = effectiveState(i, now)
  if (tab === 'needs') return st === 'open' && i.needsYou
  if (tab === 'open') return st === 'open'
  if (tab === 'later') return st === 'later'
  return st === 'approved' || st === 'rejected' || st === 'done'
}

/** Evidence for the open item, built from the object it refers to. */
function Evidence({ item }: { item: InboxItem }) {
  const t = useT()
  const lang = useLang()
  const c = useStore((s) => s.c)
  const who = useWho()
  const ref = item.ref
  const rows: { label?: string; value: string }[] = []
  let chips: string | undefined
  if (ref?.type === 'task') {
    const task = c.tasks.find((x) => x.id === ref.id)
    if (task) {
      rows.push({ value: loc(task.title, lang) })
      for (const e of task.review?.evidence ?? []) rows.push({ label: t('inbox.evidence.checks'), value: loc(e, lang) })
      if (task.review) chips = t('inbox.evidence.diff', { files: task.review.files, add: task.review.additions, del: task.review.deletions })
      if (!task.review) for (const p of task.plan) rows.push({ label: t('inbox.evidence.checks'), value: `${p.status === 'done' || p.status === 'accepted' ? '✓ ' : '○ '}${loc(p.title, lang)}` })
      for (const o of task.run?.outputs ?? []) rows.push({ label: t('inbox.evidence.outputs'), value: `${o.name} · ${o.size}` })
    }
  } else if (ref?.type === 'requisition') {
    const rq = c.requisitions.find((x) => x.id === ref.id)
    const circle = rq ? c.circles.find((x) => x.id === rq.circleId) : undefined
    if (rq) {
      rows.push({ label: t('inbox.evidence.role'), value: loc(rq.roleName, lang) }, { label: t('inbox.evidence.circle'), value: circle ? loc(circle.name, lang) : '—' }, { label: t('inbox.evidence.budget'), value: t('inbox.evidence.budgetValue', { v: `$${rq.budget}` }) }, { label: t('inbox.evidence.autonomy'), value: t(`inbox.autonomy.${rq.autonomy}`) })
      for (const d of rq.duties) rows.push({ label: t('inbox.evidence.duties'), value: loc(d, lang) })
    }
  } else if (ref?.type === 'offboarding') {
    const ob = c.offboardings.find((x) => x.id === ref.id)
    if (ob) {
      rows.push({ value: loc(ob.reason, lang) })
      for (const s of ob.steps) rows.push({ value: `${s.done ? '✓ ' : '○ '}${loc(s.title, lang)}` })
      const to = ob.handoffToId ? who(ob.handoffToId) : undefined
      if (to) rows.push({ value: t('inbox.evidence.handoff', { who: loc(to.name, lang) }) })
    }
  } else if (ref?.type === 'resident') {
    const r = c.residents.find((x) => x.id === ref.id)
    if (r) rows.push({ value: loc(r.charter.text, lang) })
  }
  for (const e of STATIC_EVIDENCE[item.id] ?? []) rows.push({ value: loc(e, lang) })
  if (rows.length === 0 && !chips) return null
  return (
    <section className={css.evCard} aria-label={t('inbox.detail.evidence')}>
      <h3 className={css.evHead}><IconCheckCircle size={14} />{t('inbox.detail.evidence')}<span className={css.count}>{rows.length}</span></h3>
      <ul className={css.evidence}>
        {rows.map((r, i) => {
          const mark = r.value.startsWith('✓ ') ? 'ok' : r.value.startsWith('○ ') ? 'todo' : undefined
          const value = mark ? r.value.slice(2) : r.value
          return <li key={i} data-mark={mark}>{mark ? <span className={css.evMark} aria-hidden="true">{mark === 'ok' && <IconCheck size={10} />}</span> : <span className={css.evDot} aria-hidden="true" />}{r.label && <span className={css.evLabel}>{r.label}</span>}<span className={css.evValue}>{value}</span></li>
        })}
      </ul>
      {chips && <p className={css.diffStat}>{chips}</p>}
    </section>
  )
}

function Row({ item, selected, active, selectMode, checked, onToggle, now }: { item: InboxItem; selected: boolean; active: boolean; selectMode: boolean; checked: boolean; onToggle: () => void; now: number }) {
  const lang = useLang()
  const t = useT()
  const who = useWho()(item.fromId)
  const Icon = KIND_ICON[item.kind]
  const st = effectiveState(item, now)
  const needs = item.needsYou && st === 'open'
  return (
    <div className={cx(css.row, selected && css.rowOn, active && css.rowActive)} data-item={item.id} data-needs={needs ? '' : undefined} style={{ '--hue': `var(--dsx-cat-${KIND_HUE[item.kind]})`, '--hue-tint': `var(--dsx-cat-${KIND_HUE[item.kind]}-tint)`, '--hue-text': `var(--dsx-cat-${KIND_HUE[item.kind]}-text)` } as React.CSSProperties}
      role="button" tabIndex={0} aria-pressed={selected} onClick={() => { if (selectMode) onToggle(); else navigate(`/inbox/${item.id}${location.hash.includes('?') ? '?' + location.hash.split('?')[1] : ''}`) }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (selectMode) onToggle(); else navigate(`/inbox/${item.id}`) } }}>
      {selectMode ? <span className={css.check} onClick={(e) => { e.stopPropagation() }}><Checkbox checked={checked} onChange={onToggle} hideLabel label={t('inbox.selectRow', { title: loc(item.title, lang) })} /></span> : <span className={css.kindTile} aria-hidden="true"><Icon size={16} /></span>}
      <span className={css.rowMain}>
        <span className={css.rowTitle}>{needs && <i className={css.unread} aria-hidden="true" />}{loc(item.title, lang)}</span>
        <span className={css.rowSub}>{loc(item.summary, lang)}</span>
        <span className={css.rowMeta}>{who && <><Avatar kind={who.kind} name={loc(who.name, lang)} size={20} /><span>{loc(who.name, lang)}</span></>}<span className={css.kindPill}>{t(`inbox.kindOne.${item.kind}`)}</span></span>
      </span>
      <span className={css.when}>{st === 'later' && item.laterUntil ? t('inbox.later.back', { when: formatDate(item.laterUntil, 'datetime') }) : relativeTime(item.createdAt)}</span>
    </div>
  )
}

function LaterMenu({ onPick, onDone, disabled, size = 'md', side = 'top' }: { onPick: (hours: number, label: string) => void; onDone?: () => void; disabled?: boolean; size?: 'sm' | 'md'; side?: 'top' | 'bottom' }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const presets = laterPresets()
  // Icon-only so the decision footer shows two text actions (approve/reject) plus this menu, never a row of three buttons.
  const trigger = (
    <Button size={size} variant="ghost" icon={<IconClock size={14} />} disabled={disabled} aria-label={t('inbox.action.later')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen((o) => !o) }} />
  )
  return (
    <Menu open={open} anchor={<Tooltip label={disabled ? t('inbox.detail.laterMissing') : t('inbox.action.later')} shortcutKeys={disabled ? undefined : ['H']}>{disabled ? <span>{trigger}</span> : trigger}</Tooltip>} onClose={() => { setOpen(false) }} side={side} align="end"
      items={[{ type: 'label', id: 'l', text: t('inbox.later.label') }, ...presets.map((p) => ({ id: p.id, label: t(`inbox.later.${p.id}`), icon: <IconClock size={14} /> })), ...(onDone ? [{ type: 'separator' as const, id: 'sep' }, { id: 'done', label: t('inbox.action.done'), icon: <IconCheck size={14} /> }] : [])]}
      onSelect={(id) => { if (id === 'done') { setOpen(false); onDone?.(); return } const p = presets.find((x) => x.id === id); setOpen(false); if (p) onPick(p.hours, t(`inbox.later.${p.id}`)) }} />
  )
}

function Detail({ item, onAct, onLater, onReopen, onBack }: { item: InboxItem; onAct: (i: InboxItem, d: Decision) => void; onLater: (i: InboxItem, h: number) => void; onReopen: (i: InboxItem) => void; onBack: () => void }) {
  const t = useT()
  const lang = useLang()
  const who = useWho()
  const people = usePeople()
  const from = who(item.fromId)
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const canReply = useHasMethod('inbox.reply')
  const canLater = useHasMethod('inbox.setLater')
  const st = effectiveState(item)
  const decision = isDecision(item.kind)
  const ref = item.ref
  const refType = ref?.type
  const label = (d: 'approve' | 'reject'): string => (item.kind === 'requisition' || item.kind === 'draft' ? t(`inbox.action.${d}.${item.kind}`) : t(`inbox.action.${d}`))
  useEffect(() => { setReply('') }, [item.id])
  const send = async (): Promise<void> => {
    const body = reply.trim()
    if (!body || sending) return
    setSending(true)
    try { await actions.inbox.reply(item.id, body); setReply(''); toast({ title: t('inbox.toast.reply'), tone: 'success' }) } catch (e) { reportError('inbox', e, () => { void send() }) } finally { setSending(false) }
  }
  return (
    <Card className={css.detailCard ?? ''} padded={false}><article className={css.detail} aria-label={loc(item.title, lang)}>
      <button type="button" className={css.back} onClick={onBack}><IconArrowRight size={14} className={css.backIcon} />{t('inbox.detail.close')}</button>
      <header className={css.dHead}>
        <div className={css.dMeta}>
          <span className={css.kindChip}>{(() => { const I = KIND_ICON[item.kind]; return <I size={12} /> })()}{t(`inbox.kindOne.${item.kind}`)}</span>
          {from && <span className={css.from}><Avatar kind={from.kind} name={loc(from.name, lang)} size={20} />{t('inbox.from', { who: loc(from.name, lang) })}</span>}
          <span className={css.when}>{relativeTime(item.createdAt)}</span>
        </div>
        <h2 className={css.dTitle}>{loc(item.title, lang)}</h2>
        {st === 'open' && item.needsYou ? <StatusChip status="needs-you" label={t('inbox.detail.waiting', { when: relativeTime(item.createdAt) })} /> : <StatusChip status={st === 'later' ? 'paused' : st === 'rejected' ? 'failed' : st === 'open' ? 'queued' : 'done'} label={t(`inbox.state.${st}`)} />}
      </header>
      <p className={css.summary}>{loc(item.summary, lang)}</p>
      <Evidence item={item} />
      {ref && REF_ROUTE[ref.type] && refType && (
        <section className={css.section}>
          <Button
            variant="ghost"
            icon={<IconArrowRight size={14} />}
            onClick={() => {
              const dest = REF_ROUTE[refType]?.(ref.id) ?? ROUTES.home
              onBack()
              openPeek(dest)
            }}
          >
            {t(`inbox.ref.${refType}`)}
          </Button>
        </section>
      )}
      <section className={css.section}>
        <h3 className={css.h3}>{t('inbox.detail.replies')}</h3>
        {item.replies.length === 0 ? <p className={css.muted}>{t('inbox.detail.replyEmpty')}</p> : (
          <ul className={css.replies}>{item.replies.map((r) => { const a = people.find((p) => p.id === r.authorId); return <li key={r.id}>{a && <Avatar kind={a.kind} name={loc(a.name, lang)} size={24} />}<div><span className={css.replyHead}>{a ? loc(a.name, lang) : ''} <span className={css.when}>{relativeTime(r.at)}</span></span><p>{loc(r.body, lang)}</p></div></li>})}</ul>
        )}
        {canReply ? (
          <div className={css.reply}>
            <TextArea rows={2} value={reply} placeholder={t('inbox.detail.replyPlaceholder')} aria-label={t('inbox.action.reply')} data-reply onChange={(e) => { setReply(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } if (e.key === 'Escape') (e.target as HTMLElement).blur() }} />
            <div className={css.replyBar}><span className={css.muted}>{t('inbox.detail.replyHint')}</span><Button size="sm" icon={<IconSend size={14} />} loading={sending} disabled={!reply.trim()} onClick={() => { void send() }}>{t('inbox.detail.send')}</Button></div>
          </div>
        ) : <Notice tone="info">{t('inbox.detail.replyMissing')}</Notice>}
      </section>
      <footer className={css.actions}>
        {st === 'open' || st === 'later' ? (
          <>
            {decision ? <><Button variant="accent" icon={<IconCheck size={14} />} onClick={() => { onAct(item, 'approve') }}>{label('approve')}<Kbd className={css.kbdIn ?? ''}>A</Kbd></Button><Button variant="ghost" icon={<IconClose size={14} />} onClick={() => { onAct(item, 'reject') }}>{label('reject')}<Kbd className={css.kbdIn ?? ''}>R</Kbd></Button></>
              : <Button variant="accent" icon={<IconCheck size={14} />} onClick={() => { onAct(item, 'done') }}>{t('inbox.action.done')}<Kbd className={css.kbdIn ?? ''}>E</Kbd></Button>}
            <span className={css.grow} />
            <LaterMenu disabled={!canLater} onPick={(h) => { onLater(item, h) }} {...(decision ? { onDone: () => { onAct(item, 'done') } } : {})} />
          </>
        ) : <Button icon={<IconRestore size={14} />} onClick={() => { onReopen(item) }}>{t('inbox.action.reopen')}</Button>}
      </footer>
    </article></Card>
  )
}

export function InboxScreen({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const inPeek = useInSidePeek()
  const state = useScreenState()
  const items = useInboxItems()
  const meSpace = useStore((s) => s.currentSpaceId)
  const [search, setSearch] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const undoStack = useRef<{ id: string; prev: Prev }[]>([])
  const tab = (['needs', 'open', 'later', 'done'].includes(query.get('tab') ?? '') ? query.get('tab') : 'needs') as Tab
  const now = Date.now()
  const canLater = useHasMethod('inbox.setLater')
  const selectedId = params['id']
  const forcedEmpty = state === 'empty'
  const visible = useMemo(() => (forcedEmpty ? [] : items), [items, forcedEmpty])
  const counts = useMemo(() => ({ needs: visible.filter((i) => inTab(i, 'needs', now)).length, open: visible.filter((i) => inTab(i, 'open', now)).length, later: visible.filter((i) => inTab(i, 'later', now)).length, done: visible.filter((i) => inTab(i, 'done', now)).length }), [visible, now])
  const q = search.trim().toLowerCase()
  const shown = useMemo(() => visible.filter((i) => inTab(i, tab, now) && (!q || loc(i.title, lang).toLowerCase().includes(q) || loc(i.summary, lang).toLowerCase().includes(q))), [visible, tab, q, lang, now])
  const groups = KIND_ORDER.map((k) => ({ k, rows: shown.filter((i) => i.kind === k) })).filter((g) => g.rows.length > 0)
  const flat = groups.flatMap((g) => g.rows)
  const selected = selectedId ? items.find((i) => i.id === selectedId) : undefined

  const go = useCallback((id: string | undefined) => { navigate(id ? `/inbox/${id}${tab !== 'needs' ? `?tab=${tab}` : ''}` : `/inbox${tab !== 'needs' ? `?tab=${tab}` : ''}`) }, [tab])
  const advance = useCallback((id: string) => {
    const i = flat.findIndex((x) => x.id === id)
    const next = flat[i + 1] ?? flat[i - 1]
    go(next && next.id !== id ? next.id : undefined)
  }, [flat, go])

  const inFlight = useRef(new Set<string>())
  const act = useCallback(async (item: InboxItem, d: Decision): Promise<void> => {
    if (inFlight.current.has(item.id)) return // a held or repeated key must not decide the same item twice
    inFlight.current.add(item.id)
    const prev = snap(item)
    try {
      await actions.inbox.decide(item.id, d)
      undoStack.current.push({ id: item.id, prev })
      advance(item.id)
      const title = loc(item.title, lang)
      toast({ title: tr(`inbox.toast.${d}`, { title }), tone: 'success', durationMs: 8000, action: { label: tr('common.undo'), onClick: () => { void undo() } } })
    } catch (e) { reportError('inbox', e, () => { void act(item, d) }) } finally { setTimeout(() => { inFlight.current.delete(item.id) }, 400) }
  }, [advance, lang])
  const undo = useCallback(async (): Promise<void> => {
    const last = undoStack.current.pop()
    if (!last) { toast({ title: tr('inbox.toast.nothingUndo'), tone: 'info' }); return }
    try { await actions.inboxExt.restore(last.id, last.prev); toast({ title: tr('inbox.toast.restored'), tone: 'info' }); go(last.id) } catch (e) { reportError('inbox', e) }
  }, [go])
  const later = useCallback(async (item: InboxItem, hours: number): Promise<void> => {
    if (!canLater) return
    const prev = snap(item)
    try {
      await actions.inbox.setLater(item.id, hours)
      undoStack.current.push({ id: item.id, prev })
      advance(item.id)
      toast({ title: tr('inbox.toast.later', { when: formatDate(Date.now() + hours * 3600_000, 'datetime') }), tone: 'success', durationMs: 8000, action: { label: tr('common.undo'), onClick: () => { void undo() } } })
    } catch (e) { reportError('inbox', e, () => { void later(item, hours) }) }
  }, [advance, canLater, undo])
  const reopen = useCallback(async (item: InboxItem): Promise<void> => {
    try { await actions.inbox.reopen(item.id); toast({ title: tr('inbox.toast.reopen'), tone: 'info' }) } catch (e) { reportError('inbox', e) }
  }, [])

  // bulk
  const sel = items.filter((i) => checked.includes(i.id))
  const allDecisions = sel.length > 0 && sel.every((i) => DECISION_KINDS.has(i.kind))
  const exitSelect = (): void => { setSelectMode(false); setChecked([]) }
  const bulk = async (d: Decision | 'later', hours = 4): Promise<void> => {
    if (d === 'approve' && sel.length > 1 && !(await confirm({ title: t('inbox.bulk.confirmTitle', { n: sel.length }), body: t('inbox.bulk.confirmBody'), confirmLabel: t('inbox.bulk.approve') }))) return
    const prevs = sel.map((i) => ({ id: i.id, prev: snap(i) }))
    try {
      await Promise.all(sel.map((i) => (d === 'later' ? actions.inbox.setLater(i.id, hours) : actions.inbox.decide(i.id, d))))
      undoStack.current.push(...prevs)
      exitSelect()
      toast({ title: t('inbox.toast.bulk', { n: prevs.length }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void Promise.all(prevs.map((p) => actions.inboxExt.restore(p.id, p.prev))) } } })
    } catch (e) { reportError('inbox', e) }
  }

  // keyboard
  const live = useRef({ flat, selected, act, later, undo, go, selectMode })
  live.current = { flat, selected, act, later, undo, go, selectMode }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || chrome.state.palette || el?.isContentEditable || (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      const { flat: f, selected: sel0, act: a, later: l, undo: u, go: g } = live.current
      const idx = sel0 ? f.findIndex((x) => x.id === sel0.id) : -1
      const k = e.key.toLowerCase()
      if (k === 'j' || k === 'arrowdown') { e.preventDefault(); const n = f[Math.min(idx + 1, f.length - 1)]; if (n) g(n.id) }
      else if (k === 'k' || k === 'arrowup') { e.preventDefault(); const n = f[Math.max(idx - 1, 0)]; if (n) g(n.id) }
      else if (k === 'z') { e.preventDefault(); void u() }
      else if (k === 'x' && sel0) { e.preventDefault(); setSelectMode(true); setChecked((c) => (c.includes(sel0.id) ? c.filter((x) => x !== sel0.id) : [...c, sel0.id])) }
      else if (sel0 && effectiveState(sel0) !== 'done' && ['open', 'later'].includes(effectiveState(sel0))) {
        if (k === 'a' && isDecision(sel0.kind)) { e.preventDefault(); void a(sel0, 'approve') }
        else if (k === 'r' && isDecision(sel0.kind)) { e.preventDefault(); void a(sel0, 'reject') }
        else if (k === 'e') { e.preventDefault(); void a(sel0, 'done') }
        else if (k === 'h') { e.preventDefault(); void l(sel0, laterPresets()[0]?.hours ?? 1) }
        else if (k === 'enter') { e.preventDefault(); document.querySelector<HTMLTextAreaElement>('[data-reply]')?.focus() }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])
  useEffect(() => { if (selectedId) document.querySelector(`[data-item="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' }) }, [selectedId])
  useEffect(() => { exitSelect() }, [tab, meSpace])

  const tabs: TabItem<Tab>[] = [{ value: 'needs', label: t('inbox.tab.needs'), count: counts.needs }, { value: 'open', label: t('inbox.tab.open'), count: counts.open }, { value: 'later', label: t('inbox.tab.later'), count: counts.later }, { value: 'done', label: t('inbox.tab.done'), count: counts.done }]
  const emptyFor = (): JSX.Element => {
    if (q) return <EmptyState compact icon={<IconInbox size={20} />} title={t('inbox.empty.filtered')} body={t('inbox.empty.filteredBody')} primary={<Button onClick={() => { setSearch('') }}>{t('inbox.clear')}</Button>} />
    if (visible.length === 0) return <EmptyState icon={<IconInbox size={20} />} title={t('inbox.empty.first')} body={t('inbox.empty.firstBody')} />
    if (tab === 'needs') return <EmptyState icon={<IconCheckCircle size={20} />} title={t('inbox.empty.title')} body={t('inbox.empty.body')} secondary={counts.done > 0 ? <Button variant="ghost" onClick={() => { setQuery('tab', 'done') }}>{t('inbox.empty.viewDone')}</Button> : undefined} />
    return <EmptyState compact icon={<IconInbox size={20} />} title={t(`inbox.empty.${tab}`)} body={t(`inbox.empty.${tab}Body`)} />
  }
  const mode = selectedId ? 'detail' : 'list'
  if (inPeek && selected) {
    return (
      <div style={{ padding: '16px 20px 24px' }}>
        <Detail
          item={selected}
          onAct={(i, d) => { void act(i, d) }}
          onLater={(i, h) => { void later(i, h) }}
          onReopen={(i) => { void reopen(i) }}
          onBack={() => { if (!inPeek) go(undefined) }}
        />
      </div>
    )
  }
  return (
    <Page title={t('inbox.title')} width="wide" subtitle={counts.needs > 0 ? t('inbox.subtitle', { n: counts.needs }) : t('inbox.subtitleClear')}
      tabs={<Tabs items={tabs} value={tab} onChange={(v) => { setQuery('tab', v === 'needs' ? null : v); if (selectedId) navigate(`/inbox${v === 'needs' ? '' : `?tab=${v}`}`) }} label={t('inbox.tabs')} />}>
      <StateGate isEmpty={false} empty={emptyFor()} skeleton={<SkeletonRows rows={7} avatar label={t('common.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('inbox.perm.who')}>
        <div className={css.split} data-mode={mode}>
          <section className={css.listCol} aria-label={t(`inbox.tab.${tab}`)}>
            <Card className={css.listCard ?? ''} padded={false}>
            <FilterBar search={{ value: search, onChange: setSearch, placeholder: t('inbox.search') }} primary={<Button size="sm" variant={selectMode ? 'secondary' : 'ghost'} onClick={() => { if (selectMode) exitSelect(); else setSelectMode(true) }}>{selectMode ? t('inbox.selectCancel') : t('inbox.select')}</Button>} />
            {selectMode && (
              <div className={css.bulk} role="toolbar" aria-label={t('inbox.selected', { n: checked.length })}>
                <Checkbox checked={checked.length > 0 && checked.length === flat.length} onChange={() => { setChecked(checked.length === flat.length ? [] : flat.map((x) => x.id)) }} hideLabel label={t('inbox.bulk.selectAll')} />
                <span className={css.bulkCount}>{t('inbox.selected', { n: checked.length })}</span>
                <span className={css.grow} />
                <Tooltip label={t('inbox.bulk.approveOnly')} disabled={allDecisions || checked.length === 0}><span><Button size="sm" variant="accent" disabled={!allDecisions} onClick={() => { void bulk('approve') }}>{t('inbox.bulk.approve')}</Button></span></Tooltip>
                <LaterMenu size="sm" side="bottom" disabled={checked.length === 0 || !canLater} onPick={(h) => { void bulk('later', h) }} onDone={() => { void bulk('done') }} />
              </div>
            )}
            {flat.length === 0 ? emptyFor() : (
              <div className={css.list}>
                {groups.map((g) => {
                  const I = KIND_ICON[g.k]
                  return (
                    <section key={g.k} className={css.group}>
                      <h2 className={css.groupHead}><I size={14} />{t(`inbox.kind.${g.k}`)}<span className={css.count}>{g.rows.length}</span></h2>
                      <div className={css.rows}>{g.rows.map((i) => <Row key={i.id} item={i} now={now} selected={i.id === selectedId} active={false} selectMode={selectMode} checked={checked.includes(i.id)} onToggle={() => { setChecked((c) => (c.includes(i.id) ? c.filter((x) => x !== i.id) : [...c, i.id])) }} />)}</div>
                    </section>
                  )
                })}
              </div>
            )}
            <p className={css.keys} aria-label={t('inbox.keys.label')}>
              <span><Kbd>J</Kbd><Kbd>K</Kbd> {t('inbox.keys.move')}</span><span><Kbd>A</Kbd> {t('inbox.keys.approve')}</span><span><Kbd>R</Kbd> {t('inbox.keys.reject')}</span><span><Kbd>E</Kbd> {t('inbox.keys.done')}</span><span><Kbd>H</Kbd> {t('inbox.keys.later')}</span><span><Kbd>Z</Kbd> {t('inbox.keys.undo')}</span>
            </p>
            </Card>
          </section>
          <section className={css.detailCol}>
            {selected ? <Detail item={selected} onAct={(i, d) => { void act(i, d) }} onLater={(i, h) => { void later(i, h) }} onReopen={(i) => { void reopen(i) }} onBack={() => { go(undefined) }} />
              : selectedId ? <EmptyState icon={<IconInbox size={20} />} title={t('inbox.detail.notFound')} body={t('inbox.detail.notFoundBody')} primary={<Button onClick={() => { go(undefined) }}>{t('inbox.detail.close')}</Button>} />
                : <EmptyState compact icon={<IconInbox size={20} />} title={t('inbox.detail.select')} body={t('inbox.detail.selectBody')} />}
          </section>
        </div>
      </StateGate>
    </Page>
  )
}

export type { Person }
void isRemoteError
