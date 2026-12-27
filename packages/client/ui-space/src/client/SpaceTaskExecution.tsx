/** Host-prepared task execution review and confirmation actions. */
import { Button, FileTypeIcon, IconDeliverDocRegular, IconFolderOpenOutlineRegular,
  IconNewChatOutlineRegular, IconBrowseOutlineRegular, Modal, StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceInjected } from './index.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { spaceErrorText } from './SpaceErrorBanner.tsx'
import type { SpaceScreen } from './store.ts'
import css from './SpaceTaskExecution.module.css'

/**
 * Show the exact prepared execution inputs before applying its host preview.
 * @param props - authorized review, commands, and localized labels.
 * @returns the shared confirmation dialog, including non-execution confirmations.
 */
export function SpaceTaskExecution({ screen, actions, t }:
Pick<SpaceInjected, 'actions' | 't'> & { readonly screen: SpaceScreen }) {
  const confirmation = screen.confirmation
  const review = confirmation?.review
  const agent = screen.snapshot?.agents.find(item => item.id === review?.agentId)
  return <Modal open={confirmation !== null} onClose={() => { void actions.dismissConfirmation() }}
    title={t(confirmation?.kind === 'run' ? 'record.execute' : 'confirm.title')}
    className={css.dialog ?? ''} contentClassName={css.scrollContent ?? ''} closeLabel={t('confirm.cancel')}
    footer={<><Button size="sm" variant="ghost" disabled={confirmation?.pending} onClick={() => { void actions.dismissConfirmation() }}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="primary" disabled={confirmation?.pending || confirmation?.error !== undefined || confirmation?.issue !== undefined}
        onClick={() => { void actions.confirmOperation() }}>{t(confirmation?.pending ? 'confirm.working' : 'confirm.apply')}</Button></>}>
    <div className={css.content}>
      {confirmation?.error === undefined ? null : <p className={css.error} role="alert">{spaceErrorText(confirmation.error, t, screen)}</p>}
      {confirmation?.issue === undefined ? null : <p className={css.error} role="alert">{t(confirmation.issue === 'unsaved' ? 'record.unsaved' : confirmation.issue)}</p>}
      {confirmation?.pending ? <p className={css.pending} role="status"><StateDot state="ongoing" />{t('confirm.working')}</p> : null}
      {confirmation === null ? null : <p className={css.description}>{t(`confirm.${confirmation.kind}`)}</p>}
      {review === undefined ? null : <>
        <div className={css.task}><IconDeliverDocRegular size={16} /><h3>{review.title}</h3></div>
        <dl className={css.facts}>
          <div><dt>{t('task.assignee')}</dt><dd className={css.identity}>
            <Avatar avatar={agent?.avatar ?? { kind: 'monogram' }} name={review.agentName}
              src={agent?.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined} />
            <span>{review.agentName}</span></dd></div>
          {review.pageAccess !== undefined ? null : <div><dt><IconFolderOpenOutlineRegular size={16} />{t('execution.root')}</dt>
            <dd>{review.executionRoot?.title ?? t('execution.rootTask')}</dd></div>}
          <div><dt><IconNewChatOutlineRegular size={16} />{t('execution.session')}</dt>
            <dd>{t(review.sessionId === null ? 'execution.newSession' : 'execution.continueSession')}</dd></div>
        </dl>
        <section className={css.section} aria-label={t('execution.instruction')}>
          <h4>{t('execution.instruction')}</h4><div className={css.instruction}>{review.instruction}</div>
        </section>
        {review.pageAccess === undefined ? null : <>
          <p className={css.description}>{t('execution.agentAccessHint')}</p>
          {(['readable', 'writable'] as const).map(kind => <section key={kind} className={css.section}
            aria-label={t(kind === 'readable' ? 'execution.agentReads' : 'execution.agentWrites')}>
            <h4>{t(kind === 'readable' ? 'execution.agentReads' : 'execution.agentWrites')}
              <span className={css.count}>{review.pageAccess?.[kind].length}</span></h4>
            <ul className={css.inputs}>{review.pageAccess?.[kind].map(item => <li key={item.pageId}>
              <IconDeliverDocRegular size={16} /><span>{item.title}</span></li>)}</ul>
          </section>)}
        </>}
        {review.command === null ? null : <section className={css.section} aria-label={t('execution.command')}>
          <h4>{t('execution.command')}</h4><pre className={css.command}>{review.command.command}</pre>
        </section>}
        <section className={css.section} aria-label={t('execution.inputs')}>
          <h4>{t('execution.inputs')}<span className={css.count}>{review.inputs.length}</span></h4>
          {review.inputs.length === 0 ? <p className={css.description}>{t('teams.none')}</p> : <ul className={css.inputs}>
            {review.inputs.map((input) => {
              const page = screen.snapshot?.pages.find(item => item.id === input.pageId)
              const revision = screen.snapshot?.revisions.find(item => item.id === input.revisionId)
              const file = revision?.fileName != null || page?.bodyKind === 'file' || page?.bodyKind === 'mount-file'
              return <li key={input.pageId}>
                {file ? <FileTypeIcon path={revision?.fileName ?? input.title} size={20} />
                  : page?.bodyKind === 'external' ? <IconBrowseOutlineRegular size={16} /> : <IconDeliverDocRegular size={16} />}
                <span>{input.title}</span></li>
            })}
          </ul>}
        </section>
      </>}
    </div>
  </Modal>
}
