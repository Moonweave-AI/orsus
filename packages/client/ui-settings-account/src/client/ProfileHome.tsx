/** Centered account identity, lifetime totals, and the token activity heatmap. */
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Avatar, Button, IconEditOutlineRegular, Modal, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountAuthProvider, AccountCoordinationProbeResult, AccountCoordinationServerView, SetCoordinationServerInput } from '@moonweaveai/orsus-account/types'
import type { AccountKey } from './locales.ts'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import { AccountAvatar } from './AccountAvatar.tsx'
import { PLOT, activityTotals, activityWeeks, axisTicks, axisTop, lifetimeStats, plotX, plotY, type UsageReport } from './usage-view.ts'
import { useUsage } from './use-usage.ts'
import dialogCss from './SignInDialog.module.css'
import css from './ProfileHome.module.css'

const WEEKS = 53
const FRAME = 240
type Heat = 'day' | 'week' | 'total'
interface Tip { label: string; tokens: string }

/** Optional Space member identity displayed in Account settings. */
export interface SpaceMemberProfile {
  /** Member display name. */
  readonly name: string
  /** Member email address. */
  readonly email: string
  /** Whether the email address is verified. */
  readonly verified?: boolean
  /** Localized Space role label (for example Owner, Admin, Member). */
  readonly role: string
  /** Update the member's display name. */
  readonly onRename?: (name: string) => void
  /** Sign out of the current device. */
  readonly onSignOut?: () => void
}

/**
 * Space member profile card showing avatar, editable display name, verified email, role badge, and sign-out action.
 * @param props - Space member identity and localized copy.
 * @returns Space member profile card.
 */
export function SpaceMemberProfileCard({ member, t }: {
  readonly member: SpaceMemberProfile
  readonly t: (key: AccountKey) => string
}) {
  const [draft, setDraft] = useState(member.name)
  useEffect(() => { setDraft(member.name) }, [member.name])
  const commit = () => {
    const next = draft.trim()
    if (member.onRename === undefined || next === '' || next === member.name) return
    member.onRename(next)
  }
  return <div className={css.spaceCard}>
    <div className={css.spaceHeader}>
      <Avatar kind="human" name={member.name} size={40} />
      <div className={css.spaceMeta}>
        <span className={css.spaceName}>{member.name}</span>
        <span className={css.spaceEmail}>{member.email}</span>
      </div>
    </div>
    <div className={css.spaceGroup}>
      <h3 className={css.spaceGroupTitle}>{t('profileGroup')}</h3>
      <div className={css.spaceRows}>
        <div className={css.spaceRow}>
          <div className={css.spaceRowCopy}>
            <span className={css.spaceRowLabel}>{t('displayName')}</span>
            <span className={css.spaceRowDesc}>{t('displayNameDesc')}</span>
          </div>
          {member.onRename === undefined
            ? <span className={css.spaceValue}>{member.name}</span>
            : (
              <input
                type="text"
                className={css.spaceInput}
                aria-label={t('displayName')}
                maxLength={40}
                value={draft}
                onChange={(event) => { setDraft(event.target.value) }}
                onBlur={commit}
                onKeyDown={(event) => { if (event.key === 'Enter') commit() }}
              />
            )}
        </div>
        <div className={css.spaceRow}>
          <div className={css.spaceRowCopy}>
            <span className={css.spaceRowLabel}>{t('email')}</span>
            <span className={css.spaceRowDesc}>{t('emailDesc')}</span>
          </div>
          <div className={css.spaceRowControl}>
            <span className={css.spaceValue}>{member.email}</span>
            {member.verified === true && <kit.Badge v="success">{t('verified')}</kit.Badge>}
          </div>
        </div>
        <div className={css.spaceRow}>
          <div className={css.spaceRowCopy}>
            <span className={css.spaceRowLabel}>{t('spaceRole')}</span>
            <span className={css.spaceRowDesc}>{t('spaceRoleDesc')}</span>
          </div>
          <kit.Badge>{member.role}</kit.Badge>
        </div>
      </div>
    </div>
    {member.onSignOut !== undefined && <div className={css.spaceGroup}>
      <h3 className={css.spaceGroupTitle}>{t('signInGroup')}</h3>
      <div className={css.spaceRows}>
        <div className={css.spaceRow}>
          <div className={css.spaceRowCopy}>
            <span className={css.spaceRowLabel}>{t('signOut')}</span>
            <span className={css.spaceRowDesc}>{t('signOutRowDescription')}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={member.onSignOut}>{t('signOut')}</Button>
        </div>
      </div>
    </div>}
  </div>
}

/** @param props - profile, picture, optional Space member card, and the usage report loader. @returns the account home. */
export function ProfileHome({
  loadUsage, name, contact, handle: profileHandle, providers, avatar, avatarFailed, updateProfile, spaceMember,
  onSwitchAccount, onSignOut, actionBusy = false, coordination, setCoordinationServer, probeCoordinationServer, t,
}: {
  loadUsage: () => Promise<UsageReport>
  name: string | null
  contact: string | null
  /** Optional explicit account handle (such as GitHub login). */
  handle?: string | null
  /** Optional linked authentication providers to display as badges. */
  providers?: readonly AccountAuthProvider[]
  avatar: AccountAvatarSnapshot | undefined
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  /** Local Orsus name and picture. Undefined leaves that field unchanged. */
  updateProfile?: (change: { name?: string | null; avatar?: string | null }) => Promise<void>
  /** Optional Space member identity card rendered above usage stats. */
  spaceMember?: SpaceMemberProfile
  /** Optional top-right switch-account action rendered inside the unified account card. */
  onSwitchAccount?: () => void
  /** Optional top-right sign-out action rendered inside the unified account card. */
  onSignOut?: () => void
  /** Disable account actions while a sign-out check is pending. */
  actionBusy?: boolean
  /** Active Coordination Hub server view shown in the unified account card. */
  coordination?: AccountCoordinationServerView | undefined
  /** Persist Coordination Hub mode and optional custom origin. */
  setCoordinationServer?: (input: SetCoordinationServerInput) => Promise<void>
  /** Probe Coordination Hub server connectivity. */
  probeCoordinationServer?: (origin?: string) => Promise<AccountCoordinationProbeResult>
  t: (key: AccountKey) => string
}) {
  const { report, reading, failed: usageFailed, retry } = useUsage(loadUsage)
  const [saved, setSaved] = useState<'name' | 'failed'>()
  const [heat, setHeat] = useState<Heat>('day')
  const [tip, setTip] = useState<Tip | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name ?? '')
  const [crop, setCrop] = useState<string | null>(null)
  const [coordOpen, setCoordOpen] = useState(false)
  const [coordMode, setCoordMode] = useState<'official' | 'self-hosted'>(coordination?.mode ?? 'official')
  const [coordCustomOrigin, setCoordCustomOrigin] = useState(coordination?.customOrigin ?? '')
  const [coordBusy, setCoordBusy] = useState(false)
  const [coordProbe, setCoordProbe] = useState<AccountCoordinationProbeResult | null>(null)
  const [coordNotice, setCoordNotice] = useState<{ kind: 'ok' | 'error'; key: AccountKey } | null>(null)
  useEffect(() => { setDraft(name ?? '') }, [name])
  useEffect(() => {
    if (coordination === undefined) return
    setCoordMode(coordination.mode)
    setCoordCustomOrigin(coordination.customOrigin)
  }, [coordination?.mode, coordination?.customOrigin])
  const runCoordProbe = async () => {
    if (probeCoordinationServer === undefined) return
    const target = coordMode === 'self-hosted' ? coordCustomOrigin.trim() : coordination?.officialOrigin
    if (coordMode === 'self-hosted' && (target === undefined || target === '')) {
      setCoordNotice({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setCoordBusy(true)
    setCoordNotice(null)
    try {
      const result = await probeCoordinationServer(target)
      setCoordProbe(result)
      if (!result.ok) setCoordNotice({ kind: 'error', key: 'coordServerUnreachable' })
    } catch {
      setCoordProbe({ ok: false, origin: target ?? effectiveOrigin, error: 'Unreachable' })
      setCoordNotice({ kind: 'error', key: 'coordServerUnreachable' })
    } finally {
      setCoordBusy(false)
    }
  }
  const runCoordSave = async () => {
    if (setCoordinationServer === undefined) return
    const trimmed = coordCustomOrigin.trim()
    if (coordMode === 'self-hosted' && !/^https?:\/\/[^/\s]+$/iu.test(trimmed)) {
      setCoordNotice({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setCoordBusy(true)
    setCoordNotice(null)
    try {
      await setCoordinationServer({ mode: coordMode, ...(trimmed === '' ? {} : { customOrigin: trimmed }) })
      setCoordNotice({ kind: 'ok', key: 'coordServerSaved' })
    } catch {
      setCoordNotice({ kind: 'error', key: 'coordServerSaveFailed' })
    } finally {
      setCoordBusy(false)
    }
  }
  const save = (change: { name?: string; avatar?: string }) => {
    setSaved(undefined)
    void updateProfile?.(change).then(
      () => { if (change.name !== undefined) setSaved('name') },
      () => { setSaved('failed') },
    )
  }
  const stats = lifetimeStats(report?.days ?? [], report?.longestTaskMs ?? 0, Date.now())
  const at = contact?.indexOf('@') ?? -1
  const cleanHandle = profileHandle?.trim().replace(/^@+/u, '') ?? ''
  const handle = cleanHandle !== ''
    ? `@${cleanHandle}`
    : contact === null || contact === '' ? '' : at === -1 ? contact : `@${contact.slice(0, at)}`
  const providerLabel = (provider: AccountAuthProvider): string =>
    provider === 'github' ? t('providerNameGitHub')
      : provider === 'google' ? t('providerNameGoogle')
        : provider === 'apple' ? t('providerBadgeApple')
          : t('providerBadgeEmail')
  const saveName = () => {
    setEditing(false)
    const next = draft.trim()
    if (updateProfile === undefined || next === '' || next === name) {
      setDraft(name ?? '')
      return
    }
    save({ name: next })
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
  const showCoord = coordination !== undefined || setCoordinationServer !== undefined || probeCoordinationServer !== undefined
  const effectiveOrigin = coordination?.effectiveOrigin ?? 'https://auth.moonweaveai.org'
  const secondaryEmail = contact !== null && contact !== '' && contact !== handle ? contact : ''
  return <div className={css.home}>
    {spaceMember !== undefined && <SpaceMemberProfileCard member={spaceMember} t={t} />}
    <div className={css.accountCard}>
      <div className={css.accountCardTop}>
        <div className={css.accountLead}>
          <label className={css.avatarButton}>
            <span className={css.avatar} data-avatar-status={avatar?.status}>
              <AccountAvatar avatar={avatar} avatarFailed={avatarFailed} />
            </span>
            <span className={css.avatarMark} aria-hidden="true">
              <IconEditOutlineRegular size={12} />
            </span>
            <input className={css.file} type="file" accept="image/*" aria-label={t('usageEditAvatar')} onChange={saveAvatar} />
          </label>
          <div className={css.accountMeta}>
            {editing
              ? <input className={css.nameInput} aria-label={t('usageEditName')} value={draft} autoFocus
                onChange={(event) => { setDraft(event.target.value) }}
                onBlur={saveName}
                onKeyDown={(event) => { if (event.key === 'Enter') saveName(); if (event.key === 'Escape') { setDraft(name ?? ''); setEditing(false) } }} />
              : <button type="button" className={css.name} onClick={() => { setEditing(true) }}>{name || t('signedIn')}</button>}
            <div className={css.accountSubline}>
              {handle !== '' && <span className={css.handle}>{handle}</span>}
              {secondaryEmail !== '' && <span className={css.emailText}>{secondaryEmail}</span>}
            </div>
            {providers !== undefined && providers.length > 0 && (
              <div className={css.providerBadges}>
                {providers.map(provider => <kit.Badge key={provider}>{providerLabel(provider)}</kit.Badge>)}
              </div>
            )}
            {saved === 'name' && <span role="status" className={css.handle}>{t('nameUpdated')}</span>}
            {saved === 'failed' && <span role="alert" className={css.handle}>{t('profileSaveFailed')}</span>}
          </div>
        </div>
        {(onSwitchAccount !== undefined || onSignOut !== undefined) && (
          <div className={css.accountActions}>
            {onSwitchAccount !== undefined && (
              <Button variant="secondary" size="sm" disabled={actionBusy} onClick={onSwitchAccount}>
                {t('switchAccount')}
              </Button>
            )}
            {onSignOut !== undefined && (
              <Button variant="secondary" size="sm" disabled={actionBusy} onClick={onSignOut}>
                {t('signOut')}
              </Button>
            )}
          </div>
        )}
      </div>
      {showCoord && (
        <div className={css.coordFooter}>
          <div className={css.coordSummaryRow}>
            <span className={css.coordSummaryText}>
              {t('coordServerToggle').replace('{origin}', effectiveOrigin)}
            </span>
            <div className={css.coordSummaryActions}>
              <kit.Badge>{t(coordination?.mode === 'self-hosted' ? 'coordServerModeSelfHosted' : 'coordServerModeOfficial')}</kit.Badge>
              {coordProbe !== null && (
                <kit.Badge v={coordProbe.ok ? 'success' : 'danger'}>
                  {t(coordProbe.ok ? 'coordServerReachable' : 'coordServerUnreachable')}
                </kit.Badge>
              )}
              {(setCoordinationServer !== undefined || probeCoordinationServer !== undefined) && (
                <Button size="xs" variant="ghost" type="button" aria-expanded={coordOpen}
                  onClick={() => { setCoordOpen(open => !open); setCoordNotice(null) }}>
                  {t(coordOpen ? 'coordServerCollapse' : 'coordServerConfigure')}
                </Button>
              )}
            </div>
          </div>
          {coordOpen && (
            <div className={css.coordDrawer}>
              <div className={css.coordModes} role="group" aria-label={t('coordServerTitle')}>
                <Button size="sm" type="button" variant={coordMode === 'official' ? 'secondary' : 'ghost'}
                  aria-pressed={coordMode === 'official'} disabled={coordBusy}
                  onClick={() => { setCoordMode('official'); setCoordProbe(null); setCoordNotice(null) }}>
                  {t('coordServerModeOfficial')}
                </Button>
                <Button size="sm" type="button" variant={coordMode === 'self-hosted' ? 'secondary' : 'ghost'}
                  aria-pressed={coordMode === 'self-hosted'} disabled={coordBusy}
                  onClick={() => { setCoordMode('self-hosted'); setCoordProbe(null); setCoordNotice(null) }}>
                  {t('coordServerModeSelfHosted')}
                </Button>
              </div>
              {coordMode === 'self-hosted' && (
                <input
                  type="url"
                  className={css.coordInput}
                  aria-label={t('coordServerUrlLabel')}
                  value={coordCustomOrigin}
                  disabled={coordBusy}
                  placeholder={t('coordServerUrlPlaceholder')}
                  onChange={(event) => { setCoordCustomOrigin(event.target.value); setCoordProbe(null); setCoordNotice(null) }}
                />
              )}
              <div className={css.coordDrawerActions}>
                {probeCoordinationServer !== undefined && (
                  <Button size="sm" variant="secondary" type="button" disabled={coordBusy} onClick={() => { void runCoordProbe() }}>
                    {t(coordBusy ? 'coordServerTesting' : 'coordServerTest')}
                  </Button>
                )}
                {setCoordinationServer !== undefined && (
                  <Button size="sm" variant="primary" type="button" disabled={coordBusy} onClick={() => { void runCoordSave() }}>
                    {t('coordServerSave')}
                  </Button>
                )}
                {coordNotice !== null && (
                  <span className={coordNotice.kind === 'ok' ? css.coordOk : css.coordErr} role="status">
                    {t(coordNotice.key)}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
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
        {(['day', 'week', 'total'] as const).map(mode => <Button key={mode} size="xs" aria-pressed={heat === mode} onClick={() => { setHeat(mode); setTip(null) }}>
          {t(mode === 'day' ? 'usageHeatDaily' : mode === 'week' ? 'usageHeatWeekly' : 'usageHeatCumulative')}
        </Button>)}
      </div>
    </div>
    {usageFailed ? <p role="alert">{t('usageActivityFailed')} <Button variant="secondary" size="sm" onClick={retry}>{t('usageRetry')}</Button></p>
      : <div aria-busy={report === null || reading}>
        {heat === 'day' ? <Heatmap days={report?.days ?? []} tip={tip} setTip={setTip} t={t} now={Date.now()} />
          : heat === 'week' ? <WeeklyActivity report={report} t={t} />
            : <CumulativeActivity report={report} t={t} />}
      </div>}
    {crop !== null && updateProfile !== undefined && <AvatarCrop src={crop} t={t} onCancel={() => { setCrop(null) }}
      onConfirm={(url) => { setCrop(null); save({ avatar: url }) }} />}
  </div>
}

function Stat({ value, label }: { value: string; label: string }) {
  return <div className={css.stat}><span className={css.statValue}>{value}</span><span className={css.statLabel}>{label}</span></div>
}

interface HeatCell { time: number; value: number; tokens: number; label: string }
interface HeatColumn { time: number; month: string; cells: HeatCell[] }
type WeekStartDay = 'monday' | 'sunday'

const HEAT_LEVELS = [0, 1, 2, 3, 4, 5] as const

function readDocumentWeekStart(): WeekStartDay {
  if (typeof document === 'undefined') return 'monday'
  return document.documentElement.dataset.weekStart === 'sunday' ? 'sunday' : 'monday'
}

function useDocumentWeekStart(): WeekStartDay {
  const [weekStart, setWeekStart] = useState<WeekStartDay>(readDocumentWeekStart)
  useEffect(() => {
    setWeekStart(readDocumentWeekStart())
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      setWeekStart(readDocumentWeekStart())
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-week-start'] })
    return () => { observer.disconnect() }
  }, [])
  return weekStart
}

function Heatmap({ days, tip, setTip, t, now }: {
  days: readonly { time: number; tokens: number }[]
  tip: Tip | null
  setTip: (tip: Tip | null) => void
  t: (key: AccountKey) => string
  now: number
}) {
  const weekStartsOn = useDocumentWeekStart()
  const columns = heatColumns(days, now, t, weekStartsOn)
  const max = Math.max(1, ...columns.flatMap(column => column.cells.map(cell => cell.value)))
  const show = (cell: HeatCell) => { setTip({ label: cell.label, tokens: `${compact(cell.tokens, t)}${t('usageHeatTokens')}` }) }
  // The grid is one tab stop, on today until the person moves; arrows step a day or a week.
  const cells = columns.flatMap(column => column.cells)
  const [chosen, setChosen] = useState<number>()
  const stop = cells.find(cell => cell.time === chosen)?.time ?? cells.filter(cell => cell.time <= now).at(-1)?.time
  const move = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 } as Record<string, number>)[event.key]
    if (step === undefined) return
    event.preventDefault()
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    buttons[buttons.indexOf(event.target as HTMLButtonElement) + step]?.focus()
  }
  return <div className={css.heat} data-week-start={weekStartsOn}>
    {tip !== null && <div className={css.tip} role="status">{tip.label}<br />{tip.tokens}</div>}
    <div className={css.plot} onMouseLeave={() => { setTip(null) }}>
      <div className={css.grid} onKeyDown={move}>
        {columns.map(column => <div key={column.time} className={css.column}>
          {column.cells.map(cell => <button key={cell.time} type="button" className={css.cell} data-level={level(cell.value, max)}
            tabIndex={cell.time === stop ? 0 : -1}
            aria-label={`${cell.label} · ${t('usageHeatLevel')} ${level(cell.value, max)}`}
            onMouseEnter={() => { show(cell) }}
            onFocus={() => { setChosen(cell.time); show(cell) }}
            onBlur={() => { setTip(null) }} />)}
        </div>)}
      </div>
      <div className={css.months}>
        {columns.map(column => <div key={column.time} className={css.month}>{column.month !== '' && <span>{column.month}</span>}</div>)}
      </div>
      <div className={css.heatLegend} aria-label={`${t('usageHeatLess')} - ${t('usageHeatMore')}`}>
        <span>{t('usageHeatLess')}</span>
        <span className={css.heatSwatches} aria-hidden="true">
          {HEAT_LEVELS.map(lvl => <i key={lvl} className={css.heatSwatch} data-level={lvl} />)}
        </span>
        <span>{t('usageHeatMore')}</span>
      </div>
    </div>
  </div>
}

function heatColumns(
  days: readonly { time: number; tokens: number }[],
  now: number,
  t: (key: AccountKey) => string,
  weekStartsOn: WeekStartDay = 'monday',
): HeatColumn[] {
  const byDay = new Map(days.map(day => [new Date(day.time).toDateString(), day.tokens]))
  const end = new Date(now)
  end.setHours(0, 0, 0, 0)
  const offsetFromWeekStart = weekStartsOn === 'sunday' ? end.getDay() : (end.getDay() + 6) % 7
  end.setDate(end.getDate() - offsetFromWeekStart)
  let previousMonth = ''
  return Array.from({ length: WEEKS }, (_, index) => {
    const start = new Date(end)
    start.setDate(start.getDate() - (WEEKS - 1 - index) * 7)
    const month = monthLabel(start.getTime(), t)
    // A partial first month is left unlabelled so it cannot collide with the next label.
    const partial = index === 0 && monthLabel(start.getTime() + 2 * 7 * 86_400_000, t) !== month
    const shown = month === previousMonth || partial ? '' : month
    previousMonth = month
    const cells = Array.from({ length: 7 }, (_, offset) => {
      const day = new Date(start)
      day.setDate(day.getDate() + offset)
      const tokens = byDay.get(day.toDateString()) ?? 0
      return {
        time: day.getTime(), value: tokens, tokens,
        label: day.toLocaleDateString(dateLocale(t), { year: 'numeric', month: 'long', day: 'numeric' }),
      }
    })
    return { time: start.getTime(), month: shown, cells }
  })
}

function WeeklyActivity({ report, t }: { report: UsageReport | null; t: (key: AccountKey) => string }) {
  if (report === null) return <p>{t('usageLoading')}</p>
  const weeks = activityWeeks(report.days ?? [], Date.now())
  if (!weeks.some(week => week.tokens > 0)) return <p>{t('usageActivityEmpty')}</p>
  const peak = Math.max(...weeks.map(week => week.tokens))
  const top = axisTop(peak)
  const line = weeks.map((week, index) => `${plotX(index, weeks.length)},${plotY(week.tokens, top)}`).join(' ')
  const floor = plotY(0, top)
  return <svg className={css.trend} viewBox={`0 0 ${PLOT.width} ${PLOT.height}`} role="img" aria-label={t('usageWeeklyChart')}>
    {axisTicks(peak).map(tick => <g key={tick}>
      <line x1={PLOT.left} x2={plotX(weeks.length - 1, weeks.length)} y1={plotY(tick, top)} y2={plotY(tick, top)} />
      <text x={PLOT.left - 8} y={plotY(tick, top)} textAnchor="end">{compact(tick, t)}</text>
    </g>)}
    <polygon points={`${PLOT.left},${floor} ${line} ${plotX(weeks.length - 1, weeks.length)},${floor}`} />
    <polyline points={line} />
    {weeks.map((week, index) => <g key={week.time}>
      <circle cx={plotX(index, weeks.length)} cy={plotY(week.tokens, top)} r="4">
        <title>{`${new Date(week.time).toLocaleDateString(dateLocale(t))} · ${week.tokens.toLocaleString()}${t('usageHeatTokens')}`}</title>
      </circle>
      <text x={plotX(index, weeks.length)} y={PLOT.height - 8} textAnchor="middle">
        {new Date(week.time).toLocaleDateString(dateLocale(t), { month: 'short', day: 'numeric' })}
      </text>
    </g>)}
  </svg>
}

function CumulativeActivity({ report, t }: { report: UsageReport | null; t: (key: AccountKey) => string }) {
  if (report === null) return <p>{t('usageLoading')}</p>
  const { models, unattributed } = activityTotals(report)
  const total = models.reduce((sum, row) => sum + row.value, unattributed)
  if (total === 0) return <p>{t('usageActivityEmpty')}</p>
  const peak = Math.max(unattributed, ...models.map(row => row.value))
  const renderRow = (name: string, tokens: number, key: string) => <li key={key}>
    <span className={css.totalFill} aria-hidden="true" style={{ width: `${tokens / peak * 100}%` }} />
    <span>{name} <small>{Math.round(tokens / total * 100)}%</small></span>
    <strong>{tokens.toLocaleString(dateLocale(t))}</strong>
  </li>
  return <div>
    <ul className={css.activityTotals} aria-label={t('usageCumulativeChart')}>
      {models.map(row => renderRow(row.key, row.value, `model:${row.key}`))}
      {unattributed > 0 && renderRow(t('usageUnattributed'), unattributed, 'unattributed')}
    </ul>
    <p className={css.activityScope}>{t('usageRecordedScope')}</p>
  </div>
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
      <Button variant="ghost" className={dialogCss.secondaryButton} onClick={onCancel}>{t('cancel')}</Button>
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
