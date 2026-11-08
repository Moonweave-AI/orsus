/** Official native plugin descriptions with current Loader lifecycle facts. */
import type {} from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import { Button, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import type { StateDotState } from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import { nativePluginEntries, nativePluginStatus } from './inventory.ts'
import type { CantilunePluginGroup, NativePluginInventoryState, NativePluginStatus } from './inventory.ts'
import css from './NativeToolCard.module.css'

/** Registration-side data and actions shared by the four official cards. */
export interface NativeToolCardFace {
  readonly group: CantilunePluginGroup
  readonly hooks: { readonly nativePlugins: ObservableSnapshot<NativePluginInventoryState> }
  /** Refresh actual Host facts without changing configuration. */
  reload: () => void
}

/** Props bound by the existing Plugins slot renderer. */
export type NativeToolCardProps = PropsRuntime<'plugins.item'> & PropsLocale<'settings.cantiluneTools'>
  & InjectFace<NativeToolCardFace>

const DOTS: Record<NativePluginStatus, StateDotState> = { loading: 'ongoing', unavailable: 'error', notConfigured: 'idle',
  disabled: 'idle', active: 'done', starting: 'ongoing', failed: 'error', unloading: 'ongoing', inactive: 'idle' }

/**
 * Render a native group's official one-liner or its actual configured Loader rows.
 * @param props - requested view, localized copy, group identity and live inventory.
 * @returns inline summary or a plain detail page with loading and retry states.
 */
export function NativeToolCard({ view, t, group, useNativePlugins, reload }: NativeToolCardProps) {
  const state = useNativePlugins(value => value)
  const status = nativePluginStatus(state, group)
  const badge = <span className={css.status}><StateDot state={DOTS[status]} size={8} />{t(`status.${status}`)}</span>
  if (view === 'summary') return <span className={css.summary}>{t(`${group}.description`)}{badge}</span>
  const entries = nativePluginEntries(state, group)
  return <section className={css.page}>
    <p>{t(`${group}.details`)}</p>
    <div>
      <div className={css.heading}><h3>{t('hostEntries')}</h3>{badge}
        <Button size="sm" variant="ghost" disabled={state.status === 'loading'} onClick={reload}>{t('refresh')}</Button></div>
      {state.status === 'failed' ? <p role="alert" className={css.error}>{t('loadFailed')}</p>
        : state.status === 'ready' && entries.length === 0 ? <p className={css.secondary}>{t('absentHint')}</p> : null}
      {state.status === 'ready' || entries.length === 0 ? null : <p className={css.secondary}>{t('staleHint')}</p>}
      <ul className={css.entries}>{entries.map(entry => <li key={entry.entryId} className={css.entry}>
        <code>{entry.entryId}</code><span className={css.secondary}>{t(entry.enabled ? 'enabled' : 'disabled')}</span>
        <span className={css.status}>{t(entry.fiberPhase === null ? 'phase.unknown' : `phase.${entry.fiberPhase}`)}</span>
      </li>)}</ul>
    </div>
    <p className={css.secondary}>{t('scopeHint')}</p>
  </section>
}
