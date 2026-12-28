/** "Works on its own": the one place that lets an agent look after something without being asked. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, ErrorBar, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PeopleT } from './locales.ts'
import css from './Org.module.css'

const { SelectMenu, SettingCard, SettingItem, Switch, TextField } = kit

/** A change that makes an agent look, besides its interval. */
export type WorksAloneEvent = 'task' | 'comment'

/** Settings as `residentProfile.setWorksAlone` takes them. */
export interface WorksAloneSettings {
  readonly enabled: boolean
  readonly instructions: string
  readonly everyMinutes: number
  readonly events: readonly WorksAloneEvent[]
  readonly hours: { readonly start: string; readonly end: string } | null
  readonly timeZone: string
  readonly allow: 'tell' | 'ask' | 'act'
  readonly dailyLimit: number
}

/** Settings with the newest look, as `residentProfile.getWorksAlone` returns them. */
export interface WorksAloneView extends WorksAloneSettings {
  readonly available: boolean
  readonly canManage: boolean
  readonly last?: {
    readonly at: number
    readonly state: 'running' | 'quiet' | 'reported' | 'needs-you' | 'failed'
    readonly summary?: string | undefined
    readonly sessionId?: string | undefined
  } | undefined
}

type Reply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false }

/** The `remote.residentProfile` calls this section makes. */
export interface WorksAloneRemote {
  getWorksAlone(request: { readonly residentId: string }): Promise<Reply<WorksAloneView>>
  setWorksAlone(request: { readonly residentId: string; readonly settings: WorksAloneSettings }): Promise<Reply<WorksAloneView>>
  tryWorksAlone(request: { readonly residentId: string }):
  Promise<Reply<{ readonly started: boolean; readonly reason?: string | undefined }>>
}

/** Host services of the section. */
export interface WorksAloneApi {
  readonly remote: () => WorksAloneRemote | undefined
  readonly openSession: (sessionId: string) => void
}

const EVERY = [15, 30, 60, 240, 1440] as const
const LIMITS = [1, 3, 6, 12, 24, 48] as const
const EVENTS: readonly WorksAloneEvent[] = ['task', 'comment']
/** How often a running look is read again. */
const RUNNING_POLL_MS = 2000

function settingsOf(view: WorksAloneView): WorksAloneSettings {
  const { enabled, instructions, everyMinutes, events, hours, timeZone, allow, dailyLimit } = view
  return { enabled, instructions, everyMinutes, events, hours, timeZone, allow, dailyLimit }
}

/**
 * Render the section for one agent.
 * @param props - translator, agent, and Host services.
 * @returns the form with its last result.
 */
export function WorksAlone({ t, agentId, api, locale }: {
  readonly t: PeopleT
  readonly agentId: string
  readonly api: WorksAloneApi
  readonly locale?: string | undefined
}): ReactNode {
  const [view, setView] = useState<WorksAloneView>()
  const [draft, setDraft] = useState<WorksAloneSettings>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeAgentRef = useRef(agentId)
  activeAgentRef.current = agentId

  const read = useCallback(async (): Promise<WorksAloneView | undefined> => {
    const requestedAgent = agentId
    let reply: Reply<WorksAloneView> | undefined
    try {
      reply = await api.remote()?.getWorksAlone({ residentId: requestedAgent })
    } catch (_error: unknown) {
      reply = undefined
    }
    if (activeAgentRef.current !== requestedAgent) return undefined
    if (reply?.ok !== true) {
      setError(t('alone.failed.load'))
      return undefined
    }
    setView(reply.value)
    return reply.value
  }, [agentId, api, t])

  const loadInitial = useCallback(async (): Promise<void> => {
    const requestedAgent = agentId
    const next = await read()
    if (next === undefined || activeAgentRef.current !== requestedAgent) return
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    // A never-configured agent takes the zone of the person who sets it up.
    setDraft({ ...settingsOf(next), ...next.instructions === '' && !next.enabled ? { timeZone: zone } : {} })
  }, [agentId, read])

  useEffect(() => {
    setView(undefined)
    setDraft(undefined)
    setError(null)
    void loadInitial()
  }, [loadInitial])

  const running = view?.last?.state === 'running'
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => { void read() }, RUNNING_POLL_MS)
    return () => { clearInterval(timer) }
  }, [running, read])

  if (view === undefined || draft === undefined) {
    return error === null
      ? <p className={css.note}>{t('alone.loading')}</p>
      : (
        <ErrorBar
          onDismiss={() => { setError(null) }}
          action={{ label: t('retry'), onClick: () => { setError(null); void loadInitial() } }}
        >
          {error}
        </ErrorBar>
      )
  }
  if (!view.available) return <p className={css.note}>{t('alone.unavailable')}</p>

  const edit = (patch: Partial<WorksAloneSettings>): void => {
    setDraft({ ...draft, ...patch })
    setError(null)
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(settingsOf(view))
  const missing = draft.instructions.trim() === ''

  const save = async (): Promise<boolean> => {
    const requestedAgent = agentId
    let reply: Reply<WorksAloneView> | undefined
    try {
      reply = await api.remote()?.setWorksAlone({ residentId: requestedAgent, settings: draft })
    } catch (_error: unknown) {
      reply = undefined
    }
    if (activeAgentRef.current !== requestedAgent) return false
    if (reply?.ok !== true) {
      setError(t('alone.failed.save'))
      return false
    }
    setView(reply.value)
    setDraft(settingsOf(reply.value))
    return true
  }
  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } finally {
      setBusy(false)
    }
  }
  const tryNow = async (): Promise<void> => {
    if (dirty && !await save()) return
    const requestedAgent = agentId
    let reply: Reply<{ readonly started: boolean; readonly reason?: string | undefined }> | undefined
    try {
      reply = await api.remote()?.tryWorksAlone({ residentId: requestedAgent })
    } catch (_error: unknown) {
      reply = undefined
    }
    if (activeAgentRef.current !== requestedAgent) return
    if (reply?.ok !== true) setError(t('alone.failed.try'))
    else if (!reply.value.started) {
      const reason = reply.value.reason
      setError(t(reason === 'daily-cap' ? 'alone.refused.daily'
        : reason === 'paused' ? 'alone.refused.paused'
          : reason === 'previous-tick-running' ? 'alone.refused.running' : 'alone.failed.try'))
    }
    await read()
  }

  const locked = !view.canManage || busy
  const everyOptions = [...new Set<number>([...EVERY, draft.everyMinutes])].sort((a, b) => a - b)
  const limitOptions = [...new Set<number>([...LIMITS, draft.dailyLimit])].sort((a, b) => a - b)
  const everyLabel = (minutes: number): string => minutes === 1440 ? t('alone.every.day')
    : minutes === 60 ? t('alone.every.hour')
      : minutes % 60 === 0 ? t('alone.every.hours', { count: minutes / 60 }) : t('alone.every.minutes', { count: minutes })
  const last = view.last

  return (
    <div className={css.form} data-fields="form" data-works-alone="">
      {error !== null && <ErrorBar onDismiss={() => { setError(null) }}>{error}</ErrorBar>}
      <SettingCard>
        <SettingItem
          label={t('alone.switch')}
          description={t('alone.switch.hint')}
          control={<Switch checked={draft.enabled} disabled={locked} label={t('alone.switch')}
            onChange={(enabled) => { edit({ enabled }) }} />}
        />
      </SettingCard>
      <TextField
        label={t('alone.what')}
        placeholder={t('alone.what.ph')}
        value={draft.instructions}
        disabled={locked}
        onChange={(instructions) => { edit({ instructions }) }}
        multiline
        rows={3}
      />
      <SettingCard>
        <SettingItem
          label={t('alone.every')}
          control={<SelectMenu<string> value={String(draft.everyMinutes)} disabled={locked} ariaLabel={t('alone.every')}
            options={everyOptions.map(minutes => ({ id: String(minutes), label: everyLabel(minutes) }))}
            onChange={(value) => { edit({ everyMinutes: Number(value) }) }} />}
        />
        {EVENTS.map(event => (
          <SettingItem
            key={event}
            label={t(`alone.on.${event}`)}
            control={<Switch checked={draft.events.includes(event)} disabled={locked} label={t(`alone.on.${event}`)}
              onChange={(on) => { edit({ events: EVENTS.filter(item => item === event ? on : draft.events.includes(item)) }) }} />}
          />
        ))}
        <SettingItem
          label={t('alone.hours')}
          control={(
            <span className={`${css.line} ${css.wrapLine}`}>
              {draft.hours !== null && (['start', 'end'] as const).map(side => (
                <input key={side} type="time" className={css.clock} aria-label={t(`alone.hours.${side}`)} disabled={locked}
                  value={draft.hours?.[side] ?? ''}
                  onChange={(event) => {
                    if (draft.hours !== null && event.target.value !== '') edit({ hours: { ...draft.hours, [side]: event.target.value } })
                  }} />
              ))}
              <Switch checked={draft.hours !== null} disabled={locked} label={t('alone.hours')}
                onChange={(on) => { edit({ hours: on ? { start: '09:00', end: '18:00' } : null }) }} />
            </span>
          )}
        />
        <SettingItem
          label={t('alone.allow')}
          control={<SelectMenu<WorksAloneSettings['allow']> value={draft.allow} disabled={locked} ariaLabel={t('alone.allow')}
            options={(['tell', 'ask', 'act'] as const).map(id => ({ id, label: t(`alone.allow.${id}`) }))}
            onChange={(allow) => { edit({ allow }) }} />}
        />
        <SettingItem
          label={t('alone.limit')}
          control={<SelectMenu<string> value={String(draft.dailyLimit)} disabled={locked} ariaLabel={t('alone.limit')}
            options={limitOptions.map(count => ({ id: String(count), label: t('alone.limit.times', { count }) }))}
            onChange={(value) => { edit({ dailyLimit: Number(value) }) }} />}
        />
      </SettingCard>
      {view.canManage && (
        <div className={css.line}>
          <Button variant="primary" size="sm" disabled={busy || !dirty || (draft.enabled && missing)}
            onClick={() => { void run(async () => { await save() }) }}>{t('profile.save')}</Button>
          <Button variant="secondary" size="sm" disabled={busy || running || !draft.enabled || missing}
            onClick={() => { void run(tryNow) }}>{t('alone.try')}</Button>
        </div>
      )}
      {last !== undefined && (
        <SettingCard>
          <SettingItem
            label={t(`alone.last.${last.state}`)}
            description={last.summary ?? new Date(last.at).toLocaleString(locale)}
            control={last.sessionId === undefined ? <span /> : (
              <Button size="xs" variant="ghost" onClick={() => { api.openSession(last.sessionId ?? '') }}>{t('alone.open')}</Button>
            )}
          />
        </SettingCard>
      )}
    </div>
  )
}
