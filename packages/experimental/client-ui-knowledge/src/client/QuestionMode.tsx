/** Knowledge question history mounted inside the command palette. */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import {
  Button, EntityRichText, IconChevronRightOutlineRegular, IconCopyOutlineRegular, Illustration, Tooltip, isComposingKey, kit,
  writeClipboard,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { KnowledgeAnswer, KnowledgeCitation } from '../types.ts'
import { formatCleanMemoryText } from '../text-sanitize.ts'
import type { KnowledgeKey, NS } from './locales.ts'
import type { QuestionThread } from './question-thread.ts'
import css from './QuestionMode.module.css'

/** Translator for the knowledge namespace. */
export type KnowledgeTranslate = TranslateNS<typeof NS>

type Destination = { readonly pageId: string; readonly revisionId?: string } | Extract<KnowledgeCitation, { kind: 'session' }>
type OpenDestination = (spaceId: string, destination: Destination, signal: AbortSignal) => Promise<void>

interface QuestionModeProps {
  readonly text: string
  readonly thread: QuestionThread
  readonly t: KnowledgeTranslate
  readonly setText: (text: string) => void
  readonly close: () => void
  readonly open: OpenDestination
}

const examples = ['example.onboarding', 'example.launch', 'example.expenses'] as const

/**
 * Render question suggestions and the current authorized conversation.
 * @param props - palette input and navigation actions plus the current member's thread.
 * @returns the question panel.
 */
export function QuestionMode({ text, thread, t, setText, close, open }: QuestionModeProps): ReactElement {
  const turns = useSyncExternalStore(thread.subscribe, thread.getSnapshot)
  const root = useRef<HTMLElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const navigation = useRef<AbortController>()
  const [notice, setNotice] = useState<KnowledgeKey>()
  const [opening, setOpening] = useState(false)

  const submit = (question: string): void => {
    setNotice(undefined)
    setText('')
    void thread.ask(question)
  }

  useEffect(() => {
    const dialog = root.current?.closest<HTMLElement>('[role="dialog"]')
    const onKey = (event: KeyboardEvent): void => {
      if (isComposingKey(event) || event.shiftKey || event.defaultPrevented) return
      if (!(event.target instanceof HTMLInputElement) || !event.target.hasAttribute('data-modal-autofocus')) return
      if (event.key === 'ArrowDown') {
        const action = root.current?.querySelector<HTMLElement>('button:not(:disabled), summary')
        if (action !== null && action !== undefined) {
          event.preventDefault()
          action.focus()
        }
      } else if (event.key === 'Enter' && text.trim() !== '') {
        event.preventDefault()
        submit(text)
      }
    }
    dialog?.addEventListener('keydown', onKey)
    return () => { dialog?.removeEventListener('keydown', onKey) }
  })

  useEffect(() => {
    const latest = end.current
    if (latest !== null && typeof latest.scrollIntoView === 'function') latest.scrollIntoView({ block: 'nearest' })
  }, [turns.length])

  useEffect(() => () => { navigation.current?.abort() }, [])

  const openTarget = async (spaceId: string, target: Destination): Promise<void> => {
    if (navigation.current !== undefined) return
    const operation = new AbortController()
    navigation.current = operation
    setOpening(true)
    setNotice(undefined)
    try {
      await open(spaceId, target, operation.signal)
      if (!operation.signal.aborted) close()
    } catch {
      if (!operation.signal.aborted) setNotice('error.open')
    } finally {
      navigation.current = undefined
      if (!operation.signal.aborted) setOpening(false)
    }
  }

  const copy = async (answer: KnowledgeAnswer): Promise<void> => {
    setNotice(await writeClipboard(answer.answer) ? 'copied' : 'error.copy')
  }

  return (
    <section className={css.panel} aria-label={t('aria.question')} ref={root}>
      {turns.length === 0 ? (
        <div className={css.intro}>
          <Illustration variant="signals" size={96} />
          <h3>{t('empty.title')}</h3>
          <p>{t('empty.body')}</p>
          <p className={css.try}>{t('try')}</p>
          <div className={css.examples}>
            {examples.map(key => <button key={key} type="button" onClick={() => { submit(t(key)) }}>{t(key)}<IconChevronRightOutlineRegular size={12} aria-hidden="true" /></button>)}
          </div>
          {text.trim() !== '' && <Button size="sm" variant="ghost" onClick={() => { submit(text) }}>{t('hint')}</Button>}
        </div>
      ) : (
        <>
          <div className={css.thread}>
            {turns.map(turn => (
              <article key={turn.id} className={css.entry}>
                <p className={css.question}><EntityRichText text={turn.question} /></p>
                <div className={css.assistant}>
                  <kit.PersonAvatar id="knowledge-assistant" kind="agent" size={24} name={t('assistant')} />
                  <div className={css.response}>
                    <strong>{t('assistant')}</strong>
                    {turn.phase === 'asking' && <div className={css.sheen} role="status" aria-busy="true"><i /><i /><i /><span>{t('asking')}</span></div>}
                    {turn.phase === 'failed' && (
                      <div className={css.failure} role="alert">
                        {t(turn.error)}
                        <Button size="sm" variant="ghost" onClick={() => { void thread.ask(turn.question, turn.id) }}>{t('retry')}</Button>
                      </div>
                    )}
                    {turn.phase === 'ready' && (
                      <>
                        <CitedAnswer answer={turn.answer} opening={opening} t={t}
                          open={(target) => { void openTarget(turn.answer.spaceId, target) }} />
                        {turn.answer.sessionSearchDisabled === true && <p className={css.notice}>{t('sources.sessionDisabled')}</p>}
                        {turn.answer.citations.length > 0 && (
                          <div className={css.actions}>
                            <Button size="sm" variant="ghost" disabled={turn.busy || opening} onClick={() => {
                              if (turn.saved !== undefined) void openTarget(turn.answer.spaceId, { pageId: turn.saved })
                              else void thread.commit(turn.id, 'page')
                            }}>{t(turn.saved === undefined ? 'save' : 'openPage')}</Button>
                            <Button size="sm" variant="ghost" disabled={turn.busy || opening} onClick={() => {
                              if (turn.task !== undefined) void openTarget(turn.answer.spaceId, { pageId: turn.task })
                              else void thread.commit(turn.id, 'task')
                            }}>{t(turn.task === undefined ? 'task' : 'openTask')}</Button>
                            <Tooltip label={t('copy')}>
                              <Button size="sm" variant="ghost" icon={<IconCopyOutlineRegular size={14} />} aria-label={t('copy')}
                                onClick={() => { void copy(turn.answer) }} />
                            </Tooltip>
                          </div>
                        )}
                        {turn.error !== undefined && <p className={css.failure} role="alert">{t(turn.error)}</p>}
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))}
            <div ref={end} />
          </div>
          {notice !== undefined && <p className={css.notice} role={notice.startsWith('error.') ? 'alert' : 'status'}>{t(notice)}</p>}
          <div className={css.footer}>
            {text.trim() === '' ? <span>{t('followUp')}</span> : <Button size="sm" variant="ghost" onClick={() => { submit(text) }}>{t('hint')}</Button>}
            <Button size="sm" variant="ghost" disabled={opening} onClick={() => {
              thread.clear()
              setNotice(undefined)
              setText('')
            }}>{t('clear')}</Button>
          </div>
        </>
      )}
    </section>
  )
}

function CitedAnswer({ answer, opening, open, t }: {
  readonly answer: KnowledgeAnswer
  readonly opening: boolean
  readonly open: (destination: Destination) => void
  readonly t: KnowledgeTranslate
}): ReactElement {
  const sources = useRef<HTMLDetailsElement>(null)
  const rows = useRef(new Map<KnowledgeCitation, HTMLLIElement>())
  const reveal = (citation: KnowledgeCitation): void => {
    if (sources.current === null) return
    sources.current.open = true
    const row = rows.current.get(citation)
    row?.focus()
    if (row !== undefined && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }
  return (
    <>
      <div className={css.answer} role="status" aria-label={t('aria.answer')}>
        {answer.citations.length !== 0 ? answer.citations.map((citation, index) => (
          <p key={citationKey(citation)}>
            <EntityRichText text={formatCleanMemoryText(citation.excerpt, { preserveEntityLinks: true })} />{' '}
            <button className={css.number} type="button" onClick={() => { reveal(citation) }} aria-label={t('citation.jump', { number: index + 1 })}>{index + 1}</button>
          </p>
        )) : <p><EntityRichText text={formatCleanMemoryText(answer.answer, { preserveEntityLinks: true }) || t('none')} /></p>}
      </div>
      {answer.citations.length > 0 && (
        <details ref={sources} className={css.sources}>
          <summary>{t('sources', { count: answer.citations.length })}</summary>
          <ol aria-label={t('aria.citations')}>
            {answer.citations.map((citation, index) => {
              const contents = <><span className={css.number} aria-hidden="true">{index + 1}</span><span>
                <strong>{citationLabel(citation, t)} <small>{t(`source.${citation.kind}`)}</small></strong>
                <span className={css.snippet}>
                  <EntityRichText
                    text={formatCleanMemoryText(citation.excerpt, { preserveEntityLinks: true })}
                    interactive={false}
                  />
                </span>
              </span></>
              return <li key={citationKey(citation)} tabIndex={-1} ref={(row) => {
                if (row !== null) rows.current.set(citation, row)
                else rows.current.delete(citation)
              }}>
                {citation.kind === 'fact' ? <div className={css.sourceRow}>{contents}</div> :
                  <button className={css.sourceRow} type="button" disabled={opening} onClick={() => { open(citation) }}>{contents}</button>}
              </li>
            })}
          </ol>
        </details>
      )}
    </>
  )
}

function citationKey(citation: KnowledgeCitation): string {
  if (citation.kind === 'page') return `page:${citation.pageId}:${citation.revisionId}`
  if (citation.kind === 'session') return `session:${citation.sessionId}:${String(citation.seq)}`
  return `fact:${citation.factId}`
}

function citationLabel(citation: KnowledgeCitation, t: KnowledgeTranslate): string {
  if (citation.kind === 'page') return citation.title ?? t('citation.page', { pageId: citation.pageId, revisionId: citation.revisionId })
  if (citation.kind === 'session') return t('citation.session', { sessionId: citation.sessionId, seq: citation.seq })
  return t('citation.fact', { factId: citation.factId })
}
