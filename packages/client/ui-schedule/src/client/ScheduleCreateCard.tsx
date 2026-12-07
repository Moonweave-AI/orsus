import { useRef, useState } from 'react'
import { Button, IconClockOutlineRegular, Tag } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { ToolCallViewProps } from '@moonweaveai/cantilune-client-ui-tool/client'
import type { ScheduleId, ScheduleRecord } from '@moonweaveai/cantilune-schedule/client'
import { formatScheduleFrequency, taskName } from './schedule-format.ts'
import { scheduleCreateCardModel } from './schedule-create-card.ts'
import css from './ScheduleCreateCard.module.css'

/** Task navigation the card receives from its Turn-tail registration. */
export interface ScheduleCreateCardInjected {
  /**
   * Show one created task's detail in the right Sidebar.
   * @param id - Task created by this call.
   */
  readonly openTaskDetail: (id: ScheduleId) => void
  /**
   * Confirm a still-pending proposal through the original Session's Host schedule service.
   * @param id - proposed task.
   * @param decision - enable or discard the unchanged proposal.
   * @returns whether the Host confirmed the decision.
   */
  readonly decideProposal?: (id: ScheduleId, decision: 'enable' | 'discard') => Promise<boolean>
}

/** Props of the `schedule_create` transcript card. */
export type ScheduleCreateCardProps = ToolCallViewProps
  & PropsLocale<'schedule.manager'>
  & InjectFace<ScheduleCreateCardInjected>
  & { readonly currentTask?: (ScheduleRecord & { readonly reviewRequired?: true }) | null }

/**
 * Fields one card reads.
 *
 * The keyed Tool seat also carries the owner's file opener, image loader, and
 * workspace facts; this card reads none of them, so the Turn tail that renders
 * it supplies these fields alone and a template that starts reading another
 * owner field fails to compile here.
 */
export type ScheduleCreateCardInput = Pick<ScheduleCreateCardProps,
  'callId' | 'toolName' | 'block' | 'openTaskDetail' | 't' | 'currentTask' | 'decideProposal'>

/**
 * Render one `schedule_create` call as the created task's card.
 *
 * A settled result yields the task's title, its localized frequency, and the
 * button that opens that task's right-Sidebar detail. A running call, a failed
 * creation, or a replayed result with no complete task renders its title and
 * raw result text with no open action, so the card never presents an identity
 * it does not have.
 * @param props - the settled card payload, injected task navigation, and copy.
 * @returns the created task's transcript card.
 */
export function ScheduleCreateCard({ block, toolName, openTaskDetail, t, currentTask, decideProposal }: ScheduleCreateCardInput) {
  const model = scheduleCreateCardModel(block, toolName)
  const task = currentTask ?? model.task
  const write = useRef(false)
  const [decision, setDecision] = useState<'enable' | 'discard'>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const deleted = currentTask === null || decision === 'discard'
  const title = currentTask === undefined || currentTask === null ? model.title : taskName(currentTask)
  const openable = task !== undefined && !deleted
  if (model.reviewRequired && task !== undefined) {
    const pending = !deleted && decision === undefined
      && (currentTask === undefined || currentTask.reviewRequired === true)
    const resolve = async (choice: 'enable' | 'discard'): Promise<void> => {
      if (write.current || decideProposal === undefined) return
      write.current = true
      setBusy(true)
      setFailed(false)
      try {
        if (await decideProposal(task.id, choice)) setDecision(choice)
        else setFailed(true)
      } catch {
        setFailed(true)
      } finally {
        write.current = false
        setBusy(false)
      }
    }
    return (
      <section className={css.proposal} aria-label={t('proposal.schedule')} data-tool="schedule_create">
        <div className={css.proposalHeader}>
          <span className={css.leading}><IconClockOutlineRegular size={18} /></span>
          <div><span className={css.frequency}>{t('proposal.schedule')}</span><h3>{title}</h3></div>
          <Tag>{t(deleted ? 'card.deleted' : pending ? 'proposal.draft' : 'proposal.reviewed')}</Tag>
        </div>
        <dl className={css.proposalDetails}>
          <dt>{t('proposal.when')}</dt><dd>{formatScheduleFrequency(task, t)}</dd>
          <dt>{t('proposal.what')}</dt><dd>{task.prompt}</dd>
          <dt>{t('proposal.runsAs')}</dt><dd>{t('proposal.originalSession')}</dd>
        </dl>
        {failed && pending ? <p role="alert" className={css.proposalError}>{t('proposal.failed')}</p> : null}
        {deleted ? null : <div className={css.proposalActions}>
          {pending && decideProposal !== undefined ? <>
            <Button size="sm" disabled={busy || currentTask === undefined}
              onClick={() => { void resolve('discard') }}>{t('proposal.discard')}</Button>
            <Button size="sm" variant="accent" disabled={busy || currentTask === undefined}
              onClick={() => { void resolve('enable') }}>{t('proposal.enable')}</Button>
          </> : <Button size="sm" variant="outline" onClick={() => { openTaskDetail(task.id) }}>{t('card.open')}</Button>}
        </div>}
      </section>
    )
  }
  return (
    <div className={css.card} data-tool="schedule_create">
      {openable
        ? (
          <button
            type="button"
            className={css.cardOpen}
            aria-label={t('card.openLabel', { title })}
            onClick={() => { openTaskDetail(task.id) }}
          />
        )
        : null}
      <div className={css.row}>
        <span className={css.leading}><IconClockOutlineRegular size={18} /></span>
        <span className={css.body}>
          <span className={css.title}>{title}</span>
          {task !== undefined
            ? <span className={css.frequency}>{deleted ? t('card.deleted') : formatScheduleFrequency(task, t)}</span>
            : null}
        </span>
        {openable
          ? (
            <Button
              variant="outline"
              size="sm"
              className={css.openButton}
              onClick={() => { openTaskDetail(task.id) }}
            >{t('card.open')}</Button>
          )
          : null}
      </div>
      {task === undefined && model.output !== null ? <pre className={css.fallback}>{model.output}</pre> : null}
    </div>
  )
}
