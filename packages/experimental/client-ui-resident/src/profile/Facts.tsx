import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ResidentFactView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ResidentProfilePort } from '../client/port.ts'
import { Failure } from './Failure.tsx'
import { failureMessage, formatTime, MAX_REASON_LENGTH, validReason, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Facts requested per page. */
export const FACT_PAGE_SIZE = 20

interface FactList {
  /** Loaded facts in recall order. */
  readonly items: readonly ResidentFactView[]
  /** Cursor of the next page, absent on the last page. */
  readonly next: string | undefined
  /** Whether the first page has arrived. */
  readonly loaded: boolean
  /** Whether a page request is running. */
  readonly loading: boolean
  /** Failure of the last page request. */
  readonly failure: FailureMessage | null
}

/** One page request; a new `nonce` repeats the request for the same cursor, which is how a failed page is retried. */
interface PageRequest {
  /** Cursor after which the page starts, absent for the first page. */
  readonly after: string | undefined
  /** Increases with every request. */
  readonly nonce: number
}

/** Element that takes focus once the next render has drawn it. */
type FocusTarget = { readonly kind: 'fact'; readonly id: string } | { readonly kind: 'notice' }

const EMPTY: FactList = { items: [], next: undefined, loaded: false, loading: true, failure: null }

/** Props of the facts section. */
export interface FactsProps {
  /** The resident whose facts to show. */
  readonly residentId: string
  /** Remote port. */
  readonly port: ResidentProfilePort
  /** Translator. */
  readonly t: ProfileTranslate
}

/**
 * Page through the current facts of a resident and let a member mark a fact wrong.
 * @param props - the resident, the Remote port, and the translator.
 * @returns the facts section.
 */
export function Facts({ residentId, port, t }: FactsProps): ReactNode {
  const [query, setQuery] = useState('')
  const [list, setList] = useState<FactList>(EMPTY)
  const [request, setRequest] = useState<PageRequest>({ after: undefined, nonce: 0 })
  const [correcting, setCorrecting] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<'facts.corrected' | 'facts.gone' | null>(null)
  const [correctionFailure, setCorrectionFailure] = useState<FailureMessage | null>(null)
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const factButtons = useRef(new Map<string, HTMLButtonElement>())
  // The request is state so the first page, "load more", and every retry share one cancellable request path.
  useEffect(() => {
    const controller = new AbortController()
    setList(previous => ({ ...previous, loading: true, failure: null }))
    const page = { residentId, limit: FACT_PAGE_SIZE, ...(request.after === undefined ? {} : { after: request.after }) }
    void port.listFacts(page, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setList(previous => result.ok
          ? { items: [...previous.items, ...result.value.items], next: result.value.next, loaded: true, loading: false, failure: null }
          : { ...previous, loaded: true, loading: false, failure: failureMessage(result.error) })
      }, () => {
        if (!controller.signal.aborted) setList(previous => ({ ...previous, loaded: true, loading: false, failure: { key: 'error.transport' } }))
      })
    return () => { controller.abort() }
  }, [port, residentId, request])
  useEffect(() => {
    if (correcting !== null) reasonRef.current?.focus()
  }, [correcting])
  useEffect(() => {
    if (focusTarget === null) return
    if (focusTarget.kind === 'notice') noticeRef.current?.focus()
    else factButtons.current.get(focusTarget.id)?.focus()
    setFocusTarget(null)
  }, [focusTarget])
  const open = (id: string): void => {
    setCorrecting(id); setReason(''); setNotice(null); setCorrectionFailure(null)
  }
  const close = (fact: ResidentFactView): void => {
    setCorrecting(null)
    setFocusTarget({ kind: 'fact', id: fact.id })
  }
  const trackButton = (id: string, node: HTMLButtonElement | null): void => {
    if (node === null) factButtons.current.delete(id)
    else factButtons.current.set(id, node)
  }
  const retry = (): void => { setRequest(previous => ({ after: previous.after, nonce: previous.nonce + 1 })) }
  const onKeyDown = (event: KeyboardEvent, fact: ResidentFactView): void => {
    if (event.key !== 'Escape' || busy || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    close(fact)
  }
  const confirm = async (fact: ResidentFactView): Promise<void> => {
    setNotice(null); setCorrectionFailure(null)
    setBusy(true)
    const result = await port.correctFact({ residentId, factId: fact.id, reason: reason.trim() }).catch(() => undefined)
    setBusy(false)
    if (result === undefined) { setCorrectionFailure({ key: 'error.transport' }); return }
    if (result.ok || result.error.code === 'resident-profile/fact-not-found') {
      const index = visibleFacts.findIndex(item => item.id === fact.id)
      const following = visibleFacts[index + 1]
      setFocusTarget(following === undefined ? { kind: 'notice' } : { kind: 'fact', id: following.id })
      setList(previous => ({ ...previous, items: previous.items.filter(item => item.id !== fact.id) }))
      setNotice(result.ok ? 'facts.corrected' : 'facts.gone')
      setCorrecting(null)
      return
    }
    setCorrectionFailure(failureMessage(result.error))
  }
  const needle = query.trim().toLocaleLowerCase()
  const visibleFacts = list.items.filter(fact => fact.id === correcting
    || [fact.statement, ...fact.entities].some(text => text.toLocaleLowerCase().includes(needle)))
  return (
    <section className={css.section} aria-labelledby="resident-facts">
      <div className={css.memoryPolicy}>
        <h3 className={css.heading}>{t('facts.governance')}</h3>
        <p className={css.secondary}>{t('facts.governanceDescription')}</p>
      </div>
      <div className={css.sectionHead}>
        <h3 id="resident-facts" className={css.heading}>{t('facts.title')}</h3>
        {list.items.length === 0 ? null : <input type="search" className={css.search}
          aria-label={t('facts.search')} placeholder={t('facts.search')} value={query}
          onChange={(event) => { setQuery(event.target.value) }} />}
      </div>
      {notice === null ? null : <p ref={noticeRef} tabIndex={-1} className={css.notice} role="status">{t(notice)}</p>}
      {list.failure === null
        ? null
        : (
          <div className={css.failureRow}>
            <Failure t={t} message={list.failure} />
            <button type="button" className={css.button} onClick={retry}>{t('facts.retry')}</button>
          </div>
        )}
      {list.loaded && visibleFacts.length === 0 && list.failure === null
        ? <p className={css.empty}>{t(needle === '' ? 'facts.empty' : 'facts.noMatches')}</p>
        : (
          <ul className={css.list}>
            {visibleFacts.map(fact => (
              <li key={fact.id} className={css.fact}>
                <p className={css.statement}>{fact.statement}</p>
                <p className={css.secondary}>
                  {t('facts.validFrom', { time: formatTime(fact.validFrom) })} · {t('facts.trust', { trust: t(`trust.${fact.trust}`) })}
                  {fact.entities.length === 0 ? null : ` · ${t('facts.entities', { entities: fact.entities.join(', ') })}`}
                </p>
                <p className={css.sourceEvent}>{t('facts.sourceEvent', { session: fact.source.session, seq: fact.source.seq })}</p>
                {correcting === fact.id
                  ? (
                    <form
                      className={css.form}
                      onSubmit={(event) => { event.preventDefault(); void confirm(fact) }}
                      onKeyDown={(event) => { onKeyDown(event, fact) }}
                    >
                      <label className={css.field}>
                        <span>{t('facts.reason')}</span>
                        <textarea
                          ref={reasonRef}
                          className={css.input}
                          value={reason}
                          maxLength={MAX_REASON_LENGTH}
                          placeholder={t('facts.reasonHint', { max: MAX_REASON_LENGTH })}
                          onChange={(event) => { setReason(event.target.value) }}
                        />
                      </label>
                      {correctionFailure === null ? null : <Failure t={t} message={correctionFailure} />}
                      <div className={css.actions}>
                        <button type="submit" className={css.button} disabled={busy || !validReason(reason)}>{t('facts.confirm')}</button>
                        <button type="button" className={css.button} disabled={busy} onClick={() => { close(fact) }}>{t('facts.cancel')}</button>
                      </div>
                    </form>
                  )
                  : (
                    <button
                      type="button"
                      ref={(node) => { trackButton(fact.id, node) }}
                      className={css.button}
                      aria-label={t('facts.markWrongFor', { statement: fact.statement })}
                      onClick={() => { open(fact.id) }}
                    >
                      {t('facts.markWrong')}
                    </button>
                  )}
              </li>
            ))}
          </ul>
        )}
      {list.loading ? <p className={css.empty} role="status">{t('facts.loading')}</p> : null}
      {list.next === undefined || list.loading
        ? null
        : <button type="button" className={css.button} onClick={() => { setRequest(previous => ({ after: list.next, nonce: previous.nonce + 1 })) }}>{t('facts.more')}</button>}
    </section>
  )
}
