/**
 * The database property list: one row per column with its type, rename, type change, delete and visibility.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/PropsPopover
 */

import { Fragment, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Eye, EyeOff, Plus, Trash2, type LucideIcon } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import type { DbPropertyEntity, DbPropertyType } from './types.ts'
import css from './Docs.module.css'

const { I, IconButton, InlineText, Popover } = kit

/** One column as the list shows it. */
export interface PropRow {
  readonly col: DbPropertyEntity
  readonly name: string
  readonly icon: LucideIcon
  readonly visible: boolean
}

/** Props of {@link PropsPopover}. */
export interface PropsPopoverProps {
  readonly t: DocsT
  readonly rows: readonly PropRow[]
  readonly types: readonly { readonly id: DbPropertyType; readonly label: string; readonly icon: LucideIcon }[]
  readonly onToggle: (col: DbPropertyEntity) => void
  readonly onRename: (col: DbPropertyEntity, name: string) => void
  readonly onType: (col: DbPropertyEntity, type: DbPropertyType) => void
  readonly onDelete: (col: DbPropertyEntity) => void
  readonly onDuplicate?: (col: DbPropertyEntity) => void
  /** Add a column of the chosen type under a numbered name. */
  readonly onAdd: (type: DbPropertyType) => void
}

/**
 * Render the Properties button and its popover. Nothing is locked: every column can be renamed, retyped, hidden, duplicated, or deleted.
 * @param props - columns, types and the column commands.
 * @returns the trigger and, while open, the list.
 */
export function PropsPopover({ t, rows, types, onToggle, onRename, onType, onDelete, onDuplicate, onAdd }: PropsPopoverProps): ReactNode {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [typeFor, setTypeFor] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const close = (): void => { setOpen(false); setTypeFor(null); setDeleting(null); setDraft(null); setAdding(false) }
  return (
    <Fragment>
      <Button ref={anchor} variant="ghost" size="sm" aria-label={t('db.properties')} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { if (open) close(); else setOpen(true) }}>
        <I icon={Eye} size={14} />
        <span className={css.dbLabel}>{t('db.properties')}</span>
      </Button>
      {open ? (
        <Popover anchor={anchor} open align="end" width={300} role="presentation" onClose={close}>
          <div className={css.propsList} role="dialog" aria-label={t('db.properties')}>
            <div className={css.propsLabel}>{t('db.properties')}<span>{rows.length}</span></div>
            {rows.map(({ col, name, icon, visible }) => {
              const isPrimaryName = col.id === 'name'
              const locked = col.locked === true
              const canDelete = !isPrimaryName && !locked && rows.length > 1
              const canHide = !locked && (rows.filter(r => r.visible).length > 1 || !visible)
              const currentType = col.type === 'multi' ? 'multi_select' : col.type
              const type = types.find(item => item.id === currentType)
              return (
                <Fragment key={col.id}>
                  <div className={css.propsRow}>
                    <span className={css.propsIcon}><I icon={icon} size={14} /></span>
                    <span className={css.grow}>
                      {locked ? (
                        <span>{name}</span>
                      ) : (
                        <InlineText
                          value={draft?.id === col.id ? draft.name : name}
                          onChange={(next) => { setDraft({ id: col.id, name: next }) }}
                          onCommit={(next) => { setDraft(null); if (next.trim() !== '' && next.trim() !== name) onRename(col, next.trim()) }}
                          onCancel={() => { setDraft(null) }}
                          ariaLabel={`${t('db.propName')} ${name}`}
                        />
                      )}
                    </span>
                    {isPrimaryName || locked ? null : (
                      <Button variant="ghost" size="xs" className={css.propsTypeName} aria-expanded={typeFor === col.id} onClick={() => { setTypeFor(typeFor === col.id ? null : col.id) }}>
                        {type?.label ?? col.type}
                      </Button>
                    )}
                    {onDuplicate && !isPrimaryName && !locked && (
                      <IconButton icon={Copy} size="xs" label={`${t('db.propDuplicate')} ${name}`} onClick={() => { onDuplicate(col) }} />
                    )}
                    {canDelete ? <IconButton icon={Trash2} size="xs" label={`${t('db.propDelete')} ${name}`} onClick={() => { setTypeFor(null); setDeleting(col.id) }} /> : null}
                    <IconButton icon={visible ? Eye : EyeOff} size="xs" disabled={!canHide} label={`${t(visible ? 'db.propHide' : 'db.propShow')} ${name}`} onClick={() => { onToggle(col) }} />
                  </div>
                  {typeFor === col.id ? (
                    <div role="group" aria-label={t('db.propType')}>
                      {types.map(item => (
                        <button key={item.id} type="button" aria-pressed={item.id === currentType} className={css.propsType}
                          onClick={() => { setTypeFor(null); if (item.id !== currentType) onType(col, item.id) }}>
                          <I icon={item.icon} size={16} /><span className={css.grow}>{item.label}</span>
                          {item.id === currentType ? <I icon={Check} size={14} /> : null}
                        </button>
                      ))}
                      <p className={css.caption}>{t('db.propTypeHint')}</p>
                    </div>
                  ) : null}
                  {deleting === col.id ? (
                    <div className={css.propsRow} role="alertdialog" aria-label={t('db.propDelete')}>
                      <span className={css.grow}>{t('db.propRemoveAsk', { name })}</span>
                      <Button variant="ghost" size="xs" onClick={() => { setDeleting(null); onDelete(col) }}>{t('db.delete')}</Button>
                      <Button variant="ghost" size="xs" onClick={() => { setDeleting(null) }}>{t('cancel')}</Button>
                    </div>
                  ) : null}
                </Fragment>
              )
            })}
            <div className={css.propsSep} role="separator" />
            {adding ? (
              <div role="group" aria-label={t('db.newPropertyType')}>
                <div className={css.propsLabel}>{t('db.newPropertyType')}</div>
                {types.map(item => (
                  <button key={item.id} type="button" className={css.propsType} onClick={() => { setAdding(false); onAdd(item.id) }}>
                    <I icon={item.icon} size={16} /><span className={css.grow}>{item.label}</span>
                  </button>
                ))}
              </div>
            ) : (
              <button type="button" className={css.propsType} onClick={() => { setAdding(true) }}>
                <I icon={Plus} size={16} /><span className={css.grow}>{t('db.newProperty')}</span>
              </button>
            )}
          </div>
        </Popover>
      ) : null}
    </Fragment>
  )
}
