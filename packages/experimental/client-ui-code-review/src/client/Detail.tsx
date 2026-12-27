/** One open review: the tab row with its actions, the summary or the changes, and the dialogs of its changes. */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ChevronDown, Ellipsis, ExternalLink, Link2, PanelLeft } from 'lucide-react'
import { Button, ConfirmDialog, Dialog, IconButton, SkeletonRows, Tabs, writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { Ability, MergeMethod, ReviewDetail, ReviewKey, Verdict } from '@moonweaveai/orsus-experimental-code-review/types'
import { Changes, type ChangesActions } from './Changes.tsx'
import { AgentReview } from './AgentReview.tsx'
import type { CodeReviewController, CodeReviewModel } from './controller.ts'
import { NO_DRAFTS, type ReviewDrafts, type UpdateDrafts } from './drafts.ts'
import { reviewHash } from './route.ts'
import { Dropdown, FailureNote, FailureState, hostText, type Translate } from './shared.tsx'
import { Summary, type SummaryActions } from './Summary.tsx'
import css from './CodeReview.module.css'
import actions from './DetailActions.module.css'

type Choice =
  | { kind: 'verdict'; verdict: Verdict }
  | { kind: 'merge'; method: MergeMethod }
  | { kind: 'ask'; intent: 'review' | 'fix' }

type Open = Choice & { key: ReviewKey; head: string }

function unavailable(model: CodeReviewModel, t: Translate): string | undefined {
  const item = model.detail.data?.item
  if (!model.online) return t('offline')
  if (model.busy) return t('action.busy')
  if (model.detail.failure !== undefined) return hostText(model.detail.failure.message, t)
  if (item === undefined) return t('detail.loading')
  if (model.selected === undefined || reviewHash(item.key) !== reviewHash(model.selected)) return t('moved')
  if (!item.head && !model.files.data?.head) return t('action.noHead')
  if (item.head && model.files.data?.head && item.head !== model.files.data.head) return t('moved')
  return undefined
}

function reviewUnavailable(model: CodeReviewModel, t: Translate): string | undefined {
  const item = model.detail.data?.item
  if (!item?.head) return t('action.noHead')
  if (model.files.data !== undefined && model.files.data.head !== item.head) return t('moved')
  return model.agentReviews.get(reviewHash(item.key))?.state === 'running' ? t('draft.running') : undefined
}

function denied(ability: Ability | undefined, t: Translate): string | undefined {
  if (ability?.able === true) return undefined
  return ability?.reason === undefined ? t('action.unavailable') : hostText(ability.reason, t)
}

function targetText(detail: ReviewDetail): ReactNode {
  const { item } = detail
  return <div className={actions.target}>
    <strong><bdi>{item.kind === 'local' ? item.repository : item.key.repository}</bdi> <bdi>{item.reference}</bdi></strong>
    <span><bdi>{item.title}</bdi></span>
  </div>
}

function VerdictDialog({ target, verdict, busy, body, onBody, onSend, onClose, t }: {
  target: ReactNode
  verdict: Verdict
  busy: boolean
  body: string
  onBody: (body: string) => void
  onSend: (body: string) => void
  onClose: () => void
  t: Translate
}): ReactNode {
  const [missing, setMissing] = useState(false)
  const send = (): void => {
    if (verdict !== 'approve' && body.trim() === '') setMissing(true)
    else onSend(body.trim())
  }
  return (
    <Dialog title={t(`verdict.${verdict}`)} size="sm" closeLabel={t('close')} onClose={onClose} onSubmit={send}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={send}>{t(verdict === 'approve' ? 'verdict.approve' : 'verdict.send')}</Button>
      </>}>
      {target}
      <textarea className={css.textarea} rows={4} autoFocus aria-label={t('verdict.body')} placeholder={t('verdict.body')}
        value={body} onChange={(event) => { onBody(event.target.value); setMissing(false) }} />
      {missing && <p className={css.error} role="alert">{t('verdict.required')}</p>}
    </Dialog>
  )
}

function AskDialog({ target, intent, busy, note, onNote, onStart, onClose, t }: {
  target: ReactNode
  intent: 'review' | 'fix'
  busy: boolean
  note: string
  onNote: (note: string) => void
  onStart: (note: string) => void
  onClose: () => void
  t: Translate
}): ReactNode {
  return (
    <Dialog title={t(intent === 'review' ? 'ask.review' : 'ask.fix')} size="sm" closeLabel={t('close')} onClose={onClose}
      onSubmit={() => { onStart(note.trim()) }}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={() => { onStart(note.trim()) }}>{t('ask.start')}</Button>
      </>}>
      {target}
      <p className={actions.hint}>{t(intent === 'review' ? 'action.privateDraft' : 'action.fixBranch')}</p>
      <textarea className={css.textarea} rows={3} aria-label={t('ask.note')} placeholder={t('ask.note')}
        value={note} onChange={(event) => { onNote(event.target.value) }} />
    </Dialog>
  )
}

function mergeText(detail: ReviewDetail, method: MergeMethod, t: Translate): ReactNode {
  const failed = detail.checks.filter(check => check.state === 'failed').length
  const running = detail.checks.filter(check => check.state === 'running').length
  return (
    <>
      <p>{t('merge.what', { method: t(`method.${method}`), from: detail.item.from, into: detail.item.into })}</p>
      {targetText(detail)}
      {failed > 0 && <p>{t('merge.checks.failed', { count: String(failed) })}</p>}
      {running > 0 && <p>{t('merge.checks.running', { count: String(running) })}</p>}
      {detail.conflicts.length > 0 && <p>{t('merge.conflicts', { files: detail.conflicts.join(', ') })}</p>}
    </>
  )
}

/**
 * Render the open review.
 * @param props - page state, controller, the current time, the way back to the list, and translator.
 * @returns the pane.
 */
export function Detail({ model, commands, now, back, listShown, t }: {
  model: CodeReviewModel
  commands: CodeReviewController
  now: number
  back: () => void
  listShown: boolean
  t: Translate
}): ReactNode {
  const [opened, setDialog] = useState<Open | undefined>(undefined)
  const [reason, setReason] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  const key = model.selected
  const head = model.files.data?.head || model.detail.data?.item.head || ''
  const stale = opened !== undefined && (key === undefined || reviewHash(opened.key) !== reviewHash(key)
    || opened.head !== head || (!!model.detail.data?.item.head && opened.head !== model.detail.data.item.head))
  useEffect(() => {
    if (stale) {
      setDialog(undefined)
      setReason(t('moved'))
    }
  }, [stale, t])
  const dialog = stale ? undefined : opened
  if (key === undefined) return null
  const detail = model.detail.data
  const item = detail?.item
  const abilities = detail?.abilities
  const blocked = unavailable(model, t)
  const reviewReason = reviewUnavailable(model, t)
  const busy = blocked !== undefined
  const url = item?.url !== undefined && /^https?:\/\//i.test(item.url) ? item.url : undefined
  const files = model.files.data
  const additions = item?.counts.additions ?? files?.files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = item?.counts.deletions ?? files?.files.reduce((sum, file) => sum + file.deletions, 0)
  const review = reviewHash(key)
  const own = model.drafts.get(review) ?? NO_DRAFTS
  const updateDrafts: UpdateDrafts = (change) => { commands.updateDrafts(review, change) }
  const close = (): void => { setDialog(undefined) }
  const open = (choice: Choice): void => {
    setReason(undefined)
    setDialog({ ...choice, key, head })
  }
  const send = async (target: Open, run: () => Promise<boolean>, sent?: Partial<ReviewDrafts>): Promise<void> => {
    const current = commands.source.getSnapshot()
    if (current.busy) return
    const currentAbilities = current.detail.data?.abilities
    const verdict = target.kind === 'verdict' ? target.verdict : undefined
    const permission = target.kind === 'merge' ? currentAbilities?.merge : target.kind === 'ask' ? currentAbilities?.askAgent
      : verdict === 'approve' ? currentAbilities?.approve
        : verdict === 'request-changes' ? currentAbilities?.requestChanges : currentAbilities?.comment
    const why = unavailable(current, t)
      ?? (current.selected === undefined || reviewHash(current.selected) !== reviewHash(target.key)
        || commands.head() !== target.head ? t('moved') : undefined)
      ?? denied(permission, t)
      ?? (target.kind === 'ask' && target.intent === 'review' ? reviewUnavailable(current, t) : undefined)
      ?? (target.kind === 'merge' && !currentAbilities?.methods.includes(target.method) ? t('action.noMethod') : undefined)
    if (why !== undefined) {
      setReason(why)
      close()
      return
    }
    try {
      const ok = await run()
      if (ok && sent !== undefined) updateDrafts(previous => ({ ...previous, ...sent }))
      if (!ok && commands.source.getSnapshot().failure === undefined) setReason(t('action.failed'))
    } catch {
      // A transport rejection provides no verified result. Retain the draft for inspection.
      setReason(t('action.failed'))
    } finally {
      setDialog(previous => previous === target ? undefined : previous)
    }
  }

  const trigger = (name: string, why: string | undefined) => (toggle: () => void, expanded: boolean): ReactNode => {
    const disabled = blocked ?? why
    return <Button size="sm" variant="secondary" className={css.action} aria-haspopup="menu" aria-expanded={expanded}
      aria-disabled={disabled !== undefined || undefined} title={disabled} aria-description={disabled}
      onClick={() => { if (disabled !== undefined) setReason(disabled); else { setReason(undefined); toggle() } }}>
      {name}<ChevronDown size={14} aria-hidden="true" />
    </Button>
  }

  const copyLink = (): void => {
    const address = url ?? `${window.location.origin}${window.location.pathname}${reviewHash(key)}`
    void writeClipboard(address).then((done) => { setCopied(done) })
  }
  const openServer = (): void => { window.open(url, '_blank', 'noopener,noreferrer') }

  const summaryActions: SummaryActions = {
    reply: (thread, body) => commands.reply({ key, thread, body }),
    resolve: (thread, resolved) => { void commands.resolve({ key, thread, resolved }) },
    fix: (note) => { open({ kind: 'ask', intent: 'fix' }); updateDrafts(previous => ({ ...previous, ask: note })) },
    showChanges: () => { commands.setTab('changes') },
    comment: body => commands.comment({ key, body }),
    setLabels: (labels) => { void commands.setLabels(key, labels) },
    setReviewers: (reviewers) => { void commands.setReviewers(key, reviewers) },
    openSession: (id) => { commands.openSession(id) },
  }
  const changesActions: ChangesActions = {
    comment: request => commands.comment({ key, ...request }),
    reply: (thread, body) => commands.reply({ key, thread, body }),
    resolve: (thread, resolved) => { void commands.resolve({ key, thread, resolved }) },
    fix: (note) => { void commands.askAgent({ key, intent: 'fix', note }) },
    setViewed: (path, signature) => { commands.setViewed(path, signature) },
    retry: () => { void commands.loadFiles(key) },
  }

  const verdictAbility = abilities === undefined ? undefined
    : [abilities.approve, abilities.requestChanges, abilities.comment].find(ability => ability.able) ?? abilities.approve

  const warnings = [...new Set([...(detail?.warnings ?? []), ...(files?.warnings ?? [])].map(warning => hostText(warning, t)))]
  return (
    <>
      <div className={`${css.toolbar} ${actions.bar}`}>
        <span className={css.back}>
          <IconButton icon={ArrowLeft} label={t('back')} onClick={back} />
        </span>
        <span className={css.listToggle}>
          <IconButton icon={PanelLeft} label={t('list.toggle')} pressed={listShown} onClick={back} />
        </span>
        <Tabs className={actions.tabs} ariaLabel={t('tabs')} value={model.tab}
          onChange={(tab) => { commands.setTab(tab === 'changes' ? 'changes' : 'summary') }}
          tabs={[{ id: 'summary', label: t('tab.summary') }, { id: 'changes', label: t('tab.changes') }]} />
        <span className={`${css.totals} ${actions.totals}`}>
          {additions !== undefined && <span className={css.added}>+{additions}</span>}
          {deletions !== undefined && <span className={css.deleted}>−{deletions}</span>}
        </span>
        <span className={`${css.wideOnly} ${actions.links}`}>
          <IconButton icon={Link2} label={t(copied ? 'action.copied' : 'action.copyLink')} onClick={copyLink} />
          <IconButton icon={ExternalLink} label={t('action.openServer')} disabled={url === undefined} onClick={openServer} />
        </span>
        <span className={`${css.narrowOnly} ${actions.more}`}>
          <Dropdown
            items={[
              { id: 'copy', label: t(copied ? 'action.copied' : 'action.copyLink') },
              { id: 'open', label: t('action.openServer'), disabled: url === undefined },
            ]}
            onSelect={(id) => { if (id === 'copy') copyLink(); else openServer() }}
            anchor={toggle => <IconButton icon={Ellipsis} label={t('action.more')} onClick={toggle} />} />
        </span>
        <div className={actions.actions} key={head}>
          <Dropdown
            items={[
              { type: 'label', id: 'orsus', text: t('action.orsus') },
              {
                id: 'review', disabled: reviewReason !== undefined,
                label: reviewReason === undefined ? t('ask.review') : <>{t('ask.review')}<small className={css.why}>{reviewReason}</small></>,
              },
              { id: 'fix', label: t('ask.fix') },
            ]}
            onSelect={(intent) => { open({ kind: 'ask', intent: intent === 'fix' ? 'fix' : 'review' }) }}
            anchor={trigger(t('action.ask'), denied(abilities?.askAgent, t))} />
          <Dropdown
            items={(['approve', 'request-changes', 'comment'] as const).map((verdict) => {
              const ability = verdict === 'approve' ? abilities?.approve
                : verdict === 'request-changes' ? abilities?.requestChanges : abilities?.comment
              const why = denied(ability, t)
              return {
                id: verdict,
                label: why === undefined ? t(`verdict.${verdict}`) : <>{t(`verdict.${verdict}`)}<small className={css.why}>{why}</small></>,
                disabled: ability?.able !== true,
              }
            })}
            onSelect={(verdict) => { open({ kind: 'verdict', verdict: verdict as Verdict }) }}
            anchor={trigger(t('action.approve'), denied(verdictAbility, t))} />
          <Dropdown items={(abilities?.methods ?? []).map(method => ({ id: method, label: t(`method.${method}`) }))}
            onSelect={(method) => { open({ kind: 'merge', method: method as MergeMethod }) }}
            anchor={trigger(t('action.merge'), denied(abilities?.merge, t)
              ?? (abilities?.methods.length === 0 ? t('action.noMethod') : undefined))} />
        </div>
      </div>
      {reason !== undefined && (
        <div className={css.notice} role="status">
          <span>{reason}</span><Button size="xs" onClick={() => { setReason(undefined) }}>{t('close')}</Button>
        </div>
      )}
      {model.failure !== undefined && (
        <FailureNote failure={model.failure} t={t} onDismiss={() => { commands.dismiss() }}
          onRetry={model.failure.code === 'code-review/head-moved' ? () => { commands.dismiss(); void commands.reload(true) } : undefined} />
      )}
      {model.detail.failure !== undefined && (detail !== undefined || model.tab === 'changes') && (
        <FailureNote failure={model.detail.failure} title={t('detail.error')} t={t} onRetry={() => { void commands.loadDetail(key) }} />
      )}
      {warnings.length > 0 && (
        <ReadWarnings key={JSON.stringify(warnings)} messages={warnings} t={t} reload={() => { void commands.reload(true) }} />
      )}
      {model.tab === 'changes'
        ? <Changes key={review} files={files} detail={detail} model={model} now={now} drafts={own} onDrafts={updateDrafts}
          actions={changesActions}
          onReason={setReason} t={t} />
        : (
          <div className={css.summaryScroll}>
            {model.files.failure !== undefined && (
              <FailureNote failure={model.files.failure} t={t} onRetry={() => { void commands.loadFiles(key) }} />
            )}
            {detail !== undefined && <AgentReview model={model} commands={commands} detail={detail} files={files} t={t} />}
            {detail === undefined
              ? model.detail.failure === undefined
                ? <SkeletonRows className={css.detailSkeleton ?? ''} label={t('detail.loading')} />
                : <FailureState failure={model.detail.failure} title={t('detail.error')} t={t} onRetry={() => { void commands.loadDetail(key) }} />
              : <Summary key={review} detail={detail} files={files} now={now} busy={busy} actions={summaryActions}
                comment={own.comment} onComment={(comment) => { updateDrafts(previous => ({ ...previous, comment })) }}
                onReason={setReason} t={t} />}
          </div>
        )}
      {dialog?.kind === 'verdict' && detail !== undefined && (
        <VerdictDialog target={targetText(detail)} verdict={dialog.verdict} busy={busy} onClose={close} t={t}
          body={own.verdict} onBody={(verdict) => { updateDrafts(previous => ({ ...previous, verdict })) }}
          onSend={(body) => {
            void send(dialog, () => commands.submit({
              key: dialog.key, verdict: dialog.verdict, head: dialog.head, ...body === '' ? {} : { body },
            }), { verdict: '' })
          }} />
      )}
      {dialog?.kind === 'merge' && detail !== undefined && (
        <ConfirmDialog title={t('merge.title')} confirmLabel={t('merge.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')}
          danger={false} onClose={close}
          onConfirm={() => { void send(dialog, () => commands.merge({ key: dialog.key, method: dialog.method, head: dialog.head })) }}>
          {mergeText(detail, dialog.method, t)}
        </ConfirmDialog>
      )}
      {dialog?.kind === 'ask' && detail !== undefined && (
        <AskDialog target={targetText(detail)} intent={dialog.intent} busy={busy} onClose={close} t={t}
          note={own.ask} onNote={(ask) => { updateDrafts(previous => ({ ...previous, ask })) }}
          onStart={(note) => {
            const request = { key: dialog.key, head: dialog.head, ...note === '' ? {} : { note } }
            void send(dialog, () => dialog.intent === 'review'
              ? commands.startReview({ ...request, intent: 'review' })
              : commands.askAgent({ ...request, intent: 'fix' }), { ask: '' })
          }} />
      )}
    </>
  )
}

function ReadWarnings({ messages, t, reload }: { messages: string[]; t: Translate; reload: () => void }): ReactNode {
  const [closed, setClosed] = useState(false)
  if (closed) return null
  return (
    <div className={css.notice} role="status" data-tone="warn">
      <details className={actions.warnings}>
        <summary><ChevronDown size={14} aria-hidden="true" />{t('detail.partial', { n: String(messages.length) })}</summary>
        {messages.map(message => <p key={message}>{message}</p>)}
      </details>
      <Button size="xs" variant="ghost" onClick={reload}>{t('retry')}</Button>
      <Button size="xs" variant="ghost" onClick={() => { setClosed(true) }}>{t('close')}</Button>
    </div>
  )
}
