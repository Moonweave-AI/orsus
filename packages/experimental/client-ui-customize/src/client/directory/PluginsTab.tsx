/** The Plugins tab: what is installed, what marketplaces offer, and what is built in. */

import type { ReactNode } from 'react'
import { Plus, Rss } from 'lucide-react'
import { Button, EmptyState, IconButton, Switch, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from '../locales.ts'
import { connectorBrandOf, iconToneOf, pluginIcon } from '../icons.ts'
import { pluginErrorText } from '../plugin-errors.ts'
import { localizedPluginCopy } from '../PluginPage.tsx'
import { SquircleGlyph } from '../SquircleGlyph.tsx'
import type { MarketSearchEntry, PluginEntity } from '../types.ts'
import { DirectoryRow, MoreMenu, RowList, RowsSkeleton, Section, useViewOnly, type MoreItems } from './parts.tsx'
import css from './directory.module.css'

/** A marketplace result with its words in the member's language. */
export interface MarketRow {
  readonly entry: MarketSearchEntry
  readonly name: string
  readonly desc: string
}

/** Props of {@link PluginsTab}. */
export interface PluginsTabProps {
  readonly t: CustomizeT
  /** Installed plugins after search and filters. */
  readonly installed: readonly PluginEntity[]
  /** Bundles of this product that are not installed. */
  readonly bundles: readonly PluginEntity[]
  readonly market: readonly MarketRow[]
  readonly marketState: 'idle' | 'loading' | 'error'
  /** Parts of the product that are always on or cannot be switched by members. */
  readonly builtIn: readonly PluginEntity[]
  /** Show the Channels and feeds entry. */
  readonly feeds: boolean
  readonly query: string
  readonly filtered: boolean
  readonly onOpen: (id: string, marketEntry?: MarketSearchEntry) => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onRemove: (item: PluginEntity) => void
  readonly onInstall: (id: string) => void
  readonly onInstallEntry: (entry: MarketSearchEntry) => void
  readonly onClear: () => void
}

/**
 * Render the plugin groups.
 * @param props - plugins, marketplace results, and actions.
 * @returns the tab body.
 */
export function PluginsTab(props: PluginsTabProps): ReactNode {
  const { t, installed, bundles, market, marketState, builtIn, feeds, query, filtered } = props
  const viewOnly = useViewOnly()

  const menuOf = (item: PluginEntity): MoreItems => [
    { id: 'open', label: t('dir.open'), onSelect: () => { props.onOpen(item.id) } },
    { id: 'remove', label: t('uninstall'), danger: true, disabled: viewOnly !== undefined, onSelect: () => { props.onRemove(item) } },
  ]

  const row = (item: PluginEntity, end: (name: string) => ReactNode): ReactNode => {
    const copy = localizedPluginCopy(item, t)
    const error = item.error !== undefined && item.error !== '' ? pluginErrorText(item.error, t) : undefined
    return (
      <DirectoryRow
        key={item.id}
        name={copy.name}
        summary={error ?? copy.desc}
        glyph={<SquircleGlyph icon={pluginIcon(item)} src={item.icon} brand={connectorBrandOf(item)} tone={iconToneOf(item)} size="md" />}
        dim={item.installed && !item.on}
        tags={(
          <>
            {error !== undefined && <Tag tone="danger">{t('dir.failed')}</Tag>}
            {item.exp === true && <Tag tone="info">{t('experimental')}</Tag>}
          </>
        )}
        onOpen={() => { props.onOpen(item.id) }}
        end={end(copy.name)}
      />
    )
  }

  const add = (name: string, install: () => void): ReactNode => (
    <IconButton icon={Plus} label={t('dir.installName', { name })} disabled={viewOnly !== undefined} onClick={install} />
  )

  const availableCount = bundles.length + market.length
  const nothing = installed.length === 0 && availableCount === 0 && builtIn.length === 0 && !feeds && marketState !== 'loading'
  return (
    <RowList>
      {marketState === 'error' && <div className={css.notice} role="status">{t('marketError')}</div>}
      {nothing && (
        <EmptyState
          illustration={filtered ? 'search-none' : 'apps'}
          title={query === '' ? t('noPluginsInThisView') : t('noPluginsMatch', { q: query })}
          body={filtered ? t('noMatchBody') : t('pluginsEmptyBody')}
          action={filtered ? <Button variant="primary" onClick={props.onClear}>{t('clearFilters')}</Button> : undefined}
        />
      )}
      {(installed.length > 0 || feeds) && (
        <Section title={t('installed')} count={installed.length + (feeds ? 1 : 0)}>
          {installed.map(item => row(item, name => (
            <>
              <Switch
                label={t('enable', { name })}
                checked={item.on}
                disabled={viewOnly !== undefined}
                onChange={(on) => { props.onEnable(item.id, on) }}
              />
              <MoreMenu label={t('dir.moreFor', { name })} items={menuOf(item)} />
            </>
          )))}
          {feeds && (
            <DirectoryRow
              name={t('channelsFeeds')}
              summary={t('feedsSummaryDesc')}
              glyph={<SquircleGlyph icon={Rss} tone="feed" size="md" />}
              onOpen={() => { props.onOpen('feeds') }}
            />
          )}
        </Section>
      )}
      {availableCount > 0 && (
        <Section title={t('dir.group.available')} count={availableCount}>
          {bundles.map(item => row(item, name => add(name, () => { props.onInstall(item.id) })))}
          {market.map(({ entry, name, desc }) => (
            <DirectoryRow
              key={`market:${entry.id}`}
              name={name}
              summary={desc}
              glyph={<SquircleGlyph icon={pluginIcon({ id: entry.id, kind: entry.kind === 'mcp' ? 'connector' : 'plugin', pkg: entry.id })} tone={entry.kind === 'skill' ? 'skill' : entry.kind === 'mcp' ? 'connector' : 'custom'} size="md" />}
              tags={(
                <>
                  <Tag tone="neutral">{entry.official ? t('official') : t('community')}</Tag>
                  {entry.kind === 'mcp' && <Tag tone="neutral">{t('marketKind.mcp')}</Tag>}
                  {entry.kind === 'skill' && <Tag tone="neutral">{t('marketKind.skill')}</Tag>}
                </>
              )}
              onOpen={() => { props.onOpen(entry.id, entry) }}
              end={entry.installed ? <Tag tone="quiet">{t('installed')}</Tag> : add(name, () => { props.onInstallEntry(entry) })}
            />
          ))}
        </Section>
      )}
      {marketState === 'loading' && <RowsSkeleton label={t('marketLoading')} />}
      {builtIn.length > 0 && (
        <Section title={t('builtIn')} count={builtIn.length}>
          {builtIn.map(item => row(item, () => <Tag tone="quiet">{item.tier === 'core' ? t('alwaysOn') : t('readOnlyRuntime')}</Tag>))}
        </Section>
      )}
    </RowList>
  )
}
