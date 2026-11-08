/** Centered account identity, lifetime totals, and the token activity heatmap. */
import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Button, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { AccountKey } from './locales.ts'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import { AccountAvatar } from './AccountAvatar.tsx'
import { lifetimeStats, type UsageReport } from './usage-view.ts'
import dialogCss from './SignInDialog.module.css'
import css from './ProfileHome.module.css'

const LEVELS = [
  'var(--dsw-alias-bg-skeleton)',
  'var(--dsw-static-cantilune-200)',
  'var(--dsw-static-cantilune-300)',
  'var(--dsw-static-cantilune-400)',
  'var(--dsw-static-cantilune-500)',
  'var(--dsw-static-cantilune-600)',
]
const DAY = 86_400_000
const WEEKS = 53
const FRAME = 240
type Heat = 'day' | 'week' | 'total'
interface Tip { label: string; tokens: string }

/** @param props - profile, picture, and the usage report loader. @returns the account home. */
export function ProfileHome({ loadUsage, name, contact, avatar, avatarFailed, updateProfile, t }: {
  loadUsage: () => Promise<UsageReport>
  name: string | null
  contact: string | null
  avatar: AccountAvatarSnapshot | undefined
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  /** Local Cantilune name and picture. Undefined leaves that field unchanged. */
  updateProfile?: (change: { name?: string | null; avatar?: string | null }) => Promise<void>
  t: (key: AccountKey) => string
}) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [heat, setHeat] = useState<Heat>('day')
  const [tip, setTip] = useState<Tip | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name ?? '')
  const [crop, setCrop] = useState<string | null>(null)
  useEffect(() => { setDraft(name ?? '') }, [name])
  useEffect(() => {
    let current = true
    void loadUsage().then((value) => { if (current) setReport(value) }, () => {
      if (current) setReport({ points: [], calls: [], messages: [] })
    })
    return () => { current = false }
  }, [loadUsage])
  const stats = lifetimeStats(report?.days ?? [], report?.longestTaskMs ?? 0, Date.now())
  const at = contact?.indexOf('@') ?? -1
  const handle = contact === null || contact === '' ? '' : at === -1 ? contact : `@${contact.slice(0, at)}`
  const saveName = () => {
    setEditing(false)
    const next = draft.trim()
    if (updateProfile === undefined || next === '' || next === name) return
    void updateProfile({ name: next })
  }
  const saveAvatar = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file === undefined || updateProfile === undefined) return
    const reader = new FileReader()
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      if (url.startsWith('data:image/')) setCrop(url)
    }
    reader.readAsDataURL(file)
  }
  return <div className={css.home}>
    <div className={css.identity}>
      <label className={css.avatarButton}>
        <span className={css.avatar} data-avatar-status={avatar?.status}>
          <AccountAvatar avatar={avatar} avatarFailed={avatarFailed} />
        </span>
        <span className={css.avatarMark} aria-hidden="true">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
            <path d="M9.2 3.2l3.6 3.6M2.5 13.5l1-3.2L11 3.8a1.2 1.2 0 0 1 1.7 0l.5.5a1.2 1.2 0 0 1 0 1.7l-7.5 7.5-3.2 1z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
        </span>
        <input className={css.file} type="file" accept="image/*" aria-label={t('usageEditAvatar')} onChange={saveAvatar} />
      </label>
      {editing
        ? <input className={css.nameInput} aria-label={t('usageEditName')} value={draft} autoFocus
          onChange={(event) => { setDraft(event.target.value) }}
          onBlur={saveName}
          onKeyDown={(event) => { if (event.key === 'Enter') saveName(); if (event.key === 'Escape') { setDraft(name ?? ''); setEditing(false) } }} />
        : <button type="button" className={css.name} onClick={() => { setEditing(true) }}>{name || t('signedIn')}</button>}
      {handle !== '' && <span className={css.handle}>{handle}</span>}
    </div>
    <div className={css.stats}>
      <Stat value={compact(stats.total, t)} label={t('usageStatTotal')} />
      <Stat value={compact(stats.peak, t)} label={t('usageStatPeak')} />
      <Stat value={duration(stats.longestTaskMs, t)} label={t('usageStatLongest')} />
      <Stat value={`${stats.longest}${t('usageDayUnit')}`} label={t('usageStatBestStreak')} />
      <Stat value={`${stats.current}${t('usageDayUnit')}`} label={t('usageStatStreak')} />
    </div>
    <div className={css.heatHead}>
      <h2 className={css.heatTitle}>{t('usageHeatTitle')}</h2>
      <div className={css.heatModes}>
        {(['day', 'week', 'total'] as const).map(mode => <button key={mode} type="button" aria-pressed={heat === mode} onClick={() => { setHeat(mode); setTip(null) }}>
          {t(mode === 'day' ? 'usageHeatDaily' : mode === 'week' ? 'usageHeatWeekly' : 'usageHeatCumulative')}
        </button>)}
      </div>
    </div>
    <Heatmap mode={heat} days={report?.days ?? []} tip={tip} setTip={setTip} t={t} now={Date.now()} />
    {crop !== null && updateProfile !== undefined && <AvatarCrop src={crop} t={t} onCancel={() => { setCrop(null) }}
      onConfirm={(url) => { setCrop(null); void updateProfile({ avatar: url }) }} />}
  </div>
}

function Stat({ value, label }: { value: string; label: string }) {
  return <div className={css.stat}><span className={css.statValue}>{value}</span><span className={css.statLabel}>{label}</span></div>
}

interface HeatCell { time: number; value: number; tokens: number; label: string }
interface HeatColumn { time: number; month: string; cells: HeatCell[] }

function Heatmap({ mode, days, tip, setTip, t, now }: {
  mode: Heat
  days: readonly { time: number; tokens: number }[]
  tip: Tip | null
  setTip: (tip: Tip | null) => void
  t: (key: AccountKey) => string
  now: number
}) {
  const columns = heatColumns(days, mode, now, t)
  const max = Math.max(1, ...columns.flatMap(column => column.cells.map(cell => cell.value)))
  const show = (cell: HeatCell) => { setTip({ label: cell.label, tokens: `${compact(cell.tokens, t)}${t('usageHeatTokens')}` }) }
  return <div className={css.heat}>
    {tip !== null && <div className={css.tip} role="status">{tip.label}<br />{tip.tokens}</div>}
    <div className={css.plot} onMouseLeave={() => { setTip(null) }}>
      <div className={css.grid}>
        {columns.map(column => <div key={column.time} className={css.column}>
          {column.cells.map(cell => <button key={cell.time} type="button" className={css.cell} style={{ background: LEVELS[level(cell.value, max)] }}
            onMouseEnter={() => { show(cell) }}
            onFocus={() => { show(cell) }}
            onBlur={() => { setTip(null) }} />)}
        </div>)}
      </div>
      <div className={css.months}>
        {columns.map(column => <div key={column.time} className={css.month}>{column.month !== '' && <span>{column.month}</span>}</div>)}
      </div>
    </div>
  </div>
}

function heatColumns(
  days: readonly { time: number; tokens: number }[], mode: Heat, now: number, t: (key: AccountKey) => string,
): HeatColumn[] {
  const byDay = new Map(days.map(day => [day.time, day.tokens]))
  const today = new Date(now)
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const weekEnd = end.getTime() - ((end.getDay() + 6) % 7) * DAY
  const drafts: { time: number; days: { time: number; tokens: number }[]; weekTokens: number; running: number }[] = []
  let running = 0
  for (let week = WEEKS - 1; week >= 0; week -= 1) {
    const start = weekEnd - week * 7 * DAY
    const weekDays = []
    let weekTokens = 0
    for (let day = 0; day < 7; day += 1) {
      const time = start + day * DAY
      const tokens = byDay.get(time) ?? 0
      weekTokens += tokens
      running += tokens
      weekDays.push({ time, tokens })
    }
    drafts.push({ time: start, days: weekDays, weekTokens, running })
  }
  const peak = Math.max(1, ...drafts.map(draft => mode === 'total' ? draft.running : draft.weekTokens))
  let previousMonth = ''
  return drafts.map((draft) => {
    const month = monthLabel(draft.time, t)
    const shown = month === previousMonth ? '' : month
    previousMonth = month
    const amount = mode === 'day' ? 0 : mode === 'week' ? draft.weekTokens : draft.running
    const height = mode === 'day' || amount <= 0 ? 0 : Math.min(7, Math.max(1, Math.ceil(amount / peak * 7)))
    const cells = draft.days.map((day, index) => {
      if (mode === 'day') return { time: day.time, value: day.tokens, tokens: day.tokens, label: labelFor(day.time, mode, t) }
      const filled = 6 - index < height
      return { time: day.time, value: filled ? amount : 0, tokens: amount, label: labelFor(draft.time, mode, t) }
    })
    return { time: draft.time, month: shown, cells }
  })
}

function labelFor(time: number, mode: Heat, t: (key: AccountKey) => string): string {
  const text = new Date(time).toLocaleDateString(dateLocale(t), { year: 'numeric', month: 'long', day: 'numeric' })
  if (mode === 'day') return text
  return (mode === 'total' ? t('usageHeatUntil') : t('usageHeatWeek')).replace('{date}', text)
}

function monthLabel(time: number, t: (key: AccountKey) => string): string {
  return new Date(time).toLocaleDateString(dateLocale(t), { month: 'short' })
}

function dateLocale(t: (key: AccountKey) => string): string | undefined {
  return t('usageDayUnit').includes('天') ? 'zh-CN' : undefined
}

function level(value: number, max: number): number {
  if (value <= 0) return 0
  return Math.min(5, Math.max(1, Math.ceil(value / max * 5)))
}

function compact(value: number, t: (key: AccountKey) => string): string {
  const zh = t('usageDayUnit').includes('天')
  const units = zh ? [[1e8, '亿'], [1e4, '万']] as const : [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const
  for (const [scale, suffix] of units) {
    if (value >= scale) {
      const shown = value / scale
      const digits = shown >= 100 ? 0 : 1
      return `${shown.toFixed(digits)}${suffix}`
    }
  }
  return value.toLocaleString()
}

function duration(ms: number, t: (key: AccountKey) => string): string {
  if (ms < 3_600_000) return `${ms <= 0 ? 0 : Math.max(1, Math.round(ms / 60_000))}${t('usageMinuteUnit')}`
  return `${Math.round(ms / 3_600_000)}${t('usageHourUnit')}`
}

function AvatarCrop({ src, onConfirm, onCancel, t }: {
  src: string
  onConfirm: (url: string) => void
  onCancel: () => void
  t: (key: AccountKey) => string
}) {
  const imageRef = useRef<HTMLImageElement>(null)
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (start === null || size === null) return
    setOffset(clampOffset(size.w, size.h, zoom, { x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y }))
  }
  const confirm = () => {
    const url = cropDataUrl(imageRef.current as HTMLImageElement, zoom, offset)
    if (url.startsWith('data:image/')) onConfirm(url)
  }
  const scale = size === null ? 1 : Math.max(FRAME / size.w, FRAME / size.h) * zoom
  return <Modal open headless title={t('usageCropTitle')} onClose={onCancel} className={css.cropDialog ?? ''}>
    <div className={dialogCss.content}>
      <div className={dialogCss.header}>
        <h2 className={dialogCss.title}>{t('usageCropTitle')}</h2>
      </div>
      <div className={css.cropFrame}
        onPointerDown={(event) => { drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y } }}
        onPointerMove={move}
        onPointerUp={() => { drag.current = null }}
        onPointerCancel={() => { drag.current = null }}>
        <img ref={imageRef} src={src} alt="" draggable={false}
          onLoad={(event) => {
            const width = event.currentTarget.naturalWidth
            const height = event.currentTarget.naturalHeight
            if (width < 1 || height < 1) return
            setSize({ w: width, h: height })
          }}
          style={size === null ? undefined : { width: size.w * scale, height: size.h * scale, transform: `translate(${offset.x}px, ${offset.y}px)` }} />
      </div>
      <label className={css.zoom}>{t('usageCropZoom')}
        <input type="range" min={1} max={3} step={0.05} value={zoom} aria-label={t('usageCropZoom')}
          onChange={(event) => {
            const next = Number(event.target.value)
            setZoom(next)
            setOffset(current => size === null ? current : clampOffset(size.w, size.h, next, current))
          }} />
      </label>
    </div>
    <div className={dialogCss.actions}>
      <Button variant="outline" className={dialogCss.secondaryButton} onClick={onCancel}>{t('cancel')}</Button>
      <Button variant="primary" className={dialogCss.primaryButton} disabled={size === null} onClick={confirm}>{t('usageCropConfirm')}</Button>
    </div>
  </Modal>
}

function clampOffset(width: number, height: number, zoom: number, offset: { x: number; y: number }): { x: number; y: number } {
  const scale = Math.max(FRAME / width, FRAME / height) * zoom
  const maxX = Math.max(0, (width * scale - FRAME) / 2)
  const maxY = Math.max(0, (height * scale - FRAME) / 2)
  return { x: Math.min(maxX, Math.max(-maxX, offset.x)), y: Math.min(maxY, Math.max(-maxY, offset.y)) }
}

function cropDataUrl(image: HTMLImageElement, zoom: number, offset: { x: number; y: number }): string {
  if (image.naturalWidth < 1 || image.naturalHeight < 1) return ''
  const canvas = document.createElement('canvas')
  canvas.width = 192
  canvas.height = 192
  const context = canvas.getContext('2d')
  if (context === null) return ''
  const scale = Math.max(FRAME / image.naturalWidth, FRAME / image.naturalHeight) * zoom
  const width = image.naturalWidth * scale
  const height = image.naturalHeight * scale
  const ratio = 192 / FRAME
  context.drawImage(
    image, ((FRAME - width) / 2 + offset.x) * ratio, ((FRAME - height) / 2 + offset.y) * ratio, width * ratio, height * ratio,
  )
  const full = canvas.toDataURL('image/jpeg', 0.82)
  return full.length > 180_000 ? canvas.toDataURL('image/jpeg', 0.5) : full
}
