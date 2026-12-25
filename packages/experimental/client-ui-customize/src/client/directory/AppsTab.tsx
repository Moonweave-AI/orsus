/** The Apps tab: connected apps first, then free and self-hosted ones, then those that need the member's own account. */

import { useMemo, type ReactNode } from 'react'
import { ArrowUpRight, Plus } from 'lucide-react'
import { Button, EmptyState, IconButton, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from '../locales.ts'
import { filterRows, matchesQuery, type AppFilter, type AppRow, type RowGroup } from './model.ts'
import { DirectoryRow, MoreMenu, RowList, Section, Status, useViewOnly, type MoreItems } from './parts.tsx'
import type { DirectoryKey } from './locales.ts'
import css from './directory.module.css'

/** What a row of the Apps tab can do. */
export interface AppsTabActions {
  /** Open the page of an app or MCP server. */
  readonly onOpen: (row: AppRow) => void
  /** Open the dialog that connects an account of an app, or adds the MCP server of a template. */
  readonly onConnect: (row: AppRow) => void
  /** Sign in again with the first account that needs it. */
  readonly onSignIn: (row: AppRow) => void
  /** Switch an MCP server on or off. */
  readonly onToggle: (row: AppRow, on: boolean) => void
  /** Remove an MCP server after a confirmation. */
  readonly onRemove: (row: AppRow) => void
}

/** Props of {@link AppsTab}. */
export interface AppsTabProps extends AppsTabActions {
  readonly t: CustomizeT
  readonly rows: readonly AppRow[]
  readonly query: string
  readonly filter: AppFilter
  /** The free-only setting refuses apps that can produce a bill. */
  readonly freeOnly: boolean
  readonly onFilter: (filter: AppFilter) => void
  readonly onClear: () => void
}

const GROUPS: readonly (readonly [RowGroup, DirectoryKey])[] = [
  ['connected', 'dir.group.connected'],
  ['free', 'dir.group.free'],
  ['account', 'dir.group.account'],
  ['unconnectable', 'dir.group.unconnectable'],
]

/**
 * Render the filtered rows in their groups.
 * @param props - rows, search, filter, and row actions.
 * @returns the tab body.
 */
export function AppsTab(props: AppsTabProps): ReactNode {
  const { t, rows, query, filter, freeOnly, onFilter, onClear } = props
  const viewOnly = useViewOnly()
  const shown = useMemo(() => filterRows(rows, filter).filter(row => matchesQuery(row, query)), [rows, filter, query])
  const hidden = useMemo(
    () => filter.unconnectable || query.trim() === '' ? 0
      : rows.filter(row => row.state === 'unconnectable' && matchesQuery(row, query)).length,
    [rows, filter, query],
  )

  const menuOf = (row: AppRow): MoreItems => {
    const items: MoreItems = [{ id: 'open', label: t('dir.open'), onSelect: () => { props.onOpen(row) } }]
    if (row.kind === 'app') {
      items.push({ id: 'add', label: t('dir.addAccount'), disabled: viewOnly !== undefined, onSelect: () => { props.onConnect(row) } })
    }
    if (row.state === 'signin' || (row.kind === 'mcp' && row.state === 'unreachable')) {
      items.push({
        id: 'signin', label: row.state === 'signin' ? t('dir.signInAgain') : t('retry'), disabled: viewOnly !== undefined,
        onSelect: () => { props.onSignIn(row) },
      })
    }
    if (row.kind === 'mcp') {
      const on = row.state !== 'off'
      items.push(
        { id: 'toggle', label: on ? t('dir.turnOff') : t('dir.turnOn'), disabled: viewOnly !== undefined, onSelect: () => { props.onToggle(row, !on) } },
        { id: 'remove', label: t('removeAction'), danger: true, disabled: viewOnly !== undefined, onSelect: () => { props.onRemove(row) } },
      )
    }
    return items
  }

  const tagsOf = (row: AppRow): ReactNode => (
    <>
      {row.state === 'signin' && <Tag tone="warning">{t('dir.signInAgain')}</Tag>}
      {row.state === 'unreachable' && <Tag tone="warning">{t('dir.unreachable')}</Tag>}
      {row.state === 'off' && <Tag tone="neutral">{t('dir.off')}</Tag>}
      {(row.kind === 'mcp' || row.kind === 'template') && <Tag tone="neutral">{t('dir.mcpServer')}</Tag>}
      {row.state === 'unconnectable' && <Tag tone="neutral">{t('dir.notYet')}</Tag>}
    </>
  )

  const endOf = (row: AppRow): ReactNode => {
    if (row.kind === 'catalogue') return <ArrowUpRight size={16} aria-hidden="true" />
    if (row.group === 'connected') return <MoreMenu label={t('dir.moreFor', { name: row.name })} items={menuOf(row)} />
    const paid = row.cost === 'metered' && freeOnly
    return (
      <IconButton
        icon={Plus}
        label={paid ? t('dir.paidRefused', { name: row.name }) : t('dir.connectName', { name: row.name })}
        disabled={viewOnly !== undefined || paid}
        onClick={() => { props.onConnect(row) }}
      />
    )
  }

  const toRow = (row: AppRow): ReactNode => (
    <DirectoryRow
      key={row.id}
      name={row.name}
      summary={row.summary}
      mark={row.mark}
      dim={row.state === 'off' || row.state === 'unconnectable'}
      tags={tagsOf(row)}
      {...(row.kind === 'catalogue' ? { href: row.upstream } : { onOpen: () => { props.onOpen(row) } })}
      end={endOf(row)}
    />
  )

  const filtered = query !== '' || filter.family !== undefined || filter.cost !== undefined || filter.state !== undefined || filter.unconnectable
  return (
    <RowList>
      {shown.length === 0 && (
        <EmptyState
          illustration={filtered ? 'search-none' : 'apps'}
          title={query === '' ? t('dir.noApps') : t('dir.noAppsFor', { q: query })}
          body={filtered ? t('noMatchBody') : t('dir.noAppsBody')}
          action={filtered ? <Button variant="primary" onClick={onClear}>{t('clearFilters')}</Button> : undefined}
        />
      )}
      {GROUPS.map(([group, key]) => {
        const members = shown.filter(row => row.group === group)
        return members.length === 0 ? null : <Section key={group} title={t(key)} count={members.length}>{members.map(toRow)}</Section>
      })}
      {hidden > 0 && (
        <p className={css.hint}>
          <Status tone="off">{t('dir.hiddenUnconnectable', { n: hidden })}</Status>
          <Button size="xs" variant="secondary" onClick={() => { onFilter({ ...filter, unconnectable: true }) }}>{t('dir.show')}</Button>
        </p>
      )}
    </RowList>
  )
}
