/** Question mode mounted inside the command palette. */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { KnowledgeAnswer, KnowledgeCitation } from '../types.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey, NS } from './locales.ts'
import type { KnowledgePort } from './port.ts'
import css from './QuestionMode.module.css'

/** Translator for the knowledge namespace. */
export type KnowledgeTranslate = TranslateNS<typeof NS>

type Phase = 'idle' | 'asking' | 'ready' | 'failed'

/**
 * Ask, show citations, and offer save or task actions.
 * Changing the text drops any in-flight result.
 * @param props.text - text after the mode prefix.
 * @param props.port - `knowledgePage` Remote port.
 * @param props.t - knowledge dictionary.
 * @param props.scope - current Space access lifetime.
 * @returns the question panel.
 */
export function QuestionMode({ text, port, t, scope }: {
  readonly text: string
  readonly port: KnowledgePort
  readonly t: KnowledgeTranslate
  readonly scope?: AbortSignal
}): ReactElement {
  const [phase, setPhase] = useState<Phase>('idle')
  const [answer, setAnswer] = useState<KnowledgeAnswer | undefined>(undefined)
  const [notice, setNotice] = useState<KnowledgeKey | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const requestId = useRef(0)
  const flight = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    requestId.current += 1
    flight.current?.abort()
    flight.current = undefined
    setPhase('idle')
    setAnswer(undefined)
    setNotice(undefined)
    setBusy(false)
    return () => {
      requestId.current += 1
      flight.current?.abort()
    }
  }, [text])

  const ask = (): void => {
    const id = requestId.current + 1
    requestId.current = id
    flight.current?.abort()
    const controller = new AbortController()
    const pending = scope === undefined ? controller.signal : AbortSignal.any([scope, controller.signal])
    flight.current = controller
    setPhase('asking')
    setAnswer(undefined)
    setNotice(undefined)
    void port.ask({ question: text }, pending).then((result) => {
      if (requestId.current !== id || pending.aborted) return
      if (result.ok) {
        setAnswer(result.value)
        setPhase('ready')
        return
      }
      setNotice(failureKey(result.error))
      setPhase('failed')
    }, () => {
      if (requestId.current !== id || pending.aborted) return
      setNotice('error.generic')
      setPhase('failed')
    })
  }

  const commit = (kind: 'page' | 'task', threadId: string): void => {
    const id = requestId.current
    setBusy(true)
    setNotice(undefined)
    const call = kind === 'page' ? port.saveAsPage({ threadId }, scope) : port.makeTask({ threadId }, scope)
    void call.then((result) => {
      if (requestId.current !== id || scope?.aborted === true) return
      setNotice(result.ok ? (kind === 'page' ? 'saved' : 'taskCreated') : failureKey(result.error))
    }, () => {
      if (requestId.current !== id || scope?.aborted === true) return
      setNotice('error.generic')
    }).finally(() => {
      if (requestId.current === id) setBusy(false)
    })
  }

  const askDisabled = busy || phase === 'asking' || text.trim() === ''

  return (
    <section className={css.panel} aria-label={t('aria.question')}>
      {text.trim() === '' && phase === 'idle' && <p className={css.notice} role="status">{t('empty')}</p>}
      <Button variant="primary" size="sm" disabled={askDisabled} onClick={ask}>{t('ask')}</Button>
      {phase === 'asking' && (
        <p className={css.status} role="status"><StateDot state="ongoing" />{t('asking')}</p>
      )}
      <div role="status" aria-label={t('aria.answer')}>
        {answer === undefined ? null : <p className={css.answer}>{answer.answer}</p>}
      </div>
      {answer !== undefined && (
        <>
          {answer.citations.length > 0 && (
            <ul className={css.citations} aria-label={t('aria.citations')}>
              {answer.citations.map(citation => (
                <li key={citationKey(citation)}>{citationLabel(citation, t)}</li>
              ))}
            </ul>
          )}
          <div className={css.actions}>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { commit('page', answer.threadId) }}>{t('save')}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { commit('task', answer.threadId) }}>{t('task')}</Button>
          </div>
        </>
      )}
      {notice !== undefined && (
        <p className={css.notice} role={notice.startsWith('error.') ? 'alert' : 'status'}>{t(notice)}</p>
      )}
    </section>
  )
}

function citationKey(citation: KnowledgeCitation): string {
  if (citation.kind === 'page') return `page:${citation.pageId}:${citation.revisionId}`
  if (citation.kind === 'session') return `session:${citation.sessionId}:${String(citation.seq)}`
  return `fact:${citation.factId}`
}

function citationLabel(citation: KnowledgeCitation, t: KnowledgeTranslate): string {
  if (citation.kind === 'page') return t('citation.page', { pageId: citation.pageId, revisionId: citation.revisionId })
  if (citation.kind === 'session') return t('citation.session', { sessionId: citation.sessionId, seq: citation.seq })
  return t('citation.fact', { factId: citation.factId })
}
