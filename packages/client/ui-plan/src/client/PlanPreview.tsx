/** Read-only Markdown viewer for logged plans and temporary review documents. */
import { useMemo } from 'react'
import { EmptyState, FileTypeIcon, MarkdownText, SkeletonRows, StatusChip } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-user-questions/client'
import type {} from './plan-resource.ts'
import { isReviewPreviewAddress } from './review-preview.ts'
import { parsePlanAddress } from './plan.ts'
import { planFailureLine } from './failure-line.ts'
import css from './PlanPreview.module.css'

type PlanPreviewProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'plan'>

/**
 * Render the submitted plan with its complete Markdown.
 * @param props - Framework-bound tab identity, resource, and copy.
 * @returns the plan document or a localized loading/failure state.
 */
export function PlanPreview({ sessionId, useSessionStatus, useTabInfo, useResource, t }: PlanPreviewProps) {
  const tab = useTabInfo()
  const resource = useResource<'plan'>(tab.tab.navigation.address)
  const temporary = isReviewPreviewAddress(tab.tab.navigation.address)
  const params = tab.tab.navigation.params
  const logged = temporary ? undefined : parsePlanAddress(tab.tab.navigation.address)
  const reviewSession = logged?.session.kind === 'subagent' ? logged.session.childSessionId : logged?.session.sessionId ?? sessionId
  const awaitingReview = useSessionStatus((status) => {
    const waiting = status.get(reviewSession)?.pendingInteraction
    if (waiting?.kind !== 'plan-review') return false
    if (temporary) return params !== undefined && 'planReviewKey' in params && waiting.key === params.planReviewKey
    const intent = waiting.questions[0]?.intent
    return logged !== undefined && intent?.kind === 'plan-review' && intent.callId === logged.callId
  })
  const plan = temporary ? (params !== undefined && 'planReview' in params ? params.planReview : undefined) : resource.value
  const labels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') } },
    footnotes: t('markdown.footnotes'),
  }), [t])
  if (plan === undefined && !temporary && resource.status !== 'none' && resource.status !== 'failed' && resource.failure === undefined) {
    return <div className={css.message}><SkeletonRows label={t('preview.loading')} /></div>
  }
  if (plan === undefined) return (
    <div role="status">
      <EmptyState compact illustration={temporary ? 'history' : 'missing'}
        title={temporary ? t('preview.expiredTitle') : resource.status === 'none' ? t('preview.unavailable')
          : resource.status === 'failed' ? t('preview.failed') : t('preview.loading')}
        body={temporary ? t('preview.expired')
          : resource.failure !== undefined ? planFailureLine(t, resource.failure) : t('preview.emptyBody')} />
    </div>
  )
  return (
    <section className={css.preview} data-plan-preview={'callId' in plan ? plan.callId : tab.tab.navigation.address} aria-label={plan.title}>
      {awaitingReview && <div className={css.reviewStatus}><StatusChip status="needs-you" label={t('preview.reviewPending')} /></div>}
      <div className={css.document}><MarkdownText text={plan.markdown} labels={labels} /></div>
    </section>
  )
}

/**
 * Display a plain file icon and the heading in its tab after resource recovery.
 * @param props - Framework-bound tab identity and resource reader.
 * @returns a decorative file icon followed by the recovered title or initial localized label.
 */
export function PlanTitle({ useTabInfo, useResource }: PropsRuntime<'sidebar.right.pane.tab.title'>) {
  const tab = useTabInfo()
  const resource = useResource<'plan'>(tab.tab.navigation.address)
  const params = tab.tab.navigation.params
  const plan = isReviewPreviewAddress(tab.tab.navigation.address)
    ? (params !== undefined && 'planReview' in params ? params.planReview : undefined) : resource.value
  return <><FileTypeIcon kind="other" size={15} /><span>{plan?.title ?? tab.tab.title}</span></>
}
