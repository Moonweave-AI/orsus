/** Rows, sections, and placeholders shared by the three tabs of the Plugins page. */

import { useContext, type KeyboardEvent, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import { IconButton, Skeleton, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import { safeWebUrl } from '../app-views/fields.ts'
import { ViewOnly } from '../view-only.ts'
import css from './directory.module.css'

/** Menu entries of {@link MoreMenu}. */
export type MoreItems = Parameters<typeof kit.Menu>[0]['items']

/**
 * The `…` button of a row or heading.
 * @param props - accessible name and entries.
 * @returns the menu with its trigger.
 */
export function MoreMenu({ label, items }: { readonly label: string; readonly items: MoreItems }): ReactNode {
  return (
    <kit.Menu
      align="end"
      items={items}
      trigger={trigger => (
        <IconButton ref={trigger.ref} icon={Ellipsis} label={label} aria-expanded={trigger['aria-expanded']} onClick={() => { trigger.onClick() }} />
      )}
    />
  )
}

/** Props of {@link DirectoryRow}. */
export interface DirectoryRowProps {
  readonly name: string
  readonly summary: string
  readonly mark?: string | undefined
  /** Replaces the app mark, for skills and plugins that bring their own glyph. */
  readonly glyph?: ReactNode | undefined
  /** Short facts after the name. */
  readonly tags?: ReactNode | undefined
  /** Text drawn weaker: switched off or not connectable. */
  readonly dim?: boolean | undefined
  /** Opens the entry's page. */
  readonly onOpen?: (() => void) | undefined
  /** Outside page; the row is a link to it instead of a button. */
  readonly href?: string | undefined
  /** The one control at the row end. */
  readonly end?: ReactNode | undefined
}

/**
 * One entry: mark, name, one line, and one control at the end.
 * @param props - content and actions.
 * @returns the row.
 */
export function DirectoryRow({ name, summary, mark, glyph, tags, dim, onOpen, href, end }: DirectoryRowProps): ReactNode {
  const content = (
    <>
      {glyph ?? <BrandAppMark name={name} mark={mark} className={css.markTile} />}
      <span className={css.text}>
        <span className={css.name}>
          <span className={css.nameText}>{name}</span>
          {tags !== undefined && tags !== null && tags !== false && <span className={css.tags}>{tags}</span>}
        </span>
        <span className={css.desc}>{summary}</span>
      </span>
    </>
  )
  const safeHref = safeWebUrl(href)
  return (
    <li className={css.row} data-dim={dim === true ? 'true' : undefined}>
      {href === undefined
        ? <button type="button" className={css.hit} data-row-hit="" aria-label={name} onClick={onOpen}>{content}</button>
        : safeHref === undefined
          ? <span className={css.hit}>{content}</span>
          : <a className={css.hit} data-row-hit="" aria-label={name} href={safeHref} target="_blank" rel="noopener noreferrer">{content}</a>}
      {end !== undefined && <span className={css.end}>{end}</span>}
    </li>
  )
}

/** Move the focus between rows with the arrow keys; Enter opens through the focused button. */
function onRowKeys(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row-hit]')]
  const at = rows.indexOf(event.target as HTMLElement)
  if (at < 0) return
  event.preventDefault()
  rows[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

/**
 * Container that gives its rows arrow-key movement.
 * @param props - sections.
 * @returns the container.
 */
export function RowList({ children }: { readonly children: ReactNode }): ReactNode {
  return <div onKeyDown={onRowKeys}>{children}</div>
}

/**
 * A titled group of rows.
 * @param props - title, count, and rows.
 * @returns the section.
 */
export function Section({ title, count, children }: {
  readonly title: string
  readonly count: number
  readonly children: ReactNode
}): ReactNode {
  return (
    <section className={css.sec} aria-label={title}>
      <h2 className={css.secTitle}>{title}<span className={css.count}>{count}</span></h2>
      <ul className={css.grid} style={{ listStyle: 'none', padding: 0, margin: 0 }}>{children}</ul>
    </section>
  )
}

/**
 * Placeholder rows with the measures of real ones.
 * @param props - accessible name of the busy region.
 * @returns the placeholder.
 */
export function RowsSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.grid} role="status" aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3, 4, 5].map(row => (
        <div key={row} className={css.skRow}>
          <Skeleton width={36} height={36} radius={8} />
          <div className={css.skText}>
            <Skeleton height={14} width={110 + (row % 3) * 24} />
            <Skeleton height={12} width={190 + (row % 2) * 40} />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * A status dot with neutral text.
 * @param props - tone and words.
 * @returns the status.
 */
export function Status({ tone, children }: { readonly tone: 'ok' | 'warn' | 'bad' | 'off'; readonly children?: ReactNode }): ReactNode {
  return <span className={css.status}><span className={css.dot} data-tone={tone} />{children}</span>
}

/** @returns why the member cannot change anything, or `undefined`. */
export const useViewOnly = (): string | undefined => useContext(ViewOnly)
