import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Input, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import type { PluginConfigViewProps } from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import type { AppCenterGap } from './gaps.ts'
import type { AppCenterKey } from './locales.ts'
import type { AppCenterNotices } from './notices.ts'
import {
  ACTION_LABEL, GAP_LABEL, OWNER_LABEL, actionChoice, addedKey, blankServer, blankSync, draftFrom, failureKey, issueKey,
  ownerChoice, requestFrom, type AppCenterDraft, type AppCenterTranslate, type ServerDraft, type SyncDraft,
} from './model.ts'
import { ACTION_CLASSES, OWNING_SIDES, type AppCenterLimits } from './policy.ts'
import type { AppCenterPort } from './port.ts'
import type { AppCenterView } from './types.ts'
import css from './AppCenter.module.css'

/** Port supplied by the registration owner. */
export interface AppCenterInjected {
  /** The `appCenterPage` Remote namespace. */
  readonly port: AppCenterPort
  /** Holder of the save outcome that the overlay toast shows. */
  readonly notices: AppCenterNotices
}

/** Props of the app center card: the Plugins page view, the port, and the translator. */
export interface AppCenterProps extends AppCenterInjected, PluginConfigViewProps {
  /** Translate in the app center namespace. */
  readonly t: AppCenterTranslate
}

type Ready = {
  readonly status: 'ready'
  readonly draft: AppCenterDraft
  readonly revision: string
  readonly writable: boolean
  readonly withheld: boolean
  readonly gaps: readonly AppCenterGap[]
  readonly limits: AppCenterLimits
  readonly busy: boolean
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: AppCenterKey; readonly busy: boolean }
  | Ready

/**
 * Show the app center one-liner, or the owner editor. The summary does not call the Host. A failed save keeps the
 * draft. A superseded request is aborted and cannot replace the draft.
 * @param props - the Plugins page view, the Remote port, and the translator.
 * @returns the one-liner, a centered spinner, a failure, or the editor.
 */
export function AppCenter({ view, port, notices, t }: AppCenterProps): ReactNode {
  if (view === 'summary') return <p className={css.summary}>{t('summary')}</p>
  return <AppCenterPage port={port} notices={notices} t={t} />
}

/**
 * The Connectors tab of the Customize page: the owner editor without the one-liner view.
 * @param props - the Remote port, the notices holder, and the translator.
 * @returns the app center editor.
 */
export function AppCenterTab({ port, notices, t }: AppCenterInjected & Pick<AppCenterProps, 't'>): ReactNode {
  return <AppCenterPage port={port} notices={notices} t={t} />
}

function AppCenterPage({ port, notices, t }: {
  readonly port: AppCenterPort
  readonly notices: AppCenterNotices
  readonly t: AppCenterTranslate
}): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const keys = useRef(0)
  const shown = useRef<Load['status']>('loading')
  shown.current = load.status
  const saveCall = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => {
    saveCall.current?.abort()
    saveCall.current = undefined
  }, [port])
  useEffect(() => {
    const controller = new AbortController()
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (key: AppCenterKey): void => {
      setLoad(current => current.status === 'ready' ? { ...current, busy: false } : { status: 'failed', key, busy: false })
      if (shown.current === 'ready') notices.publish(key, 'failure')
    }
    void port.read(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setLoad(readyFrom(result.value))
      else fail(failureKey(result.error))
    }, () => {
      if (controller.signal.aborted) return
      fail('error.generic')
    })
    return () => { controller.abort() }
  }, [port, notices, attempt])

  if (load.status === 'loading') {
    return <div className={css.loading} role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
  }
  if (load.status === 'failed') {
    return (
      <div className={css.failureBlock}>
        <p className={css.failure} role="alert">{t(load.key)}</p>
        <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }} disabled={load.busy}>{t('retry')}</Button>
      </div>
    )
  }
  const locked = !load.writable || load.busy
  const nextKey = (prefix: 'server' | 'sync'): string => {
    keys.current += 1
    return addedKey(prefix, keys.current)
  }
  const change = (draft: AppCenterDraft): void => { setLoad(cleared(load, { draft })) }
  const save = (): void => {
    if (locked || saveCall.current !== undefined) return
    const parsed = requestFrom(load.draft, load.revision, load.limits)
    if (!parsed.ok) {
      notices.publish(issueKey(parsed.issue), 'failure')
      return
    }
    const controller = new AbortController()
    saveCall.current = controller
    setLoad(cleared(load, { busy: true }))
    void port.replace({ expectedRevision: parsed.revision, ...parsed.value }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      saveCall.current = undefined
      if (!result.ok) {
        setLoad({ ...load, busy: false })
        notices.publish(failureKey(result.error), 'failure')
        return
      }
      setLoad(readyFrom(result.value))
      notices.publish('saved', 'success')
    }, () => {
      if (controller.signal.aborted) return
      saveCall.current = undefined
      setLoad({ ...load, busy: false })
      notices.publish('error.generic', 'failure')
    })
  }
  return (
    <form className={css.page} onSubmit={(event) => { event.preventDefault(); save() }}>
      <header className={css.heading}>
        <h2 className={css.title}>{t('title')}</h2>
        <Button variant="outline" size="sm" type="button" disabled={load.busy} onClick={() => { setAttempt(value => value + 1) }}>
          {t('refresh')}
        </Button>
      </header>
      {load.withheld ? <p className={css.muted} role="status">{t('withheld')}</p> : null}
      {load.writable ? null : <p className={css.muted}>{t('readOnly')}</p>}
      <section className={css.section} aria-labelledby="app-center-servers">
        <h2 id="app-center-servers" className={css.sectionTitle}>{t('serversHeading')}</h2>
        {load.draft.servers.length === 0 ? <p className={css.muted}>{t('emptyServers')}</p> : load.draft.servers.map(row => (
          <ServerRow key={row.key} row={row} locked={locked} t={t} onChange={(patch) => {
            change({ ...load.draft, servers: load.draft.servers.map(item => item.key === row.key ? { ...item, ...patch } : item) })
          }} onRemove={() => {
            change({ ...load.draft, servers: load.draft.servers.filter(item => item.key !== row.key) })
          }} />
        ))}
        <Button variant="outline" size="sm" type="button" disabled={locked} onClick={() => {
          change({ ...load.draft, servers: [...load.draft.servers, blankServer(nextKey('server'))] })
        }}>{t('addServer')}</Button>
      </section>
      <section className={css.section} aria-labelledby="app-center-sync">
        <h2 id="app-center-sync" className={css.sectionTitle}>{t('syncHeading')}</h2>
        {load.draft.sync.length === 0 ? <p className={css.muted}>{t('emptySync')}</p> : load.draft.sync.map(row => (
          <SyncRow key={row.key} row={row} locked={locked} t={t} onChange={(patch) => {
            change({ ...load.draft, sync: load.draft.sync.map(item => item.key === row.key ? { ...item, ...patch } : item) })
          }} onRemove={() => {
            change({ ...load.draft, sync: load.draft.sync.filter(item => item.key !== row.key) })
          }} />
        ))}
        <Button variant="outline" size="sm" type="button" disabled={locked} onClick={() => {
          change({ ...load.draft, sync: [...load.draft.sync, blankSync(nextKey('sync'))] })
        }}>{t('addSync')}</Button>
      </section>
      {load.gaps.length === 0 ? null : (
        <section className={css.section} aria-labelledby="app-center-gaps">
          <h2 id="app-center-gaps" className={css.sectionTitle}>{t('gapsHeading')}</h2>
          <ul className={css.gaps}>{load.gaps.map(gap => <li key={gap.id}>{t(GAP_LABEL[gap.id])}</li>)}</ul>
        </section>
      )}
      <div className={css.toolbar}>
        <Button variant="primary" size="sm" type="submit" disabled={locked}>{t('save')}</Button>
      </div>
    </form>
  )
}

function cleared(load: Ready, patch: { readonly draft?: AppCenterDraft; readonly busy?: boolean }): Ready {
  return {
    status: 'ready',
    draft: patch.draft === undefined ? load.draft : patch.draft,
    revision: load.revision,
    writable: load.writable,
    withheld: load.withheld,
    gaps: load.gaps,
    limits: load.limits,
    busy: patch.busy === undefined ? load.busy : patch.busy,
  }
}

function readyFrom(view: AppCenterView): Ready {
  return {
    status: 'ready', draft: draftFrom(view), revision: view.revision, writable: view.writable, withheld: view.withheld,
    gaps: view.gaps, limits: view.limits, busy: false,
  }
}

function ServerRow({ row, locked, t, onChange, onRemove }: {
  readonly row: ServerDraft
  readonly locked: boolean
  readonly t: AppCenterTranslate
  readonly onChange: (patch: Partial<ServerDraft>) => void
  readonly onRemove: () => void
}): ReactNode {
  return (
    <div className={css.row}>
      <Input
        aria-label={t('serverName')} value={row.serverName} disabled={locked}
        onChange={(event) => { onChange({ serverName: event.target.value }) }}
      />
      <select className={css.field} aria-label={t('actionClass')} value={row.actionClass} disabled={locked} onChange={(event) => {
        const actionClass = actionChoice(event.target.value)
        if (actionClass === undefined) return
        onChange({ actionClass })
      }}>
        {ACTION_CLASSES.map(action => <option key={action} value={action}>{t(ACTION_LABEL[action])}</option>)}
      </select>
      <Input
        aria-label={t('residents')} value={row.residents} disabled={locked}
        onChange={(event) => { onChange({ residents: event.target.value }) }}
      />
      <Button variant="outline" size="sm" type="button" disabled={locked} onClick={onRemove}>{t('remove')}</Button>
    </div>
  )
}

function SyncRow({ row, locked, t, onChange, onRemove }: {
  readonly row: SyncDraft
  readonly locked: boolean
  readonly t: AppCenterTranslate
  readonly onChange: (patch: Partial<SyncDraft>) => void
  readonly onRemove: () => void
}): ReactNode {
  return (
    <div className={css.row}>
      <Input aria-label={t('tool')} value={row.tool} disabled={locked} onChange={(event) => { onChange({ tool: event.target.value }) }} />
      <Input
        aria-label={t('field')} value={row.field} disabled={locked}
        onChange={(event) => { onChange({ field: event.target.value }) }}
      />
      <select className={css.field} aria-label={t('owner')} value={row.owner} disabled={locked} onChange={(event) => {
        const owner = ownerChoice(event.target.value)
        if (owner === undefined) return
        onChange({ owner })
      }}>
        {OWNING_SIDES.map(owner => <option key={owner} value={owner}>{t(OWNER_LABEL[owner])}</option>)}
      </select>
      <Button variant="outline" size="sm" type="button" disabled={locked} onClick={onRemove}>{t('remove')}</Button>
    </div>
  )
}
