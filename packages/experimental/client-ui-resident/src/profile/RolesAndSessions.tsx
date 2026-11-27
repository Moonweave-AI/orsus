/** The agent's role assignments and work sessions. */

import { useCallback, useId, useRef, useState, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { ResidentRolePort } from '../client/port.ts'
import { vacantRoles } from '../agent/roles.ts'
import { useRead } from '../agent/use-read.ts'
import { Failure } from './Failure.tsx'
import { failureMessage, formatTime, TRANSPORT_FAILURE, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Inputs of the roles and work sessions tab. */
export interface RolesAndSessionsProps {
  readonly profile: ResidentProfileView
  readonly roles?: ResidentRolePort | undefined
  readonly accessSignal?: AbortSignal | undefined
  /** Open a listed Session; without it the threads are text. */
  readonly openSession?: ((id: string) => void) | undefined
  /** Open the agent's main Session, creating it on first use. */
  readonly startSession?: (() => void) | undefined
  readonly starting: boolean
  /** Reread the profile, and tell other views, after a role change. */
  readonly onChanged: () => void
  readonly t: ProfileTranslate
}

/**
 * List, bind, and unbind roles, and list the agent's work sessions.
 * @param props - profile, role port, and session commands.
 * @returns the tab body.
 */
export function RolesAndSessions({
  profile, roles, accessSignal, openSession, startSession, starting, onChanged, t,
}: RolesAndSessionsProps): ReactNode {
  const id = useId()
  const bindable = roles !== undefined && profile.canManage && profile.status === 'active'
  const readChart = useCallback((signal: AbortSignal) => (roles as ResidentRolePort).getChart(signal), [roles])
  const chart = useRead(bindable ? readChart : undefined, accessSignal)
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [failure, setFailure] = useState<FailureMessage>()
  const vacant = vacantRoles(chart.value?.circles ?? [])
  const run = async (call: () => Promise<RemoteResult<unknown>>): Promise<void> => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await call()
      if (!result.ok) setFailure(failureMessage(result.error))
      else setPicked('')
    } catch (_error: unknown) {
      // The outcome is unknown; the reread below shows the stored assignments.
      setFailure(TRANSPORT_FAILURE)
    } finally {
      running.current = false
      setBusy(false)
      chart.reload()
      onChanged()
    }
  }
  const assign = (port: ResidentRolePort): Promise<void> => run(async () => {
    // Assigning ends an open assignment, so the vacancy is read again immediately before the write.
    const latest = await port.getChart(accessSignal)
    if (!latest.ok) return latest
    if (!vacantRoles(latest.value.circles).some(role => role.id === picked)) {
      setFailure({ key: 'error.role.occupied' })
      return { ok: true, value: undefined }
    }
    return await port.assign({ roleId: picked, member: { kind: 'agent', id: profile.residentId } }, accessSignal)
  })
  return (
    <>
      <section className={css.section} aria-labelledby={`${id}-roles`}>
        <h3 id={`${id}-roles`} className={css.heading}>{t('roles.title')}</h3>
        <p className={css.secondary}>{t('roles.description')}</p>
        {profile.roles.length === 0 ? <p className={css.empty}>{t(profile.canManage ? 'roles.none' : 'roles.noneVisible')}</p> : (
          <ul className={css.rows}>
            {profile.roles.map(role => (
              <li key={role.roleId} className={css.row}>
                <span className={css.primary}>{role.circle} · {role.role}</span>
                {bindable && <Button size="sm" variant="ghost" disabled={busy}
                  aria-label={t('roles.unbindFor', { role: role.role })}
                  onClick={() => { void run(() => roles.endAssignment({ roleId: role.roleId }, accessSignal)) }}>
                  {t('roles.unbind')}
                </Button>}
              </li>
            ))}
          </ul>
        )}
        {bindable && <div className={css.assign}>
          <label className={css.field}>
            <span>{t('roles.assignLabel')}</span>
            <select className={css.input} value={picked} disabled={busy || vacant.length === 0}
              onChange={(event) => { setPicked(event.target.value) }}>
              <option value="">{t(chart.value !== undefined && vacant.length === 0 ? 'roles.noVacancy' : 'roles.choose')}</option>
              {vacant.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
            </select>
          </label>
          <Button variant="outline" disabled={busy || picked === ''} onClick={() => { void assign(roles) }}>{t('roles.assign')}</Button>
        </div>}
        {chart.failure !== undefined && <div className={css.failureRow}>
          <p className={css.failure} role="alert">{t('roles.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={chart.reload}>{t('profile.retry')}</Button>
        </div>}
        {failure !== undefined && <Failure t={t} message={failure} />}
      </section>
      <section className={css.section} aria-labelledby={`${id}-sessions`}>
        <div className={css.sectionHead}>
          <h3 id={`${id}-sessions`} className={css.heading}>{t('sessions.title')}</h3>
          {startSession !== undefined && <Button size="sm" variant="outline" disabled={starting} onClick={startSession}>
            {t('sessions.start')}
          </Button>}
        </div>
        {profile.threads.length === 0 ? <p className={css.empty}>{t('sessions.empty')}</p> : (
          <ul className={css.rows}>
            {profile.threads.map(thread => (
              <li key={thread.sessionId} className={css.row}>
                <span className={css.primary}>{openSession === undefined ? thread.topicKey
                  : <button type="button" className={css.link} onClick={() => { openSession(thread.sessionId) }}>{thread.topicKey}</button>}</span>
                <span className={css.secondary}>
                  {t(`sessions.kind.${thread.kind}`)} · {t(`sessions.state.${thread.state}`)}
                </span>
                <span className={css.secondary}>{t('sessions.lastActivity', { time: formatTime(thread.lastActivityAt) })}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
