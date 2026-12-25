/**
 * Compact card of a database embedded in a page: its table or board view over the latest unfinished rows.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseEmbed
 */

import type { ReactNode } from 'react'
import { ArrowUpRight, Plus, Table2 } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import type { DbRowEntity, DbRowStatus, DbViewEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { I, PersonAvatar, useIndicator } = kit

/** Board columns of the card; finished rows are listed on the database's own page. */
const BOARD_STATUSES: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked']

/** Rows one card lists. */
const EMBED_ROWS = 5

/** Props of {@link DatabaseEmbed}. */
export interface DatabaseEmbedProps {
  readonly t: DocsT
  readonly title: string
  /** Rows after the embed's saved filters and sorts. */
  readonly rows: readonly DbRowEntity[]
  /** Whether the embed saved filters of its own; without them finished rows are left out. */
  readonly filtered: boolean
  /** One table and one board view, as far as the database has them. */
  readonly views: readonly DbViewEntity[]
  readonly view: 'table' | 'board'
  readonly viewName: (view: DbViewEntity) => string
  readonly personOf: (id: string) => Person | undefined
  readonly statusBadge: (status: DbRowStatus) => ReactNode
  readonly formatDate: (iso: string) => string
  readonly onView: (view: DbViewEntity) => void
  readonly onRow: (rowId: string) => void
  readonly onOpen: () => void
  /** Absent when the reader may not add rows. */
  readonly onAdd?: () => void
}

/**
 * Render an embedded database as a compact card.
 * @param props - the database's title, rows, views, and row actions.
 * @returns the card.
 */
export function DatabaseEmbed(props: DatabaseEmbedProps): ReactNode {
  const { t, view } = props
  const tabsRef = useIndicator<HTMLDivElement>('[aria-selected="true"]', view)
  const rows = props.filtered ? props.rows : props.rows.filter(row => row.status !== 'done')
  const avatar = (id: string): ReactNode => {
    const person = props.personOf(id)
    if (person === undefined) return null
    return <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} size={18} presence />
  }
  return (
    <div className={css.dbEmbed}>
      <div className={css.dbEmbedHead}>
        <I icon={Table2} size={14} />
        <span className={css.dbEmbedTitle}>{props.title}</span>
        <div ref={tabsRef} className={css.dbEmbedTabs} role="tablist" aria-label={t('db.views')}>
          {props.views.map(item => (
            <Button variant="ghost" size="sm" key={item.id} role="tab" className={css.dbEmbedTab} aria-selected={item.kind === view} onClick={() => { props.onView(item) }}>
              {props.viewName(item)}
            </Button>
          ))}
        </div>
        <span className={css.grow} />
        {props.filtered ? null : <span className={css.dbEmbedChip}>{t('db.embed.notDone')}</span>}
        <Button variant="ghost" size="xs" icon={<I icon={ArrowUpRight} size={14} />} onClick={props.onOpen}>{t('db.embed.open')}</Button>
      </div>
      {view === 'table' ? (
        <div role="table">
          <div className={`${css.dbEmbedRow} ${css.dbEmbedRowHead}`} role="row">
            <span>{t('db.col.name')}</span><span>{t('db.col.status')}</span><span>{t('db.col.owner')}</span><span className={css.dbEmbedEnd}>{t('db.embed.target')}</span>
          </div>
          {rows.slice(-EMBED_ROWS).map(row => (
            <button key={row.id} type="button" role="row" className={css.dbEmbedRow} onClick={() => { props.onRow(row.id) }}>
              <span className={css.dbEmbedName}>{row.title}</span>
              <span>{props.statusBadge(row.status)}</span>
              <span className={css.dbEmbedOwner}>{avatar(row.owner)}<span>{props.personOf(row.owner)?.name}</span></span>
              <span className={css.dbEmbedDate}>{row.date === '' ? '' : props.formatDate(row.date)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className={css.dbEmbedBoard}>
          {BOARD_STATUSES.map(status => ({ status, held: rows.filter(row => row.status === status) })).map(({ status, held }) => (
            <div key={status} className={css.dbEmbedCol}>
              <div className={css.dbEmbedColHead}>
                {props.statusBadge(status)}<span>{held.length}</span>
              </div>
              {held.slice(-EMBED_ROWS).map(row => (
                <button key={row.id} type="button" className={css.dbEmbedCard} onClick={() => { props.onRow(row.id) }}>
                  <span>{row.title}</span>
                  {avatar(row.owner)}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {props.onAdd === undefined ? null : (
        <button type="button" className={css.dbEmbedAdd} onClick={props.onAdd}><I icon={Plus} size={14} />{t('db.new')}</button>
      )}
    </div>
  )
}
