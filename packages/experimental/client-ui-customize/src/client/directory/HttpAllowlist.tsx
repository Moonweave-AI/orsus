/** The hosts automations may call over HTTP, edited on the Apps settings page. */

import { useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ErrorBar, Button, Switch, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from '../locales.ts'
import type { ConfigFormGetter } from '../PluginPage.tsx'
import { ViewOnly } from '../view-only.ts'
import css from '../Customize.module.css'

const { Chip } = kit

/**
 * Edit the outbound HTTP allowlist of automations.
 * @param props - config form getter and save notice.
 * @returns the section.
 */
export function HttpAllowlistSection({
  t, getConfigForm, onSaved,
}: {
  readonly t: CustomizeT
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly onSaved: () => void
}): ReactNode {
  const viewOnly = useContext(ViewOnly)
  const formRef = getConfigForm?.('automations')
  const subscribe = useCallback((listener: () => void) => formRef?.subscribe(listener) ?? (() => undefined), [formRef])
  const getSnapshot = useCallback(() => formRef?.getSnapshot(), [formRef])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const rawHosts = snapshot?.value?.['httpAllowedHosts']
  const hosts = useMemo(() => (Array.isArray(rawHosts) ? rawHosts.filter((h): h is string => typeof h === 'string') : []), [rawHosts])
  const [hostInput, setHostInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const allowAll = hosts.includes('*')

  const commit = async (nextHosts: readonly string[]): Promise<void> => {
    if (formRef === undefined || snapshot === undefined) return
    setSaving(true)
    setError(null)
    try {
      const accepted = await formRef.set('httpAllowedHosts', [...nextHosts])
      if (accepted) onSaved()
      else setError(t('reason.generic'))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('reason.generic'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={css.allowlistBox} aria-label={t('httpAllowlistTitle')}>
      <div className={css.nm}>{t('httpAllowlistTitle')}</div>
      <div className={css.ds}>{t('httpAllowlistDesc')}</div>
      {formRef === undefined ? (
        <div className={css.caption}>{t('httpAllowlistUnavailable')}</div>
      ) : (
        <>
          <div className={css.allowlistRow}>
            <Switch
              label={t('httpAllowlistAllowAll')}
              checked={allowAll}
              disabled={saving || viewOnly !== undefined}
              onChange={(checked) => {
                const rest = hosts.filter(h => h !== '*')
                void commit(checked ? ['*', ...rest] : rest)
              }}
            />
            <span className={css.ds}>{t('httpAllowlistAllowAll')}</span>
          </div>
          <div className={css.allowlistRow}>
            <kit.Input
              aria-label={t('httpAllowlistTitle')}
              value={hostInput}
              onChange={(event) => { setHostInput(event.target.value) }}
              placeholder={t('httpAllowlistPlaceholder')}
            />
            <Button variant="secondary"
              size="md"
              disabled={saving || hostInput.trim() === '' || viewOnly !== undefined}
              title={viewOnly}
              onClick={() => {
                const candidate = hostInput.trim()
                if (candidate === '' || hosts.includes(candidate)) { setHostInput(''); return }
                setHostInput('')
                void commit([...hosts, candidate])
              }}
            >{t('httpAllowlistAdd')}</Button>
          </div>
          {error !== null && <ErrorBar onDismiss={() => { setError(null) }}>{error}</ErrorBar>}
          {hosts.length === 0 ? (
            <div className={css.caption}>{t('httpAllowlistEmpty')}</div>
          ) : (
            <div className={css.chips}>
              {hosts.map(host => (
                <Chip key={host} on onClick={() => { void commit(hosts.filter(h => h !== host)) }}>{`${host} ×`}</Chip>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
