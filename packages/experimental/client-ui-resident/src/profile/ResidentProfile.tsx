import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ResidentProfilePort } from '../client/port.ts'
import type { ResidentProfileOwnerProps } from '../client/slots.ts'
import { CharterDraft } from './CharterDraft.tsx'
import { Facts } from './Facts.tsx'
import { Failure } from './Failure.tsx'
import { failureMessage, formatTime, matrixRows, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Port supplied by the registration owner. */
export interface ResidentProfileInjected {
  /** The `residentProfile` Remote namespace. */
  readonly port: ResidentProfilePort
}

/** Props of the occupant of `resident.profile`: the owner props, the injected port, and the translator. */
export interface ResidentProfileProps extends ResidentProfileOwnerProps, ResidentProfileInjected {
  /** Translate in the resident profile namespace. */
  readonly t: ProfileTranslate
}

type Load =
  | { readonly status: 'loading'; readonly residentId: string }
  | { readonly status: 'failed'; readonly residentId: string; readonly message: FailureMessage }
  | { readonly status: 'ready'; readonly residentId: string; readonly profile: ResidentProfileView }

/**
 * Show the charter, duties, autonomy matrix, threads, and current facts of one resident, and send fact corrections
 * and charter drafts through the controller.
 * @param props - the resident id, the Remote port, and the translator.
 * @returns the profile page, or an in-place loading or failure notice.
 */
export function ResidentProfile({ residentId, port, t }: ResidentProfileProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading', residentId })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: 'loading', residentId })
    void port.getProfile({ residentId }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setLoad(result.ok
        ? { status: 'ready', residentId, profile: result.value }
        : { status: 'failed', residentId, message: failureMessage(result.error) })
    })
    return () => { controller.abort() }
  }, [port, residentId, attempt])
  const retry = useCallback(() => { setAttempt(value => value + 1) }, [])
  // A result for the previous resident is never drawn under the new prop, not even for the commit before the effect runs.
  if (load.residentId !== residentId || load.status === 'loading') return <p className={css.status} role="status">{t('profile.loading')}</p>
  if (load.status === 'failed') {
    return (
      <div className={css.status}>
        <Failure t={t} message={load.message} />
        <button type="button" className={css.button} onClick={retry}>{t('profile.retry')}</button>
      </div>
    )
  }
  return <Loaded key={load.profile.residentId} profile={load.profile} port={port} t={t} />
}

interface LoadedProps extends ResidentProfileInjected {
  readonly profile: ResidentProfileView
  readonly t: ProfileTranslate
}

function Loaded({ profile, port, t }: LoadedProps): ReactNode {
  const { charter } = profile
  return (
    <article className={css.profile} aria-label={t('profile.label')}>
      <header className={css.header}>
        <span className={css.avatar} data-kind="agent" aria-hidden="true">{Array.from(profile.name)[0] ?? ''}</span>
        <div className={css.identity}>
          <h2 className={css.name} title={profile.name}>{profile.name}</h2>
          <p className={css.meta}>
            <span data-state={profile.state}>{t(`profile.state.${profile.state}`)}</span>
            <span>{t('profile.revision', { revision: profile.revision })}</span>
          </p>
        </div>
      </header>
      <section className={css.section} aria-labelledby="resident-charter">
        <h3 id="resident-charter" className={css.heading}>{t('charter.title')}</h3>
        <dl className={css.fields}>
          <dt>{t('charter.role')}</dt>
          <dd>{charter.role.title}</dd>
          <dt>{t('charter.purpose')}</dt>
          <dd>{charter.purpose === '' ? t('charter.none') : charter.purpose}</dd>
          <dt>{t('charter.accountabilities')}</dt>
          <dd>
            {charter.accountabilities.length === 0
              ? t('charter.none')
              : <ul className={css.list}>{charter.accountabilities.map((line, index) => <li key={`${index}:${line}`}>{line}</li>)}</ul>}
          </dd>
        </dl>
      </section>
      <section className={css.section} aria-labelledby="resident-duties">
        <h3 id="resident-duties" className={css.heading}>{t('duties.title')}</h3>
        {profile.duties.length === 0
          ? <p className={css.empty}>{t('duties.empty')}</p>
          : (
            <ul className={css.list}>
              {profile.duties.map(duty => (
                <li key={duty.id} className={css.row}>
                  <span className={css.primary}>{duty.id}</span>
                  <span className={css.secondary}>
                    {t('duties.meta', { kind: t(`duties.kind.${duty.kind}`), output: t(`duties.output.${duty.output}`), max: duty.maxActivationsPerDay })}
                  </span>
                  <span className={css.level}>{t(`level.${duty.autonomy}`)}</span>
                </li>
              ))}
            </ul>
          )}
      </section>
      <section className={css.section} aria-labelledby="resident-autonomy">
        <h3 id="resident-autonomy" className={css.heading}>{t('autonomy.title')}</h3>
        <div className={css.scroll} role="group" tabIndex={0} aria-labelledby="resident-autonomy">
          <table className={css.matrix}>
            <thead>
              <tr>
                <th scope="col">{t('autonomy.action')}</th>
                <th scope="col">{t('autonomy.level')}</th>
                <th scope="col">{t('autonomy.cap')}</th>
              </tr>
            </thead>
            <tbody>
              {matrixRows(profile.autonomy).map(row => (
                <tr key={row.action}>
                  <th scope="row">{t(`autonomy.class.${row.action}`)}</th>
                  <td>{t(`level.${row.level}`)}</td>
                  <td>
                    {row.cap === undefined ? t('autonomy.noCap') : t(`level.${row.cap}`)}
                    {row.level === row.cap ? <span className={css.badge}>{t('autonomy.atCap')}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className={css.section} aria-labelledby="resident-threads">
        <h3 id="resident-threads" className={css.heading}>{t('threads.title')}</h3>
        {profile.threads.length === 0
          ? <p className={css.empty}>{t('threads.empty')}</p>
          : (
            <ul className={css.list}>
              {profile.threads.map(thread => (
                <li key={thread.sessionId} className={css.row}>
                  <span className={css.primary}>{thread.topicKey}</span>
                  <span className={css.secondary}>
                    {t(`threads.kind.${thread.kind}`)} · {t(`threads.state.${thread.state}`)}
                  </span>
                  <span className={css.secondary}>
                    {t('threads.lastActivity', { time: formatTime(thread.lastActivityAt) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </section>
      <Facts residentId={profile.residentId} port={port} t={t} />
      <CharterDraft profile={profile} port={port} t={t} />
    </article>
  )
}
