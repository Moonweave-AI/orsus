/** Messages memory has saved but not organised: why, the retry, and a way to put the notice away. */
import { useState, type ReactElement } from 'react'
import { Button, IconButton } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerDoctorReport } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { LabIcons } from './glyph.tsx'
import pageCss from './MemoryPage.module.css'

const DISMISSED_KEY = 'orsus.memory.backlogDismissed'

/**
 * @param props - the latest readiness report, the retry in progress or its failure, and the retry and settings actions.
 * @returns nothing while every accepted message is organised or waiting its normal turn, and nothing after the person
 * closed the notice until what it reports changes.
 */
export function OrganisingBacklog(props: {
  readonly t: KnowledgeTranslate
  readonly doctor: MemoryExplorerDoctorReport | undefined
  readonly retrying: boolean
  readonly error: string | undefined
  readonly onRetry: () => void
  readonly onChangeLimit?: (() => void) | undefined
}): ReactElement | null {
  const { t, doctor, retrying, error, onRetry, onChangeLimit } = props
  const pieces = doctor?.rejectedPieces ?? 0
  const waitMs = doctor?.modelLimitResumesInMs ?? 0
  const state = `${waitMs > 0 ? 'limit' : ''}/${String(pieces)}`
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY))
  // A report that has not arrived yet says nothing about whether the closed state is over.
  if (doctor !== undefined && pieces === 0 && waitMs === 0 && dismissed !== null) {
    localStorage.removeItem(DISMISSED_KEY)
    setDismissed(null)
  }
  if ((pieces === 0 && waitMs === 0) || dismissed === state) return null
  return (
    <div className={pageCss.health} data-state="degraded" role="status" data-memory-backlog="">
      <span className={pageCss.dot} data-tone="warning" />
      {waitMs > 0 && (
        <span className={pageCss.caption}>{t('memory.page.modelLimit', { minutes: Math.ceil(waitMs / 60_000) })}</span>
      )}
      {pieces > 0 && <span className={pageCss.caption}>{error ?? t('memory.page.rejectedPieces', { count: pieces })}</span>}
      <span className={pageCss.spacer} />
      {waitMs > 0 && onChangeLimit !== undefined && (
        <Button size="xs" variant="ghost" onClick={onChangeLimit}>{t('memory.page.changeLimit')}</Button>
      )}
      {pieces > 0 && (
        <Button size="xs" variant="ghost" disabled={retrying} onClick={onRetry}>
          {t(retrying ? 'memory.page.retryingPieces' : 'memory.page.retryPieces')}
        </Button>
      )}
      <IconButton
        size="xs" icon={LabIcons.close} label={t('memory.page.closeNotice')}
        onClick={() => {
          localStorage.setItem(DISMISSED_KEY, state)
          setDismissed(state)
        }}
      />
    </div>
  )
}
