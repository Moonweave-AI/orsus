/**
 * ChildTranscript: a child run opened as a read-only conversation. The header shows the lineage (parent, then this run) and
 * its status; the body is the same `ChatView`; the footer is the read-only composer that says whose run this is and how to
 * go back. Lands in `ui-subagent` (`SubagentHeaderLineage`, `SubagentReadOnlyComposer`).
 */
import { Button, IconChevronLeft, StatusChip } from '../../ds/index.ts'
import { ChatView, type Speaker } from '../ui-chat/ChatView.tsx'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import type { Conv } from '../../store/domains/conversation.ts'
import '../../screens/conversation/i18nV5.ts'
import css from './subagent.module.css'

export function ChildTranscript({ conv, live, speaker, parentTitle, onBack, onOpenSession }: { conv: Conv; live: boolean; speaker: Speaker; parentTitle: string; onBack: () => void; onOpenSession?: string }) {
  const t = useT()
  const pending = conv.items.some((i) => (i.kind === 'approval' && i.req.state === 'pending'))
  const status = pending ? 'needs-you' : live ? 'running' : 'done'
  return (
    <div className={css.root}>
      <header className={css.header}>
        <Button iconOnly variant="ghost" aria-label={t('conv.child.back', { where: parentTitle })} icon={<IconChevronLeft size={16} />} onClick={onBack} />
        <nav className={css.lineage} aria-label={t('conv.child.lineage')}>
          <button type="button" className={css.crumb} onClick={onBack}>{parentTitle}</button><span aria-hidden="true">›</span>
          <strong>{t('conv.child.title', { name: speaker.name })}</strong>
        </nav>
        <StatusChip status={status} label={t('conv.status.' + status)} />
      </header>
      <ChatView items={conv.items} live={live} runStart={Date.now()} agent={speaker} handlers={{ onOpenFile: () => undefined, onOpenReview: () => undefined, onOpenPlan: () => undefined, onFork: () => undefined, onRetryTool: () => undefined }} />
      <div className={css.readonly}>
        <span>{t('conv.child.readonly', { name: speaker.name })}</span>
        <span className={css.spacer} />
        {onOpenSession && <Button variant="ghost" size="sm" onClick={() => { navigate(onOpenSession) }}>{t('conv.child.openAgent', { name: speaker.name })}</Button>}
        <Button variant="ghost" size="sm" onClick={onBack}>{t('conv.child.back', { where: parentTitle })}</Button>
      </div>
    </div>
  )
}
