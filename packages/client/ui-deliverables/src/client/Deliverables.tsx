/** The changed-files card, shown only while the Host serves the turn's summary, and explicitly declared files for a closing turn. */
import { useEffect, useMemo, useState } from 'react'
import type { ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { TurnTailOwnerProps } from '@moonweaveai/cantilune-client-ui-chat/client'
import { Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { GlobalStandardProps, InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, SessionStandardProps } from '@moonweaveai/cantilune-client-ui-slots'
import type { ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import type { PresentedOpenController } from './present-open.ts'
import type { ChangesDiffStore } from './changes-diff.ts'
import type { ChangesSummaryStore } from './changes-summary.ts'
import { ChangedFiles } from './ChangedFiles.tsx'
import { changesForClosing, generatedImagesForClosing, presentedForClosing, type ChangesTurnData, type PresentedPath } from './turn-deliverables.ts'
import type { NS } from './locales.ts'
import { changesSummaryUrl, type ChangesReviewCoordinates } from '../changes.ts'
import { presentedFileUrl } from '../presented.ts'
import type {} from '@moonweaveai/cantilune-client-ui-attachment/client'
import { PresentedFileCard } from './PresentedFileCard.tsx'
import css from './Deliverables.module.css'

interface DeliverablesMatch {
  changes: ChangesTurnData | null
  presented: readonly PresentedPath[]
  images: readonly ImageAttachmentRef[]
}

const COLLAPSED_PRESENTED_COUNT = 4

/** Summary reads, native-open callbacks, and shared gesture status supplied by the plugin. */
export interface DeliverablesInjected {
  hooks: {
    changesDiff: ObservableSnapshot<ReturnType<ChangesDiffStore['state']['getSnapshot']>>
    showCodeDiff: ObservableSnapshot<boolean>
    presentedOpen: ObservableSnapshot<ReturnType<PresentedOpenController['state']['getSnapshot']>>
    presentedHost: ObservableSnapshot<ReturnType<PresentedOpenController['host']['getSnapshot']>>
    changesSummary: ObservableSnapshot<ReturnType<ChangesSummaryStore['state']['getSnapshot']>>
  }
  reloadPresentedHost: PresentedOpenController['loadHost']
  loadChangesDiff: ChangesDiffStore['load']
  loadChangesSummary: ChangesSummaryStore['load']
  openPresented: PresentedOpenController['open']
  openChanged: PresentedOpenController['openChanged']
  /** Open one turn's review in the right Sidebar on the file at an index. */
  openChangesReview: (coordinates: ChangesReviewCoordinates, index: number) => void
  /** Load a Session-authorized URL for one stored image. */
  loadImageUrl: (sessionId: SessionId, attachment: ImageAttachmentRef) => Promise<string>
}

/**
 * Claim turns with a change announcement, declared files, or generated images.
 * @param owner - closing turn.
 * @returns matched announcement, deliveries, and images, or null for a turn with none.
 */
export function selectDeliverables(owner: TurnTailOwnerProps): DeliverablesMatch | null {
  const changes = changesForClosing(owner)
  const presented = presentedForClosing(owner)
  const images = generatedImagesForClosing(owner)
  return changes === null && presented.length === 0 && images.length === 0 ? null : { changes, presented, images }
}

/**
 * Contribute file deliveries alongside other completed-Turn artifacts.
 * @param props - closing Turn, file actions, and localized copy.
 * @returns file rows, or null when the Turn declares none.
 */
export function DeliverablesTail(props: PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof NS> & InjectFace<DeliverablesInjected> & PropsRenderSlots<'deliverables.file.actions'> & PropsRenderFactories) {
  const matched = selectDeliverables(props)
  const capped = stepCapLimit(props.turn.end)
  if (matched === null && capped === undefined) return null
  return <>
    {capped === undefined ? null : <StepCapNotice limit={capped} t={props.t} />}
    {matched === null ? null : <Deliverables {...props} matched={matched} />}
  </>
}

/**
 * Read the step limit that ended a turn.
 * @param end - the turn's `turn/end` event, absent while the turn is open.
 * @returns the limit, or undefined when the turn ended another way.
 */
export function stepCapLimit(end: TurnTailOwnerProps['turn']['end']): number | undefined {
  return end?.data.reason.kind === 'step-cap' ? end.data.reason.limit : undefined
}

/** The notice under a turn the per-turn step limit stopped; the agent kept its work and continues on the next message. */
function StepCapNotice({ limit, t }: { readonly limit: number } & PropsLocale<typeof NS>) {
  return <div className={css.hostStatus} role="status" data-step-cap={limit}>
    <span>{t('stepCap.title', { limit: String(limit) })}</span>
    <span>{t('stepCap.hint')}</span>
  </div>
}

/**
 * Render the changed-files card, once the Host has served the announced
 * summary and it lists a file, and shared native opening controls for declared
 * files. A summary the Host no longer serves leaves no card.
 * @param props - matched announcement and files, workspace opener, and localized copy.
 * @returns the closing turn's file rows.
 */
export function Deliverables({
  matched, openFile, t, sessionId, useSessions, openPresented, openChangesReview, usePresentedOpen, usePresentedHost,
  useChangesDiff, loadChangesDiff, useChangesSummary, reloadPresentedHost, loadChangesSummary, useShowCodeDiff, renderSlot,
  loadImageUrl, renderFactorySlot,
}: Pick<TurnTailOwnerProps, 'openFile'> & {
  matched: DeliverablesMatch
} & PropsLocale<typeof NS> & Pick<SessionStandardProps, 'sessionId'> & Pick<GlobalStandardProps, 'useSessions'> & InjectFace<DeliverablesInjected> & PropsRenderSlots<'deliverables.file.actions'> & PropsRenderFactories) {
  const [expanded, setExpanded] = useState(false)
  const showCodeDiff = useShowCodeDiff(value => value)
  const cwd = useSessions(state => state.byId[sessionId]?.cwd)
  const states = usePresentedOpen(value => value)
  const host = usePresentedHost(value => value)
  const announced = showCodeDiff ? matched.changes : null
  const summary = useChangesSummary(value => announced === null ? undefined : value[changesSummaryUrl(sessionId, announced.seq)])
  useEffect(() => {
    if (announced !== null && summary === undefined) void loadChangesSummary(sessionId, announced.seq)
  }, [announced, summary, sessionId, loadChangesSummary])
  const changes = announced !== null && typeof summary === 'object' && summary.files.length > 0
    ? { seq: announced.seq, ...summary }
    : null
  const loadImage = useMemo(() => (attachment: ImageAttachmentRef) => loadImageUrl(sessionId, attachment), [loadImageUrl, sessionId])
  const collapsible = matched.presented.length > COLLAPSED_PRESENTED_COUNT
  const presented = collapsible && !expanded
    ? matched.presented.slice(0, COLLAPSED_PRESENTED_COUNT)
    : matched.presented
  useEffect(() => {
    if (host === null) void reloadPresentedHost()
  }, [host, reloadPresentedHost])
  return <>
    {matched.images.length > 0 && <div className={css.images}>
      {renderFactorySlot('attachment.gallery.content', { images: matched.images.map(attachment => ({ attachment })), loadImage })}
    </div>}
    {changes !== null && <ChangedFiles changes={changes} cwd={cwd} t={t}
      sessionId={sessionId} useChangesDiff={useChangesDiff} loadChangesDiff={loadChangesDiff}
      openReview={(index) => { openChangesReview({ sessionId, seq: changes.seq, turn: changes.turn }, index) }} />}
    {matched.presented.length > 0 && <div
      className={css.root}
      data-after-changes={changes !== null || undefined}
    >
      {host === 'error' && <div className={css.hostStatus}>
        <span>{t('presented.hostError')}</span>
        <Button size="sm" onClick={() => { void reloadPresentedHost() }}>{t('presented.retry')}</Button>
      </div>}
      {host !== null && host !== 'error' && !host.available && <span className={css.hostStatus}>{t('presented.unavailable')}</span>}
      <div className={css.presented} data-presented-files-row data-single={matched.presented.length === 1 ? true : undefined}>
        {presented.map(file => <PresentedFileCard key={`${file.seq}:${file.index}`} file={file} cwd={cwd}
          phase={states[presentedFileUrl(sessionId, file.seq, file.index)]}
          host={host === 'error' ? null : host} t={t}
          onPreview={() => { openFile(file.path) }}
          actions={renderSlot('deliverables.file.actions', {
            actionUrl: presentedFileUrl(sessionId, file.seq, file.index),
            available: host !== null && host !== 'error' && host.available,
            pending: states[presentedFileUrl(sessionId, file.seq, file.index)] === 'opening'
              || states[presentedFileUrl(sessionId, file.seq, file.index)] === 'revealing',
            onAction: (action, application) => openPresented(sessionId, file.seq, file.index, action, application),
          })} />)}
      </div>
      {collapsible && <button type="button" className={css.toggle}
        aria-expanded={expanded}
        aria-label={t(expanded ? 'presented.collapseAria' : 'presented.expandAria', { count: matched.presented.length })}
        onClick={() => { setExpanded(value => !value) }}>
        <span>{t(expanded ? 'presented.collapse' : 'presented.all', { count: matched.presented.length })}</span>
        {expanded ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
      </button>}
    </div>}
  </>
}
