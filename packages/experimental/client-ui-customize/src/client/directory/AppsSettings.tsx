/** Settings › Apps: the free-only rule, how often to look for changes, how long receipts stay, and the HTTP allowlist. */

import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button, ErrorState, SettingCard, SettingItem, Skeleton, Switch, Toast, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { IntegrationSettings } from '@moonweaveai/orsus-experimental-integrations'
import type { CustomizeT } from '../locales.ts'
import type { ConfigFormGetter } from '../PluginPage.tsx'
import { failureText } from './failure.ts'
import { HttpAllowlistSection } from './HttpAllowlist.tsx'
import type { AppsCommands, AppsFailure, AppsModel } from './source.ts'
import css from './directory.module.css'

/** Offered waits between two questions for changes, in seconds. */
const POLL_CHOICES: readonly number[] = [60, 300, 900, 3600]
/** Offered ages of receipts, in days. */
const KEEP_CHOICES: readonly number[] = [30, 90, 365]

/** Props of {@link AppsSettings}. */
export interface AppsSettingsProps {
  readonly t: CustomizeT
  readonly useIntegrations: SnapshotSelectorHook<AppsModel>
  readonly apps: AppsCommands
  readonly getConfigForm?: ConfigFormGetter | undefined
}

/**
 * Render the settings of connected apps. Without an integrations service only the HTTP allowlist is offered.
 * @param props - directory model and commands.
 * @returns the settings page.
 */
export function AppsSettings({ t, useIntegrations, apps, getConfigForm }: AppsSettingsProps): ReactNode {
  const model = useIntegrations(state => state)
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  useEffect(() => { void apps.reload() }, [apps])
  const settings = model.data?.settings
  const change = (value: Partial<IntegrationSettings>): void => {
    setFailure(null)
    void apps.settings(value).then((answer) => { if (!answer.ok) setFailure(answer) })
  }

  const choice = (label: string, value: number, choices: readonly number[], text: (n: number) => string, key: 'pollSeconds' | 'receiptDays'): ReactNode => (
    <kit.Menu
      align="end"
      items={[...new Set([...choices, value])].sort((a, b) => a - b).map(n => ({
        id: String(n), label: text(n), checked: n === value, role: 'menuitemradio', onSelect: () => { if (n !== value) change({ [key]: n }) },
      }))}
      trigger={trigger => (
        <Button {...trigger} size="sm" variant="secondary" aria-label={`${label}: ${text(value)}`}>{text(value)}<ChevronDown size={14} aria-hidden="true" /></Button>
      )}
    />
  )
  const every = (seconds: number): string => seconds % 60 === 0 ? t('settings.minutes', { n: seconds / 60 }) : t('settings.seconds', { n: seconds })

  return (
    <div>
      {failure !== null && <div className={css.notice} data-tone="danger" role="alert">{failureText(t, failure)}</div>}
      {model.status === 'error' && model.failure !== undefined && settings === undefined && (
        <ErrorState compact illustration="offline" title={t('settings.failed')} desc={failureText(t, model.failure)}
          retryLabel={t('retry')} onRetry={() => { void apps.reload() }} />
      )}
      {model.status === 'error' && model.failure !== undefined && settings !== undefined && (
        <div className={css.notice} data-tone="danger" role="alert">
          {failureText(t, model.failure)}
          <Button size="sm" variant="secondary" onClick={() => { void apps.reload() }}>{t('retry')}</Button>
        </div>
      )}
      {model.status === 'loading' && <Skeleton height={132} radius={12} />}
      {settings !== undefined && (
        <section className={css.appsSettings} aria-label={t('settings.apps')}>
          <SettingCard>
            <SettingItem
              label={t('settings.freeOnly')}
              description={t('settings.freeOnlyDesc')}
              control={<Switch label={t('settings.freeOnly')} checked={settings.freeOnly} onChange={(freeOnly) => { change({ freeOnly }) }} />}
            />
            <SettingItem
              label={t('settings.poll')}
              description={t('settings.pollDesc')}
              control={choice(t('settings.poll'), settings.pollSeconds, POLL_CHOICES, every, 'pollSeconds')}
            />
            <SettingItem
              label={t('settings.keep')}
              description={t('settings.keepDesc')}
              control={choice(t('settings.keep'), settings.receiptDays, KEEP_CHOICES, n => t('settings.days', { n }), 'receiptDays')}
            />
          </SettingCard>
        </section>
      )}
      <HttpAllowlistSection t={t} getConfigForm={getConfigForm} onSaved={() => { setSaved(t('httpAllowlistSaved')) }} />
      {saved !== null && <Toast text={saved} tone="success" onDone={() => { setSaved(null) }} />}
    </div>
  )
}
