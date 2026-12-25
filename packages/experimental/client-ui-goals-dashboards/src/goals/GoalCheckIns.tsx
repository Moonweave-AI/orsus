/** Goal page check-in composer (with `@` and `[[` entity picker) and unified What happened chronological feed. */
import { useMemo, useState, type RefObject, type ReactNode } from 'react'
import {
  Button, EntityRichText, isComposingKey, MenuSurface, QuietArea, Tag, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { formatEntityMarkdownLink } from '@moonweaveai/orsus-entity-ref/types'
import type { GoalCheckInEntity, GoalFields, GoalHealth } from './entity.ts'
import { HealthBadge, type GoalActivityItem, type GoalPeekOps, type GoalProjectInfo } from './GoalParts.tsx'
import {
  agoText, fmtNumber, goalDate, normalizeKeyResultDisplay,
  type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

type TimelineEvent =
  | { readonly kind: 'checkin'; readonly key: string; readonly at: number; readonly checkin: GoalCheckInEntity }
  | { readonly kind: 'kr'; readonly key: string; readonly at: number; readonly krName: string; readonly valueText: string; readonly by?: string | undefined; readonly note?: string | undefined }
  | { readonly kind: 'activity'; readonly key: string; readonly at: number; readonly item: GoalActivityItem }

/** Props of {@link GoalCheckInComposer}. */
export interface GoalCheckInComposerProps {
  readonly t: GoalsTranslate
  readonly goalId: string
  readonly defaultHealth?: GoalHealth | undefined
  readonly people: readonly GoalPersonOption[]
  readonly projects: readonly GoalProjectInfo[]
  readonly composerRef: RefObject<HTMLDivElement>
  /** Post or draft the check-in; the text is kept unless this resolves `true`. */
  readonly onPost: (health: GoalHealth, text: string, draft?: boolean) => Promise<boolean>
}

/**
 * Render the Goal check-in composer with health segmented control and `@` / `[[` entity autocomplete.
 * @param props - goal id, people/projects for entity mentions, ref, and post callback.
 * @returns check-in composer section.
 */
export function GoalCheckInComposer({
  t, goalId, defaultHealth = 'on', people, projects, composerRef, onPost,
}: GoalCheckInComposerProps): ReactNode {
  const [health, setHealth] = useState<GoalHealth>(defaultHealth)
  const [text, setText] = useState('')
  const [pickerIdx, setPickerIdx] = useState(0)
  const [pickerDismissed, setPickerDismissed] = useState(false)

  const [posting, setPosting] = useState(false)
  // Adjusted during render: another goal clears the draft, a new confidence only moves the health control.
  const [shownFor, setShownFor] = useState({ goalId, defaultHealth })
  if (shownFor.goalId !== goalId || shownFor.defaultHealth !== defaultHealth) {
    setShownFor({ goalId, defaultHealth })
    setHealth(defaultHealth)
    if (shownFor.goalId !== goalId) setText('')
  }
  const post = (draft: boolean): void => {
    const sent = text.trim()
    setPosting(true)
    void onPost(health, sent, draft)
      .then((ok) => { if (ok) setText(current => current.trim() === sent ? '' : current) })
      .finally(() => { setPosting(false) })
  }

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
        .filter(p => pickerQuery === '' || p.name.toLowerCase().includes(pickerQuery) || p.id.toLowerCase().includes(pickerQuery))
        .slice(0, 8)
        .map(person => ({
          kind: 'person', id: person.id, title: person.name,
          subtitle: person.kind === 'agent' ? t('agent') : undefined, person,
        }))
    }
    const out: PickerItem[] = []
    for (const project of projects) {
      if (out.length >= 8) break
      if (pickerQuery !== '' && !project.name.toLowerCase().includes(pickerQuery) && !project.id.toLowerCase().includes(pickerQuery)) continue
      out.push({ kind: 'project', id: project.id, title: project.name })
    }
    for (const person of people) {
      if (out.length >= 8) break
      if (pickerQuery !== '' && !person.name.toLowerCase().includes(pickerQuery) && !person.id.toLowerCase().includes(pickerQuery)) continue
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

  return (
    <div className={css.detailSection} ref={composerRef}>
      <div className={css.sectionHead}>
        <h3 className={css.sectionTitle}>{t('checkIns')}</h3>
      </div>
      <div className={css.ciComposer}>
        <kit.Segmented<GoalHealth>
          aria-label={t('checkIn.health')}
          value={health}
          onChange={setHealth}
          items={(['on', 'risk', 'off'] as const).map(value => ({ id: value, label: t(`health.${value}`) }))}
        />
        <div
          onKeyDown={(event) => {
            if (isComposingKey(event) || pickerItems.length === 0) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setPickerIdx((activePickerIdx + 1) % pickerItems.length)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setPickerIdx((activePickerIdx - 1 + pickerItems.length) % pickerItems.length)
            } else if (event.key === 'Enter' || event.key === 'Tab') {
              const chosen = pickerItems[activePickerIdx]
              if (chosen !== undefined) {
                event.preventDefault()
                applyPickerItem(chosen)
              }
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setPickerDismissed(true)
            }
          }}
        >
          <QuietArea value={text} onChange={(value) => { setText(value); setPickerDismissed(false); setPickerIdx(0) }}
            rows={3} maxRows={8} maxLength={1000} placeholder={t('checkIn.text')} label={t('checkIn.write')} />
        </div>
        {pickerItems.length > 0 && (
          <MenuSurface className={css.ciPicker} role="listbox" aria-label={t('checkIn.write')}>
            {pickerItems.map((item, idx) => (
              <button key={`${item.kind}:${item.id}`} type="button" role="option" aria-selected={idx === activePickerIdx}
                data-active={idx === activePickerIdx || undefined} className={css.ciPickerItem}
                onMouseDown={(event) => { event.preventDefault(); applyPickerItem(item) }}>
                {item.person !== undefined && (
                  <kit.PersonAvatar
                    id={item.person.id} kind={item.person.kind} name={item.person.name} avatar={item.person.avatar} size={16}
                  />
                )}
                <span className={`${css.grow} ${css.trunc}`}>{item.title}</span>
                {item.subtitle !== undefined && <span className={css.metaMuted}>{item.subtitle}</span>}
              </button>
            ))}
          </MenuSurface>
        )}
        <div className={css.ciComposerFoot}>
          <span className={`${css.metaMuted} ${css.tnum}`}>{text.length}/1000</span>
          <span className={css.grow} />
          <Button size="sm" variant="ghost" disabled={text.trim() === ''} loading={posting}
            onClick={() => { post(true) }}>{t('checkIn.saveDraft')}</Button>
          <Button variant="secondary" size="sm" disabled={text.trim() === ''} loading={posting}
            onClick={() => { post(false) }}>{t('checkIn.post')}</Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Render the unified What happened feed combining check-ins, key result value changes, and activity entries.
 * @param props - goal record, activity list, lookups, permissions, and callbacks.
 * @returns What happened section element.
 */
export function GoalWhatHappened({
  t, goal, now, readOnly, activity, personOf, nameOf, ops,
}: {
  readonly t: GoalsTranslate
  readonly goal: Pick<GoalFields, 'checkins' | 'krs'>
  readonly now: number
  readonly readOnly: boolean
  readonly activity: readonly GoalActivityItem[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly ops: Pick<GoalPeekOps, 'publishCheckIn' | 'discardCheckIn' | 'deleteCheckIn'>
}): ReactNode {
  const [feedAll, setFeedAll] = kit.useRemembered<boolean>('goals.checkins', false)
  const activityLoadFailed = activity.some(item => item.loadError === true)
  const validActivity = useMemo(() => activity.filter(item => item.loadError !== true), [activity])
  const timeline = useMemo((): readonly TimelineEvent[] => {
    const events: TimelineEvent[] = goal.checkins.map(ci => ({ kind: 'checkin', key: `ci:${ci.id}`, at: ci.at, checkin: ci }))
    for (const kr of goal.krs) {
      const display = normalizeKeyResultDisplay(kr)
      const scale = display.isPercentScale && kr.target === 1 ? 100 : 1
      for (const [idx, pt] of (kr.history ?? []).entries()) {
        const val = Math.round(pt.value * scale * 10) / 10
        events.push({
          kind: 'kr', key: `kr:${kr.id}:${pt.at}:${idx}`, at: pt.at, krName: kr.name,
          valueText: `${fmtNumber(val)}${display.unit}`, by: pt.by, note: pt.note,
        })
      }
    }
    for (const entry of validActivity) events.push({ kind: 'activity', key: `act:${entry.id}`, at: entry.at, item: entry })
    return events.sort((a, b) => b.at - a.at)
  }, [goal.checkins, goal.krs, validActivity])

  const shown = feedAll ? timeline : timeline.slice(0, 4)

  return (
    <section className={css.detailSection}>
      <div className={css.sectionHead}>
        <h3 className={css.sectionTitle}>{t('whatHappened')}</h3>
        {timeline.length > 4 && (
          <Button variant="ghost" size="xs" onClick={() => { setFeedAll(!feedAll) }}>
            {feedAll ? t('whatHappened.fewer') : t('whatHappened.all', { count: timeline.length })}
          </Button>
        )}
      </div>
      {activityLoadFailed && <p className={css.errText} role="alert">{t('whatHappened.loadError')}</p>}
      {shown.length === 0 ? (
        activityLoadFailed ? null : <p className={css.emptyInline}>{t('whatHappened.empty')}</p>
      ) : (
        <div className={css.feedList}>
          {shown.map((entry) => {
            if (entry.kind === 'checkin') {
              const ci = entry.checkin
              const author = personOf(ci.who)
              const authorName = author?.name ?? nameOf(ci.who)
              return (
                <div key={entry.key} className={css.feedItem} data-draft={ci.draft === true ? 'true' : undefined}>
                  <kit.PersonAvatar id={ci.who} kind={author?.kind ?? 'human'} name={authorName} avatar={author?.avatar} size={28} />
                  <div className={css.feedBody}>
                    <div className={css.feedHead}>
                      <span className={css.feedAuthor}>{authorName}</span>
                      {ci.draft === true ? <Tag tone="warning">{t('checkIn.draft')}</Tag> : <HealthBadge t={t} health={ci.health} />}
                      <span className={`${css.metaMuted} ${css.tnum}`}>{goalDate(t, ci.at)} · {agoText(t, ci.at, now)}</span>
                    </div>
                    <div className={css.feedText}><EntityRichText text={ci.text} /></div>
                    {!readOnly && (
                      <div className={css.feedActs}>
                        {ci.draft === true ? (
                          <>
                            <Button size="xs" variant="primary" onClick={() => { ops.publishCheckIn(ci.id) }}>{t('checkIn.publish')}</Button>
                            <Button size="xs" variant="secondary" onClick={() => { ops.discardCheckIn(ci.id) }}>{t('checkIn.discard')}</Button>
                          </>
                        ) : (
                          <Button size="xs" variant="ghost" onClick={() => { ops.deleteCheckIn(ci.id) }}>{t('checkIn.delete')}</Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )
            }
            if (entry.kind === 'kr') {
              const author = personOf(entry.by)
              const authorName = entry.by === undefined ? t('result.auto') : (author?.name ?? nameOf(entry.by))
              return (
                <div key={entry.key} className={css.feedItem}>
                  <kit.PersonAvatar id={entry.by} kind={author?.kind ?? 'human'} name={authorName} avatar={author?.avatar} size={28} />
                  <div className={css.feedBody}>
                    <div className={css.feedHead}>
                      <span className={css.feedAuthor}>{authorName}</span>
                      <span className={`${css.metaMuted} ${css.tnum}`}>{goalDate(t, entry.at)}</span>
                    </div>
                    <div className={css.feedText}>
                      {t('whatHappened.valueChanged', { name: entry.krName, value: entry.valueText })}
                      {entry.note !== undefined && <span className={css.feedSubNote}> — {entry.note}</span>}
                    </div>
                  </div>
                </div>
              )
            }
            const act = entry.item
            const actor = personOf(act.actorId)
            const actorName = actor?.name ?? nameOf(act.actorId)
            return (
              <div key={entry.key} className={css.feedItem}>
                <kit.PersonAvatar id={act.actorId} kind={actor?.kind ?? 'human'} name={actorName} avatar={actor?.avatar} size={28} />
                <div className={css.feedBody}>
                  <div className={css.feedHead}>
                    <span className={css.feedAuthor}>{actorName}</span>
                    {act.pending === true && <Tag tone="warning">{t('activity.pending')}</Tag>}
                    <span className={`${css.metaMuted} ${css.tnum}`}>{agoText(t, act.at, now)}</span>
                  </div>
                  <div className={css.feedText}><EntityRichText text={act.text} /></div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
