/**
 * The Apps tab: featured showcase on top, 14 purpose groups with a sticky side list (collapsing to chips on narrow
 * screens and omitting the nav column cleanly when only one section is visible), and unified product rows with honest
 * connection states.
 */

import { useMemo, type ReactNode } from 'react'
import { ArrowUpRight, Plus } from 'lucide-react'
import { Button, EmptyState, IconButton, Tag, relativeTime } from '@moonweaveai/orsus-client-ui-primitives'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { CustomizeT } from '../locales.ts'
import {
  effectiveRowState, featuredRankOf, filterRows, lastSuccessAtOf, matchesQuery, PURPOSE_GROUPS, purposeKey,
  type AppFilter, type AppRow, type PurposeGroup,
} from './model.ts'
import { DirectoryRow, MoreMenu, RowList, Section, Status, useViewOnly, type MoreItems } from './parts.tsx'
import css from './directory.module.css'

/** What a row of the Apps tab can do. */
export interface AppsTabActions {
  /** Open the unified page of an app. */
  readonly onOpen: (row: AppRow) => void
  /** Open the unified connect dialog of an app. */
  readonly onConnect: (row: AppRow) => void
  /** Sign in again with the first account or MCP server that needs it. */
  readonly onSignIn: (row: AppRow) => void
  /** Re-verify reachability of an unreachable or unverified account or MCP server. */
  readonly onCheck?: ((row: AppRow) => void) | undefined
  /** Switch an MCP server on or off. */
  readonly onToggle: (row: AppRow, on: boolean) => void
  /** Remove an MCP server after a confirmation. */
  readonly onRemove: (row: AppRow) => void
  /** Disconnect a connected native app account after confirmation. */
  readonly onDisconnect?: ((connection: ConnectionView) => void) | undefined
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

const shortAgo = (t: CustomizeT, at: number): string => {
  const { unit, n } = relativeTime(at, Date.now())
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

/**
 * Render the Apps directory with its purpose side list, Featured top showcase, and 14 purpose sections.
 * @param props - rows, search, filter, and row actions.
 * @returns the tab body.
 */
export function AppsTab(props: AppsTabProps): ReactNode {
  const { t, rows, query, filter, freeOnly, onFilter, onClear } = props
  const viewOnly = useViewOnly()

  const baseRows = useMemo(
    () => filterRows(rows, { ...filter, purpose: undefined }).filter(row => matchesQuery(row, query)),
    [rows, filter, query],
  )
  const shown = useMemo(
    () => filter.purpose === undefined ? baseRows : baseRows.filter(row => row.purpose === filter.purpose),
    [baseRows, filter.purpose],
  )
  const hidden = useMemo(
    () => filter.unconnectable || query.trim() === '' ? 0
      : rows.filter(row => row.state === 'unconnectable' && matchesQuery(row, query)).length,
    [rows, filter.unconnectable, query],
  )

  const purposeCounts = useMemo(() => {
    const counts = new Map<PurposeGroup, number>()
    for (const row of baseRows) {
      counts.set(row.purpose, (counts.get(row.purpose) ?? 0) + 1)
    }
    return counts
  }, [baseRows])

  const primaryMcpOf = (row: AppRow): AppRow | undefined =>
    row.kind === 'mcp' ? row : row.servers?.find(server => server.kind === 'mcp')

  const menuOf = (row: AppRow): MoreItems => {
    const state = effectiveRowState(row)
    const mcpRow = primaryMcpOf(row)
    const items: MoreItems = [{ id: 'open', label: t('dir.open'), onSelect: () => { props.onOpen(row) } }]
    if (row.kind === 'app' || row.template !== undefined) {
      items.push({ id: 'add', label: t('dir.addAccount'), disabled: viewOnly !== undefined, onSelect: () => { props.onConnect(row) } })
    }
    if (state === 'signin') {
      items.push({
        id: 'signin',
        label: t('dir.signInAgain'),
        disabled: viewOnly !== undefined,
        onSelect: () => { props.onSignIn(mcpRow !== undefined && row.connections.length === 0 ? mcpRow : row) },
      })
    } else if (state === 'unreachable' || state === 'unverified') {
      const targetRow = mcpRow !== undefined && row.connections.length === 0 ? mcpRow : row
      items.push({
        id: 'check',
        label: state === 'unreachable' ? t('retry') : t('account.check'),
        disabled: viewOnly !== undefined,
        onSelect: () => {
          if (props.onCheck !== undefined) props.onCheck(targetRow)
          else props.onSignIn(targetRow)
        },
      })
    }
    if (row.connections.length > 0 && props.onDisconnect !== undefined) {
      if (row.connections.length === 1) {
        const [only] = row.connections
        if (only !== undefined) {
          items.push({
            id: 'disconnect',
            label: t('disconnect'),
            danger: true,
            disabled: viewOnly !== undefined || !only.editable,
            onSelect: () => { props.onDisconnect?.(only) },
          })
        }
      } else {
        for (const conn of row.connections) {
          items.push({
            id: `disconnect-${conn.id}`,
            label: t('dir.disconnectNamed', { name: conn.label }),
            danger: true,
            disabled: viewOnly !== undefined || !conn.editable,
            onSelect: () => { props.onDisconnect?.(conn) },
          })
        }
      }
    }
    if (mcpRow !== undefined && row.connections.length === 0) {
      const on = mcpRow.state !== 'off'
      items.push(
        { id: 'toggle', label: on ? t('dir.turnOff') : t('dir.turnOn'), disabled: viewOnly !== undefined, onSelect: () => { props.onToggle(mcpRow, !on) } },
        { id: 'remove', label: t('removeAction'), danger: true, disabled: viewOnly !== undefined, onSelect: () => { props.onRemove(mcpRow) } },
      )
    }
    return items
  }

  const tagsOf = (row: AppRow): ReactNode => {
    const state = effectiveRowState(row)
    const verifiedAt = state === 'connected' ? lastSuccessAtOf(row) : undefined
    const showMetered = row.cost === 'metered' && state !== 'none' && state !== 'unconnectable'
    return (
      <>
        {state === 'connected' && (
          <Tag tone="success">
            <Status tone="ok" />
            {verifiedAt === undefined ? t('connected') : `${t('connected')} · ${shortAgo(t, verifiedAt)}`}
          </Tag>
        )}
        {state === 'unverified' && <Tag tone="neutral"><Status tone="warn" />{t('connState.unverified')}</Tag>}
        {state === 'none' && <Tag tone="neutral">{t(`cost.${row.cost}`)}</Tag>}
        {state === 'signin' && <Tag tone="warning"><Status tone="warn" />{t('connState.expired')}</Tag>}
        {state === 'unreachable' && <Tag tone="warning"><Status tone="warn" />{t('connState.unreachable')}</Tag>}
        {state === 'off' && <Tag tone="neutral">{t('dir.off')}</Tag>}
        {state === 'unconnectable' && <Tag tone="neutral">{t('dir.notYet')}</Tag>}
        {showMetered && <Tag tone="neutral">{t('cost.metered')}</Tag>}
      </>
    )
  }

  const endOf = (row: AppRow): ReactNode => {
    if (row.kind === 'catalogue') return <ArrowUpRight size={16} aria-hidden="true" />
    const state = effectiveRowState(row)
    if (state !== 'none' && state !== 'unconnectable') {
      return <MoreMenu label={t('dir.moreFor', { name: row.name })} items={menuOf(row)} />
    }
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

  const toRow = (row: AppRow): ReactNode => {
    const state = effectiveRowState(row)
    return (
      <DirectoryRow
        key={row.id}
        name={row.name}
        summary={row.summary}
        mark={row.mark}
        dim={state === 'off' || state === 'unconnectable'}
        tags={tagsOf(row)}
        {...(row.kind === 'catalogue' ? { href: row.upstream } : { onOpen: () => { props.onOpen(row) } })}
        end={endOf(row)}
      />
    )
  }

  const narrowed = query.trim() !== ''
    || filter.purpose !== undefined
    || filter.family !== undefined
    || filter.cost !== undefined
    || filter.state !== undefined
    || filter.unconnectable

  const featuredRows = useMemo(() => {
    if (narrowed) return []
    return shown
      .map(row => ({ row, rank: featuredRankOf(row) }))
      .filter((entry): entry is { readonly row: AppRow; readonly rank: number } => entry.rank !== undefined)
      .sort((a, b) => a.rank - b.rank)
      .map(entry => entry.row)
  }, [narrowed, shown])

  const featuredIds = useMemo(() => new Set(featuredRows.map(row => row.id)), [featuredRows])
  const visiblePurposes = useMemo(
    () => PURPOSE_GROUPS.filter(group => (purposeCounts.get(group) ?? 0) > 0 || filter.purpose === group),
    [purposeCounts, filter.purpose],
  )
  const showNav = !filter.unconnectable && (visiblePurposes.length > 1 || filter.purpose !== undefined)

  return (
    <div className={css.appsLayout} data-nav={showNav ? 'true' : undefined}>
      {showNav && (
        <nav className={css.purposeNav} aria-label={t('purpose.nav')}>
          <button
            type="button"
            className={css.purposeItem}
            aria-pressed={filter.purpose === undefined}
            onClick={() => { onFilter({ ...filter, purpose: undefined }) }}
          >
            <span className={css.purposeLabel}>{t('purpose.all')}</span>
            <span className={css.purposeCount}>{baseRows.length}</span>
          </button>
          {visiblePurposes.map(purpose => (
            <button
              key={purpose}
              type="button"
              className={css.purposeItem}
              aria-pressed={filter.purpose === purpose}
              onClick={() => { onFilter({ ...filter, purpose: filter.purpose === purpose ? undefined : purpose }) }}
            >
              <span className={css.purposeLabel}>{t(purposeKey(purpose))}</span>
              <span className={css.purposeCount}>{purposeCounts.get(purpose) ?? 0}</span>
            </button>
          ))}
        </nav>
      )}
      <div className={css.appsMain}>
        <RowList>
          {shown.length === 0 && (
            <EmptyState
              illustration={narrowed ? 'search-none' : 'apps'}
              title={query === '' ? t('dir.noApps') : t('dir.noAppsFor', { q: query })}
              body={narrowed ? t('noMatchBody') : t('dir.noAppsBody')}
              action={narrowed ? <Button variant="primary" onClick={onClear}>{t('clearFilters')}</Button> : undefined}
            />
          )}
          {featuredRows.length > 0 && (
            <Section key="featured" title={t('dir.featured')} count={featuredRows.length}>
              {featuredRows.map(toRow)}
            </Section>
          )}
          {PURPOSE_GROUPS.map((purpose) => {
            const members = shown.filter(row => row.purpose === purpose && !featuredIds.has(row.id))
            return members.length === 0 ? null : (
              <Section key={purpose} title={t(purposeKey(purpose))} count={members.length}>
                {members.map(toRow)}
              </Section>
            )
          })}
          {hidden > 0 && (
            <p className={css.hint}>
              <Status tone="off">{t('dir.hiddenUnconnectable', { n: hidden })}</Status>
              <Button size="xs" variant="secondary" onClick={() => { onFilter({ ...filter, unconnectable: true }) }}>{t('dir.show')}</Button>
            </p>
          )}
        </RowList>
      </div>
    </div>
  )
}
