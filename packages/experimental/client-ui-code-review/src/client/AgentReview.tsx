/** Private review timeline entry and explicit, commit-bound publication preview. */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, GitCommitHorizontal, LoaderCircle, Sparkles } from 'lucide-react'
import { ErrorBar, Button, Checkbox, ConfirmDialog, Dialog } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewDetail, ReviewFiles } from '@moonweaveai/orsus-experimental-code-review/types'
import type { AgentReviewState, CodeReviewController, CodeReviewModel } from './controller.ts'
import { inlineFeedback } from './inline-feedback.ts'
import { ReviewBody } from './ReviewBody.tsx'
import { keyId } from './route.ts'
import { hostText, type Translate } from './shared.tsx'
import css from './AgentReview.module.css'

interface Props {
  model: CodeReviewModel
  commands: CodeReviewController
  detail: ReviewDetail
  files: ReviewFiles | undefined
  t: Translate
}

function blocked({ model, detail, files, t }: Props, draft: AgentReviewState): string | undefined {
  const { item, abilities } = detail
  if (item.kind === 'local') return t('draft.local')
  if (!draft.head || !item.head) return t('action.noHead')
  if ((item.head && draft.head !== item.head) || (files?.head && files.head !== draft.head)
    || !model.selected || keyId(model.selected) !== keyId(item.key)) return t('draft.stale')
  if (!model.online) return t('draft.offline')
  if (model.detail.failure) return hostText(model.detail.failure.message, t)
  if (model.detail.loading) return t('detail.loading')
  if (!abilities.comment.able) return abilities.comment.reason ? hostText(abilities.comment.reason, t) : t('draft.commentUnavailable')
  return undefined
}

/**
 * Show only the private review of the selected request and reset open dialogs when its session changes.
 * @param props - Review, matching differences, current viewer state and commands.
 * @returns One timeline entry, or nothing until a private review starts.
 */
export function AgentReview(props: Props): ReactNode {
  const id = keyId(props.detail.item.key)
  const draft = props.model.agentReviews.get(id)
  if (!draft) return null
  return <ReviewEntry key={JSON.stringify([id, draft.sessionId, draft.head])} {...props} draft={draft} />
}

function ReviewEntry(props: Props & { draft: AgentReviewState }): ReactNode {
  const { model, commands, detail, draft, files, t } = props
  const { item, abilities } = detail
  const { key } = item
  const [mode, setMode] = useState<'preview' | 'edit' | 'remove' | 'verify'>()
  const [raw, setRaw] = useState(false)
  const [confirmed, setConfirmed] = useState<string>()
  const [posting, setPosting] = useState(false)
  const [failed, setFailed] = useState(false)
  const [posted, setPosted] = useState(false)
  const lock = useRef(false)
  const published = draft.published === true || posted
  const ready = draft.state === 'ready' && !draft.failure && !draft.unconfirmed
  const link = item.url ? URL.parse(item.url) : null
  const busy = posting || model.busy
  const original = draft.body ?? ''
  const text = draft.editedBody ?? original
  const reason = blocked(props, draft)
  const account = model.list.data?.providers.find(provider => provider.id === key.provider)?.account || t('draft.connected')
  const prefix = t('draft.heading') + '\n\n' + t('draft.commit') + ' `' + draft.head + '`'
  const body = prefix + '\n\n' + text
  const inline = mode === 'preview' && abilities.reviewComments?.able === true && files?.head === draft.head && !reason
  const comments = useMemo(() => inline ? inlineFeedback(text, files) : [], [inline, files, text])
  const signature = JSON.stringify([account, body, comments])
  const include = comments.length > 0 && confirmed === signature
  const canPost = ready && !published && !reason && !busy && text.trim() !== '' && mode === 'preview'
  const change = (next?: typeof mode): void => {
    if (lock.current) return
    setConfirmed(undefined)
    setFailed(false)
    setRaw(false)
    setMode(next)
  }
  const publish = async (): Promise<void> => {
    if (!canPost || lock.current) return
    lock.current = true
    setPosting(true)
    setFailed(false)
    try {
      const ok = await commands.publishReview({ key, head: draft.head, verdict: 'comment', body, ...(include ? { comments } : {}) })
      if (ok) {
        setPosted(true)
        setMode(undefined)
      } else setFailed(true)
    } catch (error) {
      void error // An unconfirmed submission stays open with its exact text. Do not retry automatically.
      setFailed(true)
    } finally {
      lock.current = false
      setPosting(false)
    }
  }
  const Icon = published ? CircleCheck : draft.state === 'running' && !draft.failure ? LoaderCircle : Sparkles
  const status = draft.failure ? hostText(draft.failure.message, t)
    : draft.state === 'failed' ? t('draft.failed') : draft.state === 'running' ? t('draft.running') : undefined
  const editing = mode === 'edit'
  return (
    <section className={css.entry} aria-label={t(published ? 'draft.published' : 'draft.private')}>
      <span className={css.marker}><Icon size={16} aria-hidden="true" /></span>
      <div className={css.content}>
        <div className={css.row}>
          <strong>{t(published ? 'draft.published' : 'draft.private')}</strong>
          <span className={css.commit} title={draft.head}>
            <GitCommitHorizontal size={14} aria-hidden="true" /><code dir="ltr">{draft.head.slice(0, 12)}</code>
          </span>
          <Button size="xs" variant="ghost" onClick={() => { commands.openSession(draft.sessionId) }}>{t('draft.session')}</Button>
        </div>
        {!published && status && <div role={draft.failure || draft.state === 'failed' ? 'alert' : 'status'}>{status}</div>}
        {draft.unconfirmed && (
          <div role="alert">
            {t('draft.uncertain')}{' '}
            {link && !link.username && !link.password && (link.protocol === 'https:' || link.protocol === 'http:') && (
              <a href={link.href} target="_blank" rel="noopener noreferrer">{t('action.openServer')}</a>
            )}
          </div>
        )}
        {!published && text && <ReviewBody text={text} t={t} />}
        {!published && reason && <div className={css.hint}>{reason}</div>}
        <div className={css.row}>
          {draft.unconfirmed && (
            <Button size="sm" variant="secondary" disabled={busy || !model.online} onClick={() => { change('verify') }}>
              {t('draft.verify')}
            </Button>
          )}
          {!published && ready && <>
            <Button size="sm" variant="secondary" disabled={busy || !text.trim()} onClick={() => { change('preview') }}>
              {t('draft.preview')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { change('edit') }}>{t('draft.edit')}</Button>
          </>}
          {!published && (draft.failure || draft.state === 'failed') && (
            <Button size="sm" variant="secondary" disabled={busy || !model.online}
              onClick={() => { commands.retryReview(key) }}>{t('retry')}</Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { change('remove') }}>{t('draft.dismiss')}</Button>
        </div>
      </div>
      {mode === 'verify' && draft.unconfirmed && (
        <ConfirmDialog title={t('draft.verify')} closeLabel={t('close')} cancelLabel={t('cancel')} confirmLabel={t('draft.absent')}
          danger={false} onClose={() => { change() }} onConfirm={() => { change(); commands.confirmUnpublished(key, draft.sessionId) }}>
          <strong>{key.repository} {item.reference}</strong>
          <p>{t('draft.uncertain')}</p>
          {t('draft.verifyHint')}
        </ConfirmDialog>
      )}
      {mode === 'remove' && (
        <ConfirmDialog title={t('draft.removeTitle')} closeLabel={t('close')} cancelLabel={t('cancel')} confirmLabel={t('draft.remove')}
          onClose={() => { change() }} onConfirm={() => { change(); commands.dismissReview(key) }}>
          {t('draft.removeHint')}
        </ConfirmDialog>
      )}
      {!published && !draft.unconfirmed && (editing || mode === 'preview') && (
        <Dialog size="md" closeLabel={t('close')} title={t(editing ? 'draft.editTitle' : 'draft.previewTitle')}
          onClose={() => { change() }} footer={<>
            <Button variant="ghost" disabled={posting} onClick={() => { change() }}>{t('draft.back')}</Button>
            {editing ? (
              <Button variant="primary" disabled={!text.trim()} onClick={() => { change('preview') }}>{t('draft.preview')}</Button>
            ) : <>
              <Button variant="ghost" disabled={posting} onClick={() => { change('edit') }}>{t('draft.edit')}</Button>
              <Button variant="primary" disabled={!canPost} loading={posting}
                onClick={() => { void publish() }}>{t('draft.publish')}</Button>
            </>}
          </>}>
          <div className={css.preview}>
            <div>
              <strong><bdi>{key.repository}</bdi> <bdi>{item.reference}</bdi></strong>
              <div className={css.hint}>{t('draft.identity', { account, source: item.source })}</div>
            </div>
            {editing ? <>
              <pre className={css.raw}>{prefix}</pre>
              <textarea rows={10} className={css.editor} aria-label={t('draft.body')} autoFocus value={text}
                onChange={(event) => { commands.editReview(key, event.target.value) }} />
              {!text.trim() && <div role="status">{t('draft.empty')}</div>}
              {text !== original && <Button size="xs" variant="ghost" onClick={() => { commands.editReview(key, original) }}>
                {t('draft.restore')}
              </Button>}
            </> : <>
              <Button size="xs" variant="ghost" disabled={posting} onClick={() => { setRaw(!raw) }}>
                {t(raw ? 'draft.rendered' : 'draft.markdown')}
              </Button>
              {raw ? <pre className={css.raw}>{body}</pre> : <ReviewBody text={body} t={t} />}
              {comments.length > 0 && (
                <div className={css.lines}>
                  <strong>{t('draft.inline')}</strong>
                  {comments.map(comment => (
                    <div key={JSON.stringify([comment.path, comment.line, comment.body])}>
                      <code dir="ltr">{comment.path}:{comment.line}</code>
                      <pre className={css.raw}>{comment.body}</pre>
                    </div>
                  ))}
                  <Checkbox checked={include} disabled={busy} label={t('draft.include', { count: String(comments.length) })}
                    onChange={(checked) => { setConfirmed(checked ? signature : undefined) }} />
                </div>
              )}
              {!include && !reason && <div className={css.hint}>{t('draft.bodyOnly')}</div>}
            </>}
            {reason && <div role="status">{reason}</div>}
            {failed && <ErrorBar onDismiss={() => { setFailed(false) }}>{model.failure ? hostText(model.failure.message, t) : t('action.failed')}</ErrorBar>}
          </div>
        </Dialog>
      )}
    </section>
  )
}
