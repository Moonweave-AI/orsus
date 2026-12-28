/**
 * Dedicated MCP tab: configured MCP servers with honest live status and one-click curated templates (including Google
 * Colab) plus a custom server action.
 */

import { useMemo, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { Button, EmptyState, IconButton, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from '../locales.ts'
import { matchConnectorBrand, type McpConnectorTemplate } from '../mcp-templates.ts'
import type { PluginEntity } from '../types.ts'
import { connectorMark } from './model.ts'
import { DirectoryRow, MoreMenu, RowList, Section, Status, useViewOnly, type MoreItems } from './parts.tsx'

/** Props of {@link McpTab}. */
export interface McpTabProps {
  readonly t: CustomizeT
  /** Configured MCP server entities from the workspace model. */
  readonly connectors: readonly PluginEntity[]
  /** Curated MCP server templates (Google Colab, GitHub, Linear, etc.). */
  readonly templates: readonly McpConnectorTemplate[]
  readonly query: string
  readonly stateFilter?: 'connected' | 'none' | 'attention' | undefined
  readonly onOpenServer: (connector: PluginEntity) => void
  readonly onOpenTemplate: (template: McpConnectorTemplate) => void
  readonly onConnectTemplate: (template: McpConnectorTemplate) => void
  readonly onAddCustom: () => void
  readonly onTest: (id: string) => void
  readonly onReauth: (id: string) => void
  readonly onToggle: (id: string, on: boolean) => void
  readonly onRemove: (item: PluginEntity) => void
  readonly onClear: () => void
}

function serverStateOf(item: PluginEntity): 'connected' | 'unverified' | 'signin' | 'unreachable' | 'off' | 'none' {
  if (!item.installed) return 'none'
  if (!item.on) return 'off'
  if (item.conn === 'signin') return 'signin'
  if (item.conn === 'error') return 'unreachable'
  if (item.conn === 'ok') return 'connected'
  return 'unverified'
}

/**
 * Render the MCP tab with configured servers and ready-to-connect templates.
 * @param props - configured connectors, templates, query, and actions.
 * @returns the tab body.
 */
export function McpTab(props: McpTabProps): ReactNode {
  const { t, connectors, templates, query, stateFilter } = props
  const viewOnly = useViewOnly()
  const needle = query.trim().toLowerCase()

  const configured = useMemo(() => connectors.filter((item) => {
    if (!item.installed) return false
    const st = serverStateOf(item)
    if (stateFilter === 'connected' && st !== 'connected') return false
    if (stateFilter === 'none') return false
    if (stateFilter === 'attention' && st !== 'signin' && st !== 'unreachable') return false
    if (needle === '') return true
    return `${item.name} ${item.desc} ${item.id} ${item.url ?? ''} ${item.command ?? ''} ${(item.tags ?? []).join(' ')}`
      .toLowerCase()
      .includes(needle)
  }), [connectors, needle, stateFilter])

  const installedBrands = useMemo(() => {
    const brands = new Set<string>()
    for (const item of connectors) {
      if (!item.installed) continue
      const brand = matchConnectorBrand(item.id) ?? matchConnectorBrand(item.name)
      if (brand !== undefined) brands.add(brand)
    }
    return brands
  }, [connectors])

  const availableTemplates = useMemo(() => {
    if (stateFilter === 'connected' || stateFilter === 'attention') return []
    return templates.filter((tpl) => {
      if (installedBrands.has(tpl.slug)) return false
      if (needle === '') return true
      const desc = t(tpl.descKey)
      return `${tpl.name} ${tpl.slug} ${desc} ${tpl.tags.join(' ')} mcp`.toLowerCase().includes(needle)
    })
  }, [installedBrands, needle, stateFilter, t, templates])

  const filtered = needle !== '' || stateFilter !== undefined

  const serverMenu = (item: PluginEntity): MoreItems => {
    const st = serverStateOf(item)
    const items: MoreItems = [
      { id: 'open', label: t('dir.open'), onSelect: () => { props.onOpenServer(item) } },
    ]
    if (item.on) {
      items.push({ id: 'test', label: t('testConnection'), disabled: viewOnly !== undefined, onSelect: () => { props.onTest(item.id) } })
    }
    if (st === 'signin' || st === 'unreachable') {
      items.push({
        id: 'reauth',
        label: st === 'signin' ? t('dir.signInAgain') : t('retry'),
        disabled: viewOnly !== undefined,
        onSelect: () => { props.onReauth(item.id) },
      })
    }
    items.push(
      { id: 'toggle', label: item.on ? t('dir.turnOff') : t('dir.turnOn'), disabled: viewOnly !== undefined, onSelect: () => { props.onToggle(item.id, !item.on) } },
      { id: 'remove', label: t('removeAction'), danger: true, disabled: viewOnly !== undefined, onSelect: () => { props.onRemove(item) } },
    )
    return items
  }

  if (configured.length === 0 && availableTemplates.length === 0) {
    return (
      <EmptyState
        illustration={filtered ? 'search-none' : 'apps'}
        title={needle === '' ? t('dir.mcpEmpty') : t('noConnectorsMatch', { q: query })}
        body={filtered ? t('tryAnotherKeywordOrAdd') : t('dir.mcpEmptyBody')}
        action={filtered
          ? <Button variant="primary" onClick={props.onClear}>{t('clearFilters')}</Button>
          : viewOnly === undefined
            ? <Button variant="primary" onClick={props.onAddCustom}>{t('dir.mcpCustomAdd')}</Button>
            : undefined}
      />
    )
  }

  return (
    <RowList>
      {configured.length > 0 && (
        <Section title={t('dir.mcpConfigured')} count={configured.length}>
          {configured.map((item) => {
            const st = serverStateOf(item)
            const brand = matchConnectorBrand(item.id) ?? matchConnectorBrand(item.name)
            const toolCount = item.tools?.length ?? 0
            return (
              <DirectoryRow
                key={item.id}
                name={item.name}
                summary={item.desc.trim() !== '' ? item.desc : t('dir.mcpServer')}
                mark={connectorMark(brand) ?? 'generic:workflow'}
                dim={st === 'off'}
                tags={(
                  <>
                    {st === 'connected' && <Tag tone="success"><Status tone="ok" />{t('connected')}</Tag>}
                    {st === 'unverified' && <Tag tone="neutral"><Status tone="warn" />{t('connState.unverified')}</Tag>}
                    {st === 'signin' && <Tag tone="warning"><Status tone="warn" />{t('connState.expired')}</Tag>}
                    {st === 'unreachable' && <Tag tone="warning"><Status tone="warn" />{t('connState.unreachable')}</Tag>}
                    {st === 'off' && <Tag tone="neutral">{t('dir.off')}</Tag>}
                    {item.transport !== undefined && (
                      <Tag tone="neutral">{item.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Tag>
                    )}
                    {toolCount > 0 && <Tag tone="quiet">{t('connectorToolsCount', { n: toolCount })}</Tag>}
                  </>
                )}
                onOpen={() => { props.onOpenServer(item) }}
                end={<MoreMenu label={t('dir.moreFor', { name: item.name })} items={serverMenu(item)} />}
              />
            )
          })}
        </Section>
      )}
      {availableTemplates.length > 0 && (
        <Section title={t('dir.mcpTemplates')} count={availableTemplates.length}>
          {availableTemplates.map(tpl => (
            <DirectoryRow
              key={tpl.id}
              name={tpl.name}
              summary={t(tpl.descKey)}
              mark={connectorMark(tpl.slug)}
              tags={(
                <>
                  <Tag tone="neutral">{tpl.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Tag>
                  <Tag tone="quiet">{t('dir.mcp')}</Tag>
                </>
              )}
              onOpen={() => { props.onOpenTemplate(tpl) }}
              end={(
                <IconButton
                  icon={Plus}
                  label={tpl.slug === 'colab' ? t('connect.colabAction') : t('dir.connectName', { name: tpl.name })}
                  disabled={viewOnly !== undefined}
                  onClick={() => { props.onConnectTemplate(tpl) }}
                />
              )}
            />
          ))}
        </Section>
      )}
    </RowList>
  )
}
