/** One open review: the tab row with its actions, the summary or the changes, and the dialogs of its changes. */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ChevronDown, Ellipsis, ExternalLink, GitMerge, Link2, PanelLeft, Sparkles } from 'lucide-react'
import { Button, ConfirmDialog, Dialog, IconButton, SkeletonRows, Tabs, writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { MergeMethod, ReviewDetail, Verdict } from '@moonweaveai/orsus-experimental-code-review/types'
import { Changes, type ChangesActions } from './Changes.tsx'
import type { CodeReviewController, CodeReviewModel } from './controller.ts'
import { NO_DRAFTS, type ReviewDrafts, type UpdateDrafts } from './drafts.ts'
import { reviewHash } from './route.ts'
import { AbilityButton, Dropdown, FailureNote, FailureState, hostText, type Translate } from './shared.tsx'
import { Summary, type SummaryActions } from './Summary.tsx'
import css from './CodeReview.module.css'

type Open =
  | { kind: 'verdict'; verdict: Verdict }
  | { kind: 'merge'; method: MergeMethod }
  | { kind: 'ask'; intent: 'review' | 'fix' }

function VerdictDialog({ verdict, busy, body, onBody, onSend, onClose, t }: {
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
      <textarea className={css.textarea} rows={4} autoFocus aria-label={t('verdict.body')} placeholder={t('verdict.body')}
        value={body} onChange={(event) => { onBody(event.target.value); setMissing(false) }} />
      {missing && <p className={css.error} role="alert">{t('verdict.required')}</p>}
    </Dialog>
  )
}

function AskDialog({ intent, busy, note, onNote, onStart, onClose, t }: {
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
      <textarea className={css.textarea} rows={3} aria-label={t('ask.note')} placeholder={t('ask.note')}
        value={note} onChange={(event) => { onNote(event.target.value) }} />
    </Dialog>
  )
}

function mergeText(detail: ReviewDetail, method: MergeMethod, head: string, t: Translate): ReactNode {
  const failed = detail.checks.filter(check => check.state === 'failed').length
  const running = detail.checks.filter(check => check.state === 'running').length
  return (
    <>
      <p>{t('merge.what', { method: t(`method.${method}`), from: detail.item.from, into: detail.item.into })}</p>
      <p>{t('merge.head', { head: head.slice(0, 8) })}</p>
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
  const [dialog, setDialog] = useState<Open | undefined>(undefined)
  const [reason, setReason] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  const key = model.selected
  if (key === undefined) return null
  const detail = model.detail.data
  const item = detail?.item
  const abilities = detail?.abilities
  const busy = model.busy || !model.online
  const url = item?.url !== undefined && /^https?:\/\//i.test(item.url) ? item.url : undefined
  const files = model.files.data
  const additions = item?.counts.additions ?? files?.files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = item?.counts.deletions ?? files?.files.reduce((sum, file) => sum + file.deletions, 0)
  const head = files?.head || item?.head || ''
  const review = reviewHash(key)
  const own = model.drafts.get(review) ?? NO_DRAFTS
  const updateDrafts: UpdateDrafts = (change) => { commands.updateDrafts(review, change) }
  const close = (): void => { setDialog(undefined) }
  // A refused change closes its dialog, so the page can say why; the typed text stays for the next try.
  const closeWhen = (done: Promise<boolean>, sent: Partial<ReviewDrafts>): void => {
    void done.then((ok) => {
      close()
      if (ok) updateDrafts(previous => ({ ...previous, ...sent }))
    })
  }

  const copyLink = (): void => {
    const address = url ?? `${window.location.origin}${window.location.pathname}${reviewHash(key)}`
    void writeClipboard(address).then((done) => { setCopied(done) })
  }
  const openServer = (): void => { window.open(url, '_blank', 'noopener,noreferrer') }

  const summaryActions: SummaryActions = {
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

  return (
    <>
      <div className={css.toolbar}>
        <span className={css.back}>
          <IconButton icon={ArrowLeft} label={t('back')} onClick={back} />
        </span>
        <span className={css.listToggle}>
          <IconButton icon={PanelLeft} label={t('list.toggle')} pressed={listShown} onClick={back} />
        </span>
        <Tabs ariaLabel={t('tabs')} value={model.tab} onChange={(tab) => { commands.setTab(tab === 'changes' ? 'changes' : 'summary') }}
          tabs={[{ id: 'summary', label: t('tab.summary') }, { id: 'changes', label: t('tab.changes') }]} />
        <span className={css.totals}>
          {additions !== undefined && <span className={css.added}>+{additions}</span>}
          {deletions !== undefined && <span className={css.deleted}>−{deletions}</span>}
        </span>
        <span className={css.grow} />
        <span className={css.wideOnly}>
          <IconButton icon={Link2} label={t(copied ? 'action.copied' : 'action.copyLink')} onClick={copyLink} />
          <IconButton icon={ExternalLink} label={t('action.openServer')} disabled={url === undefined} onClick={openServer} />
        </span>
        <span className={css.narrowOnly}>
          <Dropdown
            items={[
              { id: 'copy', label: t(copied ? 'action.copied' : 'action.copyLink') },
              { id: 'open', label: t('action.openServer'), disabled: url === undefined },
            ]}
            onSelect={(id) => { if (id === 'copy') copyLink(); else openServer() }}
            anchor={toggle => <IconButton icon={Ellipsis} label={t('action.more')} onClick={toggle} />} />
        </span>
        <Dropdown items={[{ id: 'review', label: t('ask.review') }, { id: 'fix', label: t('ask.fix') }]}
          onSelect={(intent) => { setDialog({ kind: 'ask', intent: intent === 'fix' ? 'fix' : 'review' }) }}
          anchor={toggle => (
            <AbilityButton ability={abilities?.askAgent} busy={busy} onClick={toggle} onReason={setReason} t={t}
              title={t('action.ask')} icon={<Sparkles size={14} />}>
              <span className={css.askLabel}>{t('action.ask')}</span>
            </AbilityButton>
          )} />
        <Dropdown
          items={(['approve', 'request-changes', 'comment'] as const).map((verdict) => {
            const ability = verdict === 'approve' ? abilities?.approve
              : verdict === 'request-changes' ? abilities?.requestChanges : abilities?.comment
            const why = ability?.able === false && ability.reason !== undefined ? hostText(ability.reason, t) : undefined
            return {
              id: verdict,
              label: why === undefined ? t(`verdict.${verdict}`) : <>{t(`verdict.${verdict}`)}<small className={css.why}>{why}</small></>,
              disabled: ability?.able !== true,
            }
          })}
          onSelect={(verdict) => { setDialog({ kind: 'verdict', verdict: verdict as Verdict }) }}
          anchor={toggle => (
            <AbilityButton ability={verdictAbility} busy={busy} onClick={toggle} onReason={setReason} t={t}>
              {t('action.approve')}<ChevronDown size={14} aria-hidden="true" />
            </AbilityButton>
          )} />
        <Dropdown items={(abilities?.methods ?? []).map(method => ({ id: method, label: t(`method.${method}`) }))}
          onSelect={(method) => { setDialog({ kind: 'merge', method: method as MergeMethod }) }}
          anchor={toggle => (
            <AbilityButton ability={abilities?.merge} busy={busy} variant="primary" onClick={toggle} onReason={setReason} t={t}
              icon={<GitMerge size={14} />}>{t('action.merge')}</AbilityButton>
          )} />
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
      {model.tab === 'changes'
        ? <Changes key={review} files={files} detail={detail} model={model} now={now} drafts={own} onDrafts={updateDrafts}
          actions={changesActions}
          onReason={setReason} t={t} />
        : (
          <div className={css.summaryScroll}>
            {detail === undefined
              ? model.detail.failure === undefined
                ? <SkeletonRows className={css.detailSkeleton ?? ''} label={t('detail.loading')} />
                : <FailureState failure={model.detail.failure} title={t('detail.error')} t={t} onRetry={() => { void commands.loadDetail(key) }} />
              : <Summary key={review} detail={detail} now={now} busy={model.busy} actions={summaryActions}
                comment={own.comment} onComment={(comment) => { updateDrafts(previous => ({ ...previous, comment })) }}
                onReason={setReason} t={t} />}
          </div>
        )}
      {dialog?.kind === 'verdict' && (
        <VerdictDialog verdict={dialog.verdict} busy={model.busy} onClose={close} t={t}
          body={own.verdict} onBody={(verdict) => { updateDrafts(previous => ({ ...previous, verdict })) }}
          onSend={(body) => {
            closeWhen(commands.submit({ key, verdict: dialog.verdict, head, ...body === '' ? {} : { body } }), { verdict: '' })
          }} />
      )}
      {dialog?.kind === 'merge' && detail !== undefined && (
        <ConfirmDialog title={t('merge.title')} confirmLabel={t('merge.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')}
          danger={false} onClose={close}
          onConfirm={() => { close(); void commands.merge({ key, method: dialog.method, head }) }}>
          {mergeText(detail, dialog.method, head, t)}
        </ConfirmDialog>
      )}
      {dialog?.kind === 'ask' && (
        <AskDialog intent={dialog.intent} busy={model.busy} onClose={close} t={t}
          note={own.ask} onNote={(ask) => { updateDrafts(previous => ({ ...previous, ask })) }}
          onStart={(note) => {
            closeWhen(commands.askAgent({ key, intent: dialog.intent, ...note === '' ? {} : { note } }), { ask: '' })
          }} />
      )}
    </>
  )
}
