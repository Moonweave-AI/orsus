/**
 * One row of a tree or folder list: depth indent, expand chevron, icon, label, and trailing meta.
 * Rows carry `data-tree-*` attributes that {@link useTreeKeys} reads, so every tree in the product
 * shares one look and one keyboard model.
 */
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { useRef } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '../icons/index.tsx'
import { treeKeyAction, TYPEAHEAD_MS, type TreeRow as TreeRowModel } from './tree-keys.ts'
import css from './TreeRow.module.css'

export { treeKeyAction, TYPEAHEAD_MS, type TreeKeyAction, type TreeRow as TreeRowModel } from './tree-keys.ts'

/** Props for {@link TreeRow}. */
export interface TreeRowProps {
  /** Plain text of the row, matched by typeahead. */
  name: string
  /** Localized row content; truncated to one line. */
  label?: ReactNode | undefined
  /** Nesting depth; 0 for the first level. */
  depth?: number | undefined
  /** `branch` rows can expand and show a chevron; `leaf` rows keep the chevron's space. */
  kind?: 'branch' | 'leaf' | undefined
  /** Whether a branch is expanded. */
  expanded?: boolean | undefined
  /** Whether the row is the current selection. */
  selected?: boolean | undefined
  /** Leading icon after the chevron. */
  icon?: ReactNode | undefined
  /** Right-aligned secondary text such as a size or a count. */
  meta?: ReactNode | undefined
  /** Tooltip text for the row. */
  title?: string | undefined
  /** Accessible name of the chevron toggle. */
  toggleLabel?: string | undefined
  /** Activates the row: opens a leaf or a branch destination. */
  onOpen: () => void
  /** Toggles a branch from the chevron; arrow keys call it too. Omit for a branch that cannot fold. */
  onToggle?: (() => void) | undefined
}

/**
 * Render one tree row.
 * @param props - Content slots, depth, state, and callbacks.
 * @returns A keyboard-focusable row button.
 */
export function TreeRow({
  name, label, depth = 0, kind = 'leaf', expanded = false, selected = false, icon, meta, title, toggleLabel, onOpen, onToggle,
}: TreeRowProps): ReactNode {
  const branch = kind === 'branch'
  return (
    <button
      type="button"
      className={clsx(css.row, selected && css.selected)}
      style={{ '--tree-depth': depth } as CSSProperties}
      aria-expanded={branch ? expanded : undefined}
      aria-current={selected ? 'true' : undefined}
      title={title ?? name}
      data-tree-row
      data-tree-name={name}
      data-tree-kind={kind}
      data-tree-depth={depth}
      onClick={onOpen}
    >
      {branch
        ? (
          <span
            className={css.chevron}
            role="presentation"
            aria-label={toggleLabel}
            data-tree-toggle
            onClick={onToggle === undefined ? undefined : (event) => { event.stopPropagation(); onToggle() }}
          >
            {expanded ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          </span>
        )
        : <span className={css.chevronGap} />}
      {icon !== undefined && <span className={css.icon}>{icon}</span>}
      <span className={css.label}>{label ?? name}</span>
      {meta !== undefined && <span className={css.meta}>{meta}</span>}
    </button>
  )
}

/**
 * Keyboard handling for a container of {@link TreeRow}s: arrow keys, Home, End, Left/Right to
 * collapse, expand or climb, and typeahead by name prefix.
 * @returns the `onKeyDown` handler to put on the container that holds the rows.
 */
export function useTreeKeys(): (event: KeyboardEvent<HTMLElement>) => void {
  const typed = useRef({ prefix: '', at: 0 })
  return (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return
    const focused = event.target.closest<HTMLElement>('[data-tree-row]')
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tree-row]')]
    const current = focused === null ? -1 : buttons.indexOf(focused)
    if (current === -1) return
    const rows: TreeRowModel[] = buttons.map(button => ({
      name: button.dataset['treeName'] ?? '',
      depth: Number(button.dataset['treeDepth'] ?? 0),
      directory: button.dataset['treeKind'] === 'branch',
      expanded: button.getAttribute('aria-expanded') === 'true',
    }))
    const expired = Date.now() - typed.current.at > TYPEAHEAD_MS
    const action = treeKeyAction(rows, current, event.key, expired ? '' : typed.current.prefix)
    if (action === undefined) return
    event.preventDefault()
    const target = buttons[action.index]
    if (action.kind === 'expand' || action.kind === 'collapse') {
      target?.querySelector<HTMLElement>('[data-tree-toggle]')?.click()
      return
    }
    if (action.kind === 'typeahead') typed.current = { prefix: action.prefix, at: Date.now() }
    target?.focus()
  }
}
