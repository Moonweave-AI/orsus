import { useEffect, useState, type ReactNode } from 'react'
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
  const [list, setList] = useState<FactList>(EMPTY)
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [correcting, setCorrecting] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<'facts.corrected' | 'facts.gone' | null>(null)
  const [correctionFailure, setCorrectionFailure] = useState<FailureMessage | null>(null)
  // The cursor is state so that "load more" and the first page share one cancellable request path.
  useEffect(() => {
    const controller = new AbortController()
    setList(previous => ({ ...previous, loading: true, failure: null }))
    void port.listFacts({ residentId, limit: FACT_PAGE_SIZE, ...(cursor === undefined ? {} : { after: cursor }) }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setList(previous => result.ok
          ? { items: [...previous.items, ...result.value.items], next: result.value.next, loaded: true, loading: false, failure: null }
          : { ...previous, loaded: true, loading: false, failure: failureMessage(result.error) })
      })
    return () => { controller.abort() }
  }, [port, residentId, cursor])
  const open = (id: string): void => {
    setCorrecting(id); setReason(''); setNotice(null); setCorrectionFailure(null)
  }
  const close = (): void => { setCorrecting(null) }
  const confirm = async (fact: ResidentFactView): Promise<void> => {
    setBusy(true)
    const result = await port.correctFact({ residentId, factId: fact.id, reason: reason.trim() })
    setBusy(false)
    if (result.ok || result.error.code === 'resident-profile/fact-not-found') {
      setList(previous => ({ ...previous, items: previous.items.filter(item => item.id !== fact.id) }))
      setNotice(result.ok ? 'facts.corrected' : 'facts.gone')
      setCorrecting(null)
      return
    }
    setCorrectionFailure(failureMessage(result.error))
  }
  return (
    <section className={css.section} aria-labelledby="resident-facts">
      <h3 id="resident-facts" className={css.heading}>{t('facts.title')}</h3>
      {notice === null ? null : <p className={css.notice} role="status">{t(notice)}</p>}
      {list.failure === null ? null : <Failure t={t} message={list.failure} />}
      {list.loaded && list.items.length === 0 && list.failure === null
        ? <p className={css.empty}>{t('facts.empty')}</p>
        : (
          <ul className={css.list}>
            {list.items.map(fact => (
              <li key={fact.id} className={css.fact}>
                <p className={css.statement}>{fact.statement}</p>
                <p className={css.secondary}>
                  {t('facts.validFrom', { time: formatTime(fact.validFrom) })} · {t('facts.trust', { trust: t(`trust.${fact.trust}`) })}
                  {fact.entities.length === 0 ? null : ` · ${t('facts.entities', { entities: fact.entities.join(', ') })}`}
                </p>
                {correcting === fact.id
                  ? (
                    <form
                      className={css.form}
                      onSubmit={(event) => { event.preventDefault(); void confirm(fact) }}
                    >
                      <label className={css.field}>
                        <span>{t('facts.reason')}</span>
                        <textarea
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
                        <button type="button" className={css.button} disabled={busy} onClick={close}>{t('facts.cancel')}</button>
                      </div>
                    </form>
                  )
                  : (
                    <button
                      type="button"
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
        : <button type="button" className={css.button} onClick={() => { setCursor(list.next) }}>{t('facts.more')}</button>}
    </section>
  )
}
