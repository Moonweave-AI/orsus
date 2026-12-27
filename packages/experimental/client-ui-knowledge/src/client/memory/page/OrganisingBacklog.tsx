/** Messages memory has saved but not organised: why, and the retry. */
import type { ReactElement } from 'react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerDoctorReport } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import pageCss from './MemoryPage.module.css'

/**
 * @param props - the latest readiness report, the retry in progress or its failure, and the retry action.
 * @returns nothing while every accepted message is organised or waiting its normal turn.
 */
export function OrganisingBacklog(props: {
  readonly t: KnowledgeTranslate
  readonly doctor: MemoryExplorerDoctorReport | undefined
  readonly retrying: boolean
  readonly error: string | undefined
  readonly onRetry: () => void
}): ReactElement | null {
  const { t, doctor, retrying, error, onRetry } = props
  const pieces = doctor?.rejectedPieces ?? 0
  const waitMs = doctor?.modelLimitResumesInMs ?? 0
  if (pieces === 0 && waitMs === 0) return null
  return (
    <div className={pageCss.health} data-state="degraded" role="status" data-memory-backlog="">
      <span className={pageCss.dot} data-tone="warning" />
      {waitMs > 0 && (
        <span className={pageCss.caption}>{t('memory.page.modelLimit', { minutes: Math.ceil(waitMs / 60_000) })}</span>
      )}
      {pieces > 0 && <>
        <span className={pageCss.caption}>{error ?? t('memory.page.rejectedPieces', { count: pieces })}</span>
        <span className={pageCss.spacer} />
        <Button size="xs" variant="ghost" disabled={retrying} onClick={onRetry}>
          {t(retrying ? 'memory.page.retryingPieces' : 'memory.page.retryPieces')}
        </Button>
      </>}
    </div>
  )
}
