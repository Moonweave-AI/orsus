/** Goal detail side peek: inline properties, KR CRUD/reorder, linked projects, check-ins, and activity log. */
import { useEffect, useState, type ReactNode } from 'react'
import {
  ConfirmDialog, EntityRichText, IconCheckCircleOutlineRegular, IconCloseOutlineRegular,
  IconLinkOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular,
  MenuSurface, QuietArea, QuietField, kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import { formatEntityMarkdownLink } from '@moonweaveai/orsus-entity-ref/types'
import type { GoalCheckInEntity, GoalFields, GoalHealth, GoalKeyResultEntity, UpdateGoalPatch, UpdateKeyResultPatch } from './entity.ts'
import { IconCircleDot } from './icons.tsx'
import {
  agoText, daysLeft, fmtNumber, fmtShortDate, goalHealth, goalProgress, isoDateOf, keyResultFraction,
  normalizeKeyResultDisplay, type GoalCardHealth, type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** One linked project summary shown in the goal list footer and peek. */
export interface GoalProjectInfo {
  readonly id: string
  readonly name: string
  readonly active: boolean
  readonly lead?: string | undefined
  readonly done: number
  readonly total: number
  readonly state: 'running' | 'blocked' | 'waiting' | 'done'
}

/** One pending approval banner targeting a goal. */
export interface GoalApprovalItem {
  readonly id: string
  readonly title: string
  readonly goalId?: string | undefined
  readonly actorName: string
  readonly actorId?: string | undefined
  readonly actorAvatar?: string | undefined
}

/** One activity log entry shown in the Goal peek. */
export interface GoalActivityItem {
  readonly id: string
  readonly actorId: string
  readonly text: string
  readonly at: number
  readonly pending?: boolean | undefined
}

/** Actions the GoalPeek invokes on its parent page. */
export interface GoalPeekOps {
  readonly updateGoal: (patch: UpdateGoalPatch) => void
  readonly updateKr: (kr: string, patch: UpdateKeyResultPatch) => void
  readonly addKr: (name: string, start: number, target: number, unit: string) => void
  readonly deleteKr: (kr: string, name: string) => void
  readonly moveKr: (kr: string, by: -1 | 1) => void
  readonly postCheckIn: (health: GoalHealth, text: string, draft?: boolean) => void
  readonly publishCheckIn: (checkin: string) => void
  readonly discardCheckIn: (checkin: string) => void
  readonly deleteCheckIn: (checkin: string) => void
  readonly linkProject: (project: string, name: string) => void
  readonly unlinkProject: (project: string, name: string) => void
  readonly createAndLinkProject: (name: string) => void
  readonly duplicate: () => void
  readonly toggleArchive: () => void
  readonly requestDelete: () => void
  readonly openAgentSession?: ((agentId: string | undefined) => void) | undefined
}

/** Props of {@link GoalPeek}. */
export interface GoalPeekProps {
  readonly t: GoalsTranslate
  readonly goal: GoalFields & { readonly id: string }
  readonly now: number
  readonly readOnly?: boolean | undefined
  readonly sessionId?: string | undefined
  readonly people: readonly GoalPersonOption[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly projects: readonly GoalProjectInfo[]
  readonly approvals: readonly GoalApprovalItem[]
  readonly activity: readonly GoalActivityItem[]
  readonly onOpenProject?: ((projectId: string) => void) | undefined
  readonly ops: GoalPeekOps
}

const pct = (value: number): string => `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`
const MAX_KR_MAGNITUDE = 1e12

function clampKrValue(value: number): number {
  return Math.min(MAX_KR_MAGNITUDE, Math.max(-MAX_KR_MAGNITUDE, value))
}

const HEALTH_TONE: Record<GoalCardHealth, 'success' | 'warning' | 'danger'> = {
  on: 'success',
  risk: 'warning',
  off: 'danger',
  done: 'success',
}

/**
 * Render the health badge for a goal or check-in.
 * @param props - translator and display health.
 * @returns the lab.Badge element.
 */
export function HealthBadge({ t, health }: { readonly t: GoalsTranslate; readonly health: GoalCardHealth }): ReactNode {
  const tone = HEALTH_TONE[health]
  return <kit.Badge v={tone} dot={tone}>{t(`health.${health}`)}</kit.Badge>
}

/**
 * Render the status glyph for a linked project.
 * @param props - derived project state.
 * @returns the 14px status icon.
 */
export function ProjectGlyph({ state }: { readonly state: GoalProjectInfo['state'] }): ReactNode {
  if (state === 'done') return <span style={{ color: 'var(--dsw-success-fg)', display: 'inline-flex' }}><IconCheckCircleOutlineRegular size={14} /></span>
  if (state === 'blocked') return <span style={{ color: 'var(--dsw-danger-fg)', display: 'inline-flex' }}><IconWarningOutlineRegular size={14} /></span>
  if (state === 'waiting') return <span style={{ color: 'var(--dsw-warn-fg)', display: 'inline-flex' }}><IconWarningOutlineRegular size={14} /></span>
  return <span style={{ color: 'var(--dsw-info-fg)', display: 'inline-flex' }}><IconCircleDot size={14} /></span>
}

/**
 * Render pending approval banners for goals.
 * @param props - approvals list and optional goal filter.
 * @returns up to 1 banner for the page or up to 3 for a peek.
 */
export function GoalBanners({
  approvals, goalId,
}: {
  readonly approvals: readonly GoalApprovalItem[]
  readonly goalId?: string | undefined
}): ReactNode {
  const matched = goalId === undefined ? approvals : approvals.filter(item => item.goalId === goalId)
  if (matched.length === 0) return null
  return (
    <div className={css.banners}>
      {matched.slice(0, goalId === undefined ? 1 : 3).map(item => (
        <kit.ApprovalBanner key={item.id} itemId={item.id}
          actor={{ name: item.actorName, avatar: <kit.PersonAvatar id={item.actorId} kind="agent" name={item.actorName} avatar={item.actorAvatar} size={20} /> }}
          text={item.title} />
      ))}
    </div>
  )
}

function ActorLine({
  t, id, personOf, nameOf,
}: {
  readonly t: GoalsTranslate
  readonly id: string | null | undefined
  readonly personOf: (personId: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (personId: string) => string
}): ReactNode {
  if (id === null || id === undefined || id === '') return <span className={css.c3}>{t('owner.none')}</span>
  const person = personOf(id)
  const label = person?.name ?? nameOf(id)
  return (
    <span className={`${css.row} ${css.gap2}`}>
      <kit.PersonAvatar id={id} kind={person?.kind ?? 'human'} name={label} avatar={person?.avatar} online={person?.online} size={16} />
      <span>{label}</span>
      {person?.kind === 'agent' && <kit.Badge v="outline">{t('agent')}</kit.Badge>}
    </span>
  )
}

function KRCard({
  t, kr, index, count, now, readOnly, personOf, nameOf, ops,
}: {
  readonly t: GoalsTranslate
  readonly kr: GoalKeyResultEntity
  readonly index: number
  readonly count: number
  readonly now: number
  readonly readOnly: boolean
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly ops: GoalPeekOps
}): ReactNode {
  const [rev, setRev] = useState(0)
  const [asking, setAsking] = useState(false)
  const fraction = keyResultFraction(kr)
  const display = normalizeKeyResultDisplay(kr)
  const locked = readOnly || kr.auto === true
  const commitNumber = (field: 'current' | 'target') => (raw: string): void => {
    const parsed = Number.parseFloat(raw)
    if (Number.isFinite(parsed)) {
      const bounded = clampKrValue(parsed)
      const next = field === 'current'
        ? Math.min(Math.max(kr.start, kr.target), Math.max(Math.min(kr.start, kr.target), bounded))
        : bounded
      if ((field === 'current' || next !== kr.start) && next !== kr[field]) {
        ops.updateKr(kr.id, { [field]: next })
      }
    }
    setRev(r => r + 1)
  }
  const updater = kr.updatedBy === undefined ? undefined : personOf(kr.updatedBy)
  const updaterName = kr.updatedBy === undefined ? undefined : (updater?.name ?? nameOf(kr.updatedBy))
  const ago = agoText(t, kr.updatedAt, now)
  return (
    <div className={css.krCard}>
      <div className={`${css.row} ${css.gap2}`}>
        <kit.InlineText key={`n${rev}`} className={`${css.ui} ${css.c1} ${css.grow}`} value={kr.name}
          ariaLabel={t('result.name')} readOnly={readOnly}
          onCommit={(value) => {
            const trimmed = value.trim()
            if (trimmed !== '' && trimmed !== kr.name) ops.updateKr(kr.id, { name: trimmed })
            setRev(r => r + 1)
          }} />
        {kr.auto === true && <kit.Badge v="outline">{t('result.auto')}</kit.Badge>}
        <span className={`${css.ui} ${css.tnum} ${css.c1}`} style={{ width: 40, textAlign: 'right' }}>{pct(fraction)}</span>
        {!readOnly && (
          <>
            <kit.IconButton icon={kit.IconArrowUp} size="xs" label={t('result.moveUp')} disabled={index === 0} onClick={() => { ops.moveKr(kr.id, -1) }} />
            <kit.IconButton icon={kit.IconArrowDown} size="xs" label={t('result.moveDown')} disabled={index === count - 1} onClick={() => { ops.moveKr(kr.id, 1) }} />
            <kit.IconButton icon={IconTrashOutlineRegular} size="xs" label={t('result.delete', { name: kr.name })} onClick={() => { setAsking(true) }} />
          </>
        )}
      </div>
      <div className={css.bar} data-kr="n" role="progressbar" aria-valuenow={Math.round(fraction * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={kr.name}>
        <i style={{ width: pct(fraction) }} />
      </div>
      <div className={`${css.row} ${css.caption} ${css.c3} ${css.tnum}`} style={{ gap: 6 }}>
        <span>{display.isPercentScale ? fmtNumber(display.start) : `${fmtNumber(display.start)}${display.unit}`}</span>
        <span>→</span>
        <kit.InlineText key={`t${rev}`} value={fmtNumber(display.target)} onCommit={commitNumber('target')}
          ariaLabel={t('result.target')} className={css.krEditNum} readOnly={locked} />
        {display.unit !== '' && <span>{display.unit}</span>}
        <span className={css.grow} />
        <span>{t('result.now')}</span>
        <kit.InlineText key={`c${rev}`} value={fmtNumber(display.current)} onCommit={commitNumber('current')}
          ariaLabel={t('result.current')} className={`${css.krEditNum} ${css.ui} ${css.c1}`} readOnly={locked} />
        {display.unit !== '' && <span>{display.unit}</span>}
      </div>
      <div className={`${css.row} ${css.gap2} ${css.caption} ${css.c3}`}>
        {kr.updatedBy !== undefined && updaterName !== undefined && (
          <>
            <kit.PersonAvatar
              id={kr.updatedBy}
              kind={updater?.kind ?? 'human'}
              name={updaterName}
              avatar={updater?.avatar}
              online={updater?.online}
              size={16}
            />
            <span>{updaterName} ·</span>
          </>
        )}
        <span>{ago}</span>
      </div>
      {asking && (
        <ConfirmDialog danger title={t('result.deleteTitle', { name: kr.name })}
          confirmLabel={t('checkIn.delete')} cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setAsking(false) }} onConfirm={() => { setAsking(false); ops.deleteKr(kr.id, kr.name) }}>
          <p>{t('result.deleteLead', { count: count - 1 })}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

/**
 * Render the body of the Goal side peek.
 * @param props - goal data, people/project/approval/activity lookups, and action callbacks.
 * @returns the peek content.
 */
export function GoalPeek({
  t, goal, now, readOnly = false, sessionId, people, personOf, nameOf, projects, approvals, activity, onOpenProject, ops,
}: GoalPeekProps): ReactNode {
  const [health, setHealth] = useState<GoalHealth>('on')
  const [text, setText] = useState('')
  const [pickerIdx, setPickerIdx] = useState(0)
  const [pickerDismissed, setPickerDismissed] = useState(false)
  const [ciAll, setCiAll] = kit.useRemembered<boolean>('goals.checkins', false)
  const [logAll, setLogAll] = useState(false)
  const [addingKr, setAddingKr] = useState(false)
  const [krName, setKrName] = useState('')
  const [krStart, setKrStart] = useState('0')
  const [krTarget, setKrTarget] = useState('')
  const [krUnit, setKrUnit] = useState('')
  const [krErr, setKrErr] = useState<string | null>(null)
  const [projectQuery, setProjectQuery] = useState('')
  const [editingDesc, setEditingDesc] = useState(false)

  useEffect(() => {
    setText('')
    setHealth('on')
    setAddingKr(false)
    setKrName('')
    setKrStart('0')
    setKrTarget('')
    setKrUnit('')
    setKrErr(null)
    setProjectQuery('')
    setEditingDesc(false)
  }, [goal.id])

  const submitKr = (): void => {
    const trimmed = krName.trim()
    const startVal = Number(krStart)
    const targetVal = Number(krTarget)
    if (trimmed === '') { setKrErr(t('result.errName')); return }
    if (goal.krs.some(item => item.name.toLowerCase() === trimmed.toLowerCase())) { setKrErr(t('result.errDup')); return }
    if (krTarget.trim() === '' || !Number.isFinite(startVal) || !Number.isFinite(targetVal)
      || Math.abs(startVal) > MAX_KR_MAGNITUDE || Math.abs(targetVal) > MAX_KR_MAGNITUDE || startVal === targetVal) {
      setKrErr(t('result.errRange'))
      return
    }
    ops.addKr(trimmed, startVal, targetVal, krUnit.trim())
    setAddingKr(false)
    setKrName('')
    setKrStart('0')
    setKrTarget('')
    setKrUnit('')
    setKrErr(null)
  }

  const h = goalHealth(goal)
  const progress = goalProgress(goal, projects)
  const fraction = progress.fraction
  const owner = personOf(goal.owner)
  const ownerName = goal.owner === null ? t('owner.none') : (owner?.name ?? nameOf(goal.owner))
  const remaining = daysLeft(goal.endsAt, now)
  const dueLeftText = remaining < 0
    ? t('daysOverdue', { days: -remaining })
    : remaining === 1 ? t('daysLeft.one') : t('daysLeft', { days: remaining })
  const activeProjects = projects.filter(project => project.active)
  const needle = projectQuery.trim().toLowerCase()
  const freeProjects = activeProjects.filter(project => !goal.projects.includes(project.id) && (needle === '' || project.name.toLowerCase().includes(needle)))
  const exactProject = activeProjects.some(project => project.name.toLowerCase() === needle)
  const projectMap = new Map(projects.map(project => [project.id, project]))

  const wikiMatch = pickerDismissed ? null : /\[\[([^\[\]\n]*)$/u.exec(text)
  const mentionMatch = pickerDismissed || wikiMatch !== null ? null : /(?:^|\s)@([^\s@]*)$/u.exec(text)
  const pickerMode: 'wiki' | 'mention' | null = wikiMatch !== null ? 'wiki' : mentionMatch !== null ? 'mention' : null
  const pickerQuery = (wikiMatch?.[1] ?? mentionMatch?.[1] ?? '').trim().toLowerCase()
  type PickerItem = {
    readonly kind: string
    readonly id: string
    readonly title: string
    readonly subtitle?: string | undefined
    readonly person?: GoalPersonOption | undefined
  }
  const pickerItems: readonly PickerItem[] = (() => {
    if (pickerMode === null) return []
    if (pickerMode === 'mention') {
      return people
        .filter(person => pickerQuery === '' || person.name.toLowerCase().includes(pickerQuery) || person.id.toLowerCase().includes(pickerQuery))
        .slice(0, 8)
        .map(person => ({
          kind: 'person',
          id: person.id,
          title: person.name,
          subtitle: person.kind === 'agent' ? t('agent') : undefined,
          person,
        }))
    }
    const seen = new Set<string>()
    const out: PickerItem[] = []
    for (const project of projects) {
      if (out.length >= 8) break
      if (pickerQuery !== '' && !project.name.toLowerCase().includes(pickerQuery) && !project.id.toLowerCase().includes(pickerQuery)) continue
      const key = `project:${project.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ kind: 'project', id: project.id, title: project.name })
    }
    for (const person of people) {
      if (out.length >= 8) break
      if (pickerQuery !== '' && !person.name.toLowerCase().includes(pickerQuery) && !person.id.toLowerCase().includes(pickerQuery)) continue
      const key = `person:${person.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ kind: 'person', id: person.id, title: person.name, subtitle: person.kind === 'agent' ? t('agent') : undefined, person })
    }
    return out
  })()
  const activePickerIdx = pickerItems.length === 0 ? 0 : Math.min(pickerIdx, pickerItems.length - 1)
  const applyPickerItem = (item: { readonly kind: string; readonly id: string; readonly title: string }): void => {
    const token = wikiMatch !== null ? `[[${wikiMatch[1] ?? ''}` : mentionMatch !== null ? `@${mentionMatch[1] ?? ''}` : ''
    if (token === '') return
    const idx = text.lastIndexOf(token)
    if (idx < 0) return
    const link = `${formatEntityMarkdownLink({ kind: item.kind, id: item.id, label: item.title })} `
    setText(`${text.slice(0, idx)}${link}`)
    setPickerIdx(0)
    setPickerDismissed(false)
  }

  const renderCheckIn = (item: GoalCheckInEntity): ReactNode => {
    const author = personOf(item.who)
    const authorName = author?.name ?? nameOf(item.who)
    return (
      <div key={item.id} className={css.ci} data-draft={item.draft === true ? 'true' : undefined}>
        <kit.PersonAvatar id={item.who} kind={author?.kind ?? 'human'} name={authorName} avatar={author?.avatar} online={author?.online} size={20} />
        <div className={`${css.grow} ${css.col}`} style={{ gap: 4 }}>
          <div className={`${css.row} ${css.gap2}`}>
            <span className={`${css.ui} ${css.c1}`}>{authorName}</span>
            {author?.kind === 'agent' && <kit.Badge v="outline">{t('agent')}</kit.Badge>}
            {item.draft === true ? <kit.Badge v="warning">{t('checkIn.draft')}</kit.Badge> : <HealthBadge t={t} health={item.health} />}
            <span className={css.grow} />
            <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{agoText(t, item.at, now)}</span>
          </div>
          <p className={`${css.uiReg} ${css.c2}`}><EntityRichText text={item.text} /></p>
          {!readOnly && (
            item.draft === true
              ? (
                <div className={`${css.row} ${css.gap2}`}>
                  <Button size="xs" variant="primary" onClick={() => { ops.publishCheckIn(item.id) }}>{t('checkIn.publish')}</Button>
                  <Button variant="secondary" size="xs" onClick={() => { ops.discardCheckIn(item.id) }}>{t('checkIn.discard')}</Button>
                </div>
              )
              : (
                <div className={css.row}>
                  <Button size="xs" variant="ghost" onClick={() => { ops.deleteCheckIn(item.id) }}>{t('checkIn.delete')}</Button>
                </div>
              )
          )}
        </div>
      </div>
    )
  }

  return (
    <div className={css.peek}>
      <GoalBanners approvals={approvals} goalId={goal.id} />
      <div className={`${css.row} ${css.gap2}`} style={{ alignItems: 'flex-start' }}>
        <kit.InlineText as="h3" className={`${css.peekTitle} ${css.grow}`} key={goal.id} value={goal.title}
          readOnly={readOnly} ariaLabel={t('goalTitle')} placeholder={t('goalTitle')}
          onCommit={(value) => {
            const trimmed = value.trim().slice(0, 120)
            if (trimmed !== '' && trimmed !== goal.title) ops.updateGoal({ title: trimmed })
          }} />
      </div>

      {readOnly && <div className={css.roBanner} role="status">{t('readonly.banner')}</div>}

      {editingDesc && !readOnly ? (
        <kit.InlineText autoFocus multiline className={`${css.desc} ${css.uiReg} ${css.c2}`} key={`${goal.id}:desc`}
          value={goal.desc ?? ''} placeholder={t('goalDesc.placeholder')} ariaLabel={t('goalDesc')}
          onCancel={() => { setEditingDesc(false) }}
          onCommit={(value) => {
            setEditingDesc(false)
            const trimmed = value.trim()
            if (trimmed !== (goal.desc ?? '')) ops.updateGoal({ desc: trimmed })
          }} />
      ) : (
        <div
          className={`${css.desc} ${css.descRich} ${css.uiReg} ${css.c2}`}
          role={readOnly ? undefined : 'button'}
          tabIndex={readOnly ? undefined : 0}
          aria-label={t('goalDesc')}
          onClick={(event) => {
            if (readOnly) return
            if ((event.target as HTMLElement).closest('button, a, [data-entity-chip]') !== null) return
            setEditingDesc(true)
          }}
          onKeyDown={(event) => {
            if (readOnly) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setEditingDesc(true)
            }
          }}
        >
          {(goal.desc ?? '').trim() !== ''
            ? <EntityRichText text={goal.desc ?? ''} />
            : <span className={css.c3}>{t('goalDesc.placeholder')}</span>}
        </div>
      )}

      <kit.PropertyGrid>
        <kit.InlineProperty kind="select" label={t('filter.health')}
          value={goal.confidence ?? (h === 'done' ? 'on' : h)}
          readOnly={h === 'done' || readOnly}
          options={(['on', 'risk', 'off'] as const).map(value => ({ id: value, label: t(`health.${value}`) }))}
          onChange={(value) => { ops.updateGoal({ confidence: value as GoalHealth }) }}
          display={<HealthBadge t={t} health={h} />} />
        <kit.PropertyRow label={t('owner')}>
          <kit.PersonPicker
            people={people}
            value={goal.owner}
            allowUnassigned
            unassignedLabel={t('owner.none')}
            ariaLabel={t('owner')}
            agentBadgeLabel={t('agent')}
            disabled={readOnly}
            onChange={(nextOwner) => {
              ops.updateGoal({
                owner: nextOwner,
                people: nextOwner === null ? goal.people : goal.people.filter(id => id !== nextOwner),
              })
            }}
            trigger={({ ref, onClick, open }) => (
              <button
                ref={ref}
                type="button"
                className={css.propPickerBtn}
                disabled={readOnly}
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={onClick}
              >
                {goal.owner !== null
                  ? (
                    <span className={`${css.row} ${css.gap2}`}>
                      <kit.PersonAvatar id={goal.owner} kind={owner?.kind ?? 'human'} name={ownerName} avatar={owner?.avatar} online={owner?.online} size={20} />
                      <span className={css.trunc}>{ownerName}</span>
                      {owner?.kind === 'agent' && <kit.Badge v="outline">{t('agent')}</kit.Badge>}
                    </span>
                  )
                  : <span className={css.c3}>{t('owner.none')}</span>}
              </button>
            )}
          />
        </kit.PropertyRow>
        <kit.PropertyRow label={t('participants')}>
          {(() => {
            const participantIds = goal.people.filter(id => id !== goal.owner)
            return (
              <kit.PersonPicker
                multiple
                people={people.filter(person => person.id !== goal.owner)}
                value={participantIds}
                ariaLabel={t('participants')}
                agentBadgeLabel={t('agent')}
                disabled={readOnly}
                onChange={(value) => { ops.updateGoal({ people: value }) }}
                trigger={({ ref, onClick, open }) => (
                  <button
                    ref={ref}
                    type="button"
                    className={css.propPickerBtn}
                    disabled={readOnly}
                    aria-haspopup="listbox"
                    aria-expanded={open}
                    onClick={onClick}
                  >
                    {participantIds.length > 0
                      ? (
                        <span className={css.propChips}>
                          {participantIds.map((personId) => {
                            const person = personOf(personId)
                            const label = person?.name ?? nameOf(personId)
                            return (
                              <span key={personId} className={css.propChip}>
                                <kit.PersonAvatar id={personId} kind={person?.kind ?? 'human'} name={label} avatar={person?.avatar} online={person?.online} size={16} />
                                <span>{label}</span>
                              </span>
                            )
                          })}
                        </span>
                      )
                      : <span className={css.c3}>{t('owner.none')}</span>}
                  </button>
                )}
              />
            )
          })()}
        </kit.PropertyRow>
        <kit.InlineProperty kind="date" label={t('due')} value={isoDateOf(goal.endsAt)} readOnly={readOnly || goal.state === 'achieved'}
          onChange={(value) => { if (value !== null) ops.updateGoal({ end: value }) }}
          display={(
            <span className={css.tnum}>
              {fmtShortDate(goal.startsAt)} – {fmtShortDate(goal.endsAt)}
              <span className={css.c3}>{' · '}{dueLeftText}</span>
            </span>
          )} />
        <kit.PropertyRow label={t('createdBy')}>
          <ActorLine t={t} id={goal.by ?? goal.owner} personOf={personOf} nameOf={nameOf} />
        </kit.PropertyRow>
      </kit.PropertyGrid>

      <div className={css.row} style={{ gap: 14, alignItems: 'flex-end', marginTop: 10 }}>
        <span className={`${css.bigPct} ${css.tnum}`}>{pct(fraction)}</span>
        <div className={css.grow} style={{ paddingBottom: 10 }}>
          <div className={css.bar} data-h={h === 'done' ? 'done' : undefined}><i style={{ width: pct(fraction) }} /></div>
        </div>
      </div>
      <div className={`${css.caption} ${css.c3}`}>
        {progress.source === 'projects'
          ? t('progress.projects', { done: progress.doneTasks, total: progress.totalTasks })
          : progress.source === 'combined'
            ? t('progress.combined', { count: progress.krCount, done: progress.doneTasks, total: progress.totalTasks })
            : goal.krs.length > 0
              ? t('progress.avg', { count: goal.krs.length })
              : t('progress.none')}
      </div>

      {ops.openAgentSession !== undefined && (!readOnly || sessionId !== undefined) && (() => {
        const ownerAgent = owner?.kind === 'agent' ? owner : undefined
        const participantAgent = goal.people.map(id => personOf(id)).find(person => person?.kind === 'agent')
        const fallbackAgent = people.find(person => person.kind === 'agent')
        const targetAgent = ownerAgent ?? participantAgent ?? fallbackAgent
        const targetAgentId = targetAgent?.id
        return (
          <section className={css.agentCard} aria-label={t('agentSession.title')}>
            <div className={`${css.row} ${css.gap2}`}>
              {targetAgent !== undefined && <kit.PersonAvatar id={targetAgent.id} kind="agent" name={targetAgent.name} avatar={targetAgent.avatar} online={targetAgent.online} size={24} />}
              <div className={`${css.col} ${css.grow}`} style={{ gap: 2 }}>
                <span className={`${css.ui} ${css.c1}`}>{t('agentSession.title')}</span>
                <span className={`${css.caption} ${css.c3}`}>
                  {targetAgent === undefined ? t('agentSession.descGeneric') : t('agentSession.desc', { agent: targetAgent.name })}
                </span>
              </div>
              <Button size="sm" variant={sessionId === undefined ? 'secondary' : 'ghost'} onClick={() => { ops.openAgentSession?.(targetAgentId) }}>
                {sessionId === undefined ? t('agentSession.advance') : t('agentSession.open')}
              </Button>
            </div>
          </section>
        )
      })()}

      <section className={css.psec}>
        <div className={css.psecH}>
          <h4 className={`${css.ui} ${css.c1} ${css.grow}`}>{t('results')}</h4>
          {!readOnly && <Button size="xs" variant="ghost" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setAddingKr(true) }}>{t('result.addShort')}</Button>}
        </div>
        {addingKr && (
          <form className={css.krAdd} onSubmit={(event) => { event.preventDefault(); submitKr() }}>
            <QuietField autoFocus value={krName} maxLength={80} invalid={krErr !== null}
              label={t('result.name')} placeholder={t('result.namePlaceholder')}
              onChange={(value) => { setKrName(value); setKrErr(null) }} />
            <div className={`${css.row} ${css.gap2}`} style={{ flexWrap: 'wrap' }}>
              <QuietField size="sm" width={84} value={krStart} label={t('result.start')} placeholder={t('result.start')}
                onChange={(value) => { setKrStart(value); setKrErr(null) }} />
              <span className={css.c3}>→</span>
              <QuietField size="sm" width={84} value={krTarget} label={t('result.target')} placeholder={t('result.target')}
                onChange={(value) => { setKrTarget(value); setKrErr(null) }} />
              <QuietField size="sm" width={72} value={krUnit} maxLength={6} label={t('result.unit')} placeholder={t('result.unitPlaceholder')}
                onChange={setKrUnit} />
            </div>
            {krErr !== null && <div className={`${css.caption} ${css.err}`} role="alert">{krErr}</div>}
            <div className={`${css.row} ${css.gap2}`}>
              <Button size="xs" variant="primary" type="submit">{t('result.add')}</Button>
              <Button size="xs" variant="ghost" type="button" onClick={() => { setAddingKr(false); setKrErr(null) }}>{t('cancel')}</Button>
            </div>
          </form>
        )}
        {goal.krs.length === 0 && !addingKr && <p className={`${css.uiReg} ${css.c3}`}>{t('results.empty')}</p>}
        <div>
          {goal.krs.map((kr, index) => (
            <KRCard
              key={kr.id} t={t} kr={kr} index={index} count={goal.krs.length}
              now={now} readOnly={readOnly} personOf={personOf} nameOf={nameOf} ops={ops}
            />
          ))}
        </div>
      </section>

      <section className={css.psec}>
        <div className={css.psecH}>
          <h4 className={`${css.ui} ${css.c1} ${css.grow}`}>{t('projects')}</h4>
          {!readOnly && (
            <kit.Dropdown align="end" width={280} label={t('projects.link')}
              trigger={({ ref, onClick, open, ...aria }) => (
                <Button size="xs" variant="ghost" icon={<IconLinkOutlineRegular size={14} />} {...aria} ref={ref} onClick={onClick} aria-expanded={open}>{t('projects.link')}</Button>
              )}>
              {close => (
                <>
                  <div className={css.pq} onKeyDown={(event) => {
                    if (event.key === 'Enter' && projectQuery.trim() !== '' && freeProjects.length === 0 && !exactProject) {
                      ops.createAndLinkProject(projectQuery.trim())
                      setProjectQuery('')
                      close()
                    }
                  }}>
                    <QuietField size="sm" autoFocus label={t('projects.search')} placeholder={t('projects.searchPlaceholder')}
                      value={projectQuery} onChange={setProjectQuery} />
                  </div>
                  {freeProjects.map(project => (
                    <button key={project.id} type="button" className={css.menuItem} role="menuitem"
                      onClick={() => { ops.linkProject(project.id, project.name); close() }}>
                      <ProjectGlyph state={project.state} />
                      <span className={`${css.grow} ${css.trunc}`}>{project.name}</span>
                    </button>
                  ))}
                  {projectQuery.trim() !== '' && !exactProject && (
                    <button type="button" className={css.menuItem} role="menuitem"
                      onClick={() => { ops.createAndLinkProject(projectQuery.trim()); setProjectQuery(''); close() }}>
                      <IconPlusOutlineRegular size={14} />
                      <span className={`${css.grow} ${css.trunc}`}>{t('projects.createAndLink', { name: projectQuery.trim() })}</span>
                    </button>
                  )}
                  {freeProjects.length === 0 && projectQuery.trim() === '' && (
                    <div className={`${css.caption} ${css.c3}`} style={{ padding: '8px 8px 10px' }}>{t('projects.noneToLink')}</div>
                  )}
                </>
              )}
            </kit.Dropdown>
          )}
        </div>
        {goal.projects.length === 0 && <p className={`${css.uiReg} ${css.c3}`}>{t('projects.empty')}</p>}
        {goal.projects.map((projectId) => {
          const info = projectMap.get(projectId)
          if (info === undefined) return null
          const lead = personOf(info.lead)
          const leadName = info.lead === undefined ? undefined : (lead?.name ?? nameOf(info.lead))
          return (
            <div key={projectId} className={css.prjWrap}>
              <button type="button" className={css.prjBtn} onClick={() => { onOpenProject?.(projectId) }}>
                <ProjectGlyph state={info.state} />
                <span className={`${css.uiReg} ${css.c1} ${css.grow} ${css.trunc}`}>
                  {info.name}{!info.active && <span className={css.c3}> · {t('projects.archived')}</span>}
                </span>
                <span className={css.bar}><i style={{ width: info.total > 0 ? pct(info.done / info.total) : '0%' }} /></span>
                <span className={`${css.caption} ${css.c3} ${css.tnum}`} style={{ width: 36, textAlign: 'right' }}>{info.done}/{info.total}</span>
                {leadName !== undefined && <kit.PersonAvatar id={info.lead} kind={lead?.kind ?? 'human'} name={leadName} avatar={lead?.avatar} online={lead?.online} size={20} />}
              </button>
              {!readOnly && (
                <span className={css.unlink}>
                  <kit.IconButton icon={IconCloseOutlineRegular} size="xs" label={t('projects.unlink', { name: info.name })}
                    onClick={() => { ops.unlinkProject(projectId, info.name) }} />
                </span>
              )}
            </div>
          )
        })}
      </section>

      <section className={css.psec}>
        <div className={css.psecH}>
          <h4 className={`${css.ui} ${css.c1} ${css.grow}`}>{t('checkIns')}</h4>
        </div>
        {goal.state !== 'achieved' && !readOnly && (
          <div className={css.ciComposer}>
            <kit.Segmented<GoalHealth> variant="light" aria-label={t('checkIn.health')} value={health} onChange={setHealth}
              items={(['on', 'risk', 'off'] as const).map(value => ({ id: value, label: t(`health.${value}`) }))} />
            <div
              onKeyDown={(event) => {
                if (pickerItems.length === 0) return
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setPickerIdx((activePickerIdx + 1) % pickerItems.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setPickerIdx((activePickerIdx - 1 + pickerItems.length) % pickerItems.length)
                  return
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  const chosen = pickerItems[activePickerIdx]
                  if (chosen !== undefined) {
                    event.preventDefault()
                    applyPickerItem(chosen)
                    return
                  }
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setPickerDismissed(true)
                }
              }}
            >
              <QuietArea
                value={text}
                onChange={(value) => { setText(value); setPickerDismissed(false); setPickerIdx(0) }}
                rows={3}
                maxRows={8}
                maxLength={1000}
                placeholder={t('checkIn.text')}
                label={t('checkIn.write')}
              />
            </div>
            {pickerItems.length > 0 && (
              <MenuSurface className={css.ciPicker} role="listbox" aria-label={t('checkIn.write')}>
                {pickerItems.map((item, idx) => (
                  <button
                    key={`${item.kind}:${item.id}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activePickerIdx}
                    data-active={idx === activePickerIdx || undefined}
                    className={css.ciPickerItem}
                    onMouseDown={(event) => { event.preventDefault(); applyPickerItem(item) }}
                  >
                    {item.person !== undefined && (
                      <kit.PersonAvatar
                        id={item.person.id}
                        kind={item.person.kind}
                        name={item.person.name}
                        avatar={item.person.avatar}
                        online={item.person.online}
                        size={16}
                      />
                    )}
                    <span className={`${css.grow} ${css.trunc}`}>{item.title}</span>
                    {item.subtitle !== undefined && <span className={`${css.caption} ${css.c3}`}>{item.subtitle}</span>}
                  </button>
                ))}
              </MenuSurface>
            )}
            <div className={`${css.row} ${css.gap2}`}>
              <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{text.length}/1000</span>
              <span className={css.grow} />
              <Button size="sm" variant="ghost" disabled={text.trim() === ''}
                onClick={() => { ops.postCheckIn(health, text.trim(), true); setText('') }}>
                {t('checkIn.saveDraft')}
              </Button>
              <Button variant="secondary" size="sm" disabled={text.trim() === ''}
                onClick={() => { ops.postCheckIn(health, text.trim(), false); setText('') }}>
                {t('checkIn.post')}
              </Button>
            </div>
          </div>
        )}
        {goal.checkins.length === 0 && <p className={`${css.uiReg} ${css.c3}`} style={{ marginTop: 6 }}>{t('checkIns.empty')}</p>}
        <div style={{ marginTop: 6 }}>
          {goal.checkins.slice(0, 1).map(renderCheckIn)}
          <kit.Collapse open={ciAll}>{goal.checkins.slice(1).map(renderCheckIn)}</kit.Collapse>
        </div>
        {goal.checkins.length > 1 && (
          <button type="button" className={css.more} aria-expanded={ciAll} onClick={() => { setCiAll(!ciAll) }}>
            {ciAll ? t('checkIn.hideEarlier') : t('checkIn.earlier', { count: goal.checkins.length - 1 })}
          </button>
        )}
      </section>

      <section className={css.psec}>
        <div className={css.psecH}>
          <h4 className={`${css.ui} ${css.c1} ${css.grow}`}>{t('activity')}</h4>
        </div>
        {activity.length === 0 && <p className={`${css.uiReg} ${css.c3}`}>{t('activity.empty')}</p>}
        <div className={css.col} style={{ gap: 6 }}>
          {activity.slice(0, logAll ? 50 : 3).map(entry => (
            <div key={entry.id} className={`${css.row} ${css.gap2} ${css.caption} ${css.c2}`} style={{ alignItems: 'flex-start' }}>
              <ActorLine t={t} id={entry.actorId} personOf={personOf} nameOf={nameOf} />
              <span className={css.grow}>
                <EntityRichText text={entry.text} />
                {entry.pending === true && <span className={css.c3}> · {t('activity.pending')}</span>}
              </span>
              <span className={`${css.c3} ${css.tnum}`}>{agoText(t, entry.at, now)}</span>
            </div>
          ))}
        </div>
        {activity.length > 3 && (
          <button type="button" className={css.more} aria-expanded={logAll} onClick={() => { setLogAll(!logAll) }}>
            {logAll ? t('activity.fewer') : t('activity.all', { count: activity.length })}
          </button>
        )}
      </section>
    </div>
  )
}
