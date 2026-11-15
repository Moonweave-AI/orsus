/** Goals page with native disclosure navigation, typed progress, and accessible measurement history. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import { failureKey, ownerId, sparkline, targetValue, type GoalsTranslate } from './model.ts'
import type { GoalsKey } from './locales.ts'
import type { GoalsPort } from './port.ts'
import type { GoalsKeyResult, GoalsNode, GoalsView } from './types.ts'
import css from './Goals.module.css'

/** Port injected by the registration owner. */
export interface GoalsInjected {
  readonly port: GoalsPort
}

/** Goals component's injected port and localized copy. */
export interface GoalsProps extends GoalsInjected {
  /** Root objectives above which off-screen objectives skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  readonly t: GoalsTranslate
  /** Aborted when the member or their current permissions change. */
  readonly accessSignal?: AbortSignal
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly failure: GoalsKey; readonly busy: boolean }
  | { readonly status: 'ready'; readonly view: GoalsView; readonly busy: boolean; readonly failure?: GoalsKey }

/**
 * Display the objective tree. Failed reloads retain the previous view and expose Retry.
 * Obsolete requests are aborted and cannot replace newer data or report an obsolete failure.
 * @param props - read-only Remote port and translator.
 * @returns localized Goals page.
 */
export function Goals({ port, t, longListThreshold, accessSignal }: GoalsProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (failure: GoalsKey): void => {
      if (signal.aborted) return
      setLoad(current => current.status === 'ready' && failure === 'error.generic'
        ? { ...current, busy: false, failure }
        : { status: 'failed', busy: false, failure })
    }
    void port.getTree(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', view: result.value, busy: false })
      else fail(failureKey(result.error))
    }, () => { fail('error.generic') })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])
  const reload = (): void => { setAttempt(value => value + 1) }
  if (load.status === 'loading') {
    return <div className={`${css.page} ${css.loading}`} role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
  }
  return (
    <article className={css.page}>
      <header className={css.heading}>
        <h1>{t('panel')}</h1>
        <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('refresh')}</Button>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
        </div>
      )}
      {load.status !== 'ready' ? null : (
        <>
          {load.view.northStar === undefined ? null : (
            <section className={css.northStar}>
              <h2>{load.view.northStar.title}</h2><p>{load.view.northStar.statement}</p>
            </section>
          )}
          {load.view.roots.length === 0 ? <p>{t('empty')}</p> : (
            <ul className={css.tree} aria-label={t('tree')} data-long={longAttribute(load.view.roots.length, threshold)}>
              {load.view.roots.map(node => <Objective key={node.id} node={node} t={t} />)}
            </ul>
          )}
        </>
      )}
    </article>
  )
}

function Objective({ node, t }: { readonly node: GoalsNode; readonly t: GoalsTranslate }): ReactNode {
  const id = ownerId(node.owner)
  const owner = t(`owner.${node.owner.kind}`, { id })
  return (
    <li className={css.node}>
      <details open>
        <summary className={css.summary}>
          <span className={css.title}>{node.title}</span>
          <span>{t(`state.${node.state}`)}</span>
        </summary>
        <div className={css.body}>
          <div className={css.owner}>
            <span className={css.avatar} aria-hidden="true">{id.slice(0, 2).toUpperCase()}</span><span>{owner}</span>
          </div>
          <Progress title={node.title} value={node.progress} t={t} />
          {node.keyResults.length === 0 ? <p>{t('noResults')}</p> : (
            <ul className={css.results}>
              {node.keyResults.map(result => <KeyResult key={result.id} result={result} t={t} />)}
            </ul>
          )}
          {node.children.length === 0 ? null : (
            <ul className={css.tree}>
              {node.children.map(child => <Objective key={child.id} node={child} t={t} />)}
            </ul>
          )}
        </div>
      </details>
    </li>
  )
}

function Progress({ title, value, t }: { readonly title: string; readonly value: number; readonly t: GoalsTranslate }): ReactNode {
  return (
    <div className={css.progress}>
      <progress aria-label={title} value={value} max={1} />
      <span>{t('progress', { percent: Math.round(value * 100) })}</span>
    </div>
  )
}

function KeyResult({ result, t }: { readonly result: GoalsKeyResult; readonly t: GoalsTranslate }): ReactNode {
  const segments = sparkline(result.history)
  return (
    <li className={css.result}>
      <h3>{result.title}</h3>
      <p>{t(`target.${result.target.kind}`)} · {targetValue(result, t)}</p>
      {result.state !== 'source-missing' ? null : <p className={css.warning}>{t('measurement.source-missing')}</p>}
      <Progress title={result.title} value={result.progress} t={t} />
      {segments.length === 0 ? null : (
        <svg className={css.sparkline} viewBox="0 0 100 24" aria-hidden="true">
          {segments.map((points, index) => (
            <g key={index}>
              <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
              {points.split(' ').map((point, pointIndex) => {
                const [cx, cy] = point.split(',')
                return <circle key={pointIndex} cx={cx} cy={cy} r="1" fill="currentColor" />
              })}
            </g>
          ))}
        </svg>
      )}
      <details className={css.history}>
        <summary>{t('history', { title: result.title })}</summary>
        {result.history.length === 0 ? <p>{t('history.empty')}</p> : (
          <ol className={css.samples}>
            {result.history.map((point, index) => (
              <li key={index}>
                {t('history.sample', {
                  at: new Date(point.at).toLocaleString(), value: point.value, state: t(`measurement.${point.state}`),
                })}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  )
}
