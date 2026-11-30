/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Dialogs over the Docs page: share, new page, move, delete, and trash. */
import { useState, type ReactNode } from 'react'
import {
  Button, ConfirmDialog, CreateDialog, Dialog, IconChevronRightOutlineRegular, IconCopyOutlineRegular, IconDatabaseOutlineRegular,
  IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular, PropertyPill, QuietField,
  SettingRow, SettingsDialog, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { ago, personOf } from './people.ts'
import { backlinksOf, buildTree, descendantsOf, flatten, type TreeNode } from './tree.ts'
import type { DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { Avatar, EmptyState, I, Menu, Segmented } = lab

/** Props every dialog shares. */
export interface DialogProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  /** Report an outcome: a failure shows its reason, a success with an undo offers it. */
  readonly report: (outcome: Outcome, done?: string) => void
  readonly onClose: () => void
}

const cancel = (t: DocsT): { cancelLabel: string; closeLabel: string } => ({ cancelLabel: t('cancel'), closeLabel: t('close') })

/** Role menu of one person on the share list. */
function RoleMenu({ t, value, onChange, onRemove }: { readonly t: DocsT; readonly value: 'edit' | 'view'; readonly onChange: (role: 'edit' | 'view') => void; readonly onRemove: () => void }): ReactNode {
  return (
    <Menu align="end" width={200} label={t('share.role')}
      trigger={p => <button ref={p.ref} type="button" className={css.roleButton} aria-expanded={p.open} aria-haspopup="menu" onClick={p.onClick}>
        {t(value === 'edit' ? 'role.canEdit' : 'role.canView')}<I icon={IconChevronRightOutlineRegular} size={12} /></button>}
      items={[
        { id: 'edit', label: t('role.canEdit'), checked: value === 'edit', onSelect: () => { onChange('edit') } },
        { id: 'view', label: t('role.canView'), checked: value === 'view', onSelect: () => { onChange('view') } },
        { type: 'sep' }, { id: 'remove', label: t('share.remove'), danger: true, onSelect: onRemove },
      ]} />
  )
}

/**
 * Share dialog: the people and agents with access, and who can be added. General access, inheritance, and public links
 * are shown as in the lab and disabled with their reason.
 * @param props - doc, commands, and people.
 * @returns the dialog.
 */
export function ShareDialog({ t, commands, doc, people, report, onClose }: DialogProps & { readonly doc: DocEntity }): ReactNode {
  const [query, setQuery] = useState('')
  const owner = doc.by === undefined ? undefined : personOf(people, doc.by)
  const candidates = query === '' ? [] : people.filter(person => person.id !== doc.by && !doc.shares.some(share => share.who === person.id)
    && person.name.toLowerCase().includes(query.toLowerCase()))
  const share = async (who: string, role: 'edit' | 'view'): Promise<void> => { report(await commands.run('shareDoc', { doc: doc.id, who, role })) }
  const soon = t('reason.notAvailable')
  return (
    <SettingsDialog title={t('share.title', { title: doc.title })} size="md" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" icon={<IconCopyOutlineRegular size={14} />} disabled title={soon}>{t('share.copyLink')}</Button><span className={css.grow} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}>
      <QuietField value={query} onChange={setQuery} label={t('share.add')} placeholder={t('share.add')} width="100%" autoFocus />
      {query === '' ? null : candidates.length > 0
        ? candidates.map(person => <SettingRow key={person.id} label={person.name} desc={person.kind === 'agent' ? t('person.agent') : undefined}
          leading={<Avatar kind={person.kind} name={person.name} size={22} />} onClick={() => { void share(person.id, 'view'); setQuery('') }}
          control={<span className={css.caption}>{t('share.addAction')}</span>} />)
        : <p className={css.caption}>{t('share.noMatch')}</p>}
      {owner === undefined ? null : <SettingRow leading={<Avatar kind={owner.kind} name={owner.name} size={24} />}
        label={<>{owner.name}{owner.self ? <span className={css.dim}> {t('share.you')}</span> : null}</>}
        control={<span className={css.caption}>{t('role.owner')}</span>} />}
      {doc.shares.map((entry) => {
        const person = personOf(people, entry.who)
        return <SettingRow key={entry.who} leading={<Avatar kind={person.kind} name={person.name} size={24} />} label={person.name}
          desc={person.kind === 'agent' ? t('share.agentNote') : undefined}
          control={<RoleMenu t={t} value={entry.role} onChange={(role) => { void share(entry.who, role) }}
            onRemove={() => { void commands.run('unshareDoc', { doc: doc.id, who: entry.who }).then((outcome) => { report(outcome, t('share.removed', { name: person.name })) }) }} />} />
      })}
      <SettingRow label={t('share.inherit')} desc={t('share.inherit.desc')} dimmed reason={soon} />
      <SettingRow label={t('share.general')} desc={t('share.general.desc')} dimmed reason={soon} />
      <SettingRow label={t('share.link')} desc={t('share.link.desc')} dimmed reason={soon} />
    </SettingsDialog>
  )
}

/** Page types of the new-page dialog; only the blank page and the database exist on the Host. */
const STARTERS: readonly { readonly id: 'blank' | 'db' | 'meeting' | 'brief' | 'runbook' | 'decision' | 'checklist'; readonly icon: typeof IconListPenOutlineRegular }[] = [
  { id: 'blank', icon: IconListPenOutlineRegular }, { id: 'meeting', icon: IconListPenOutlineRegular }, { id: 'brief', icon: IconListPenOutlineRegular },
  { id: 'runbook', icon: IconListPenOutlineRegular }, { id: 'decision', icon: IconListPenOutlineRegular }, { id: 'db', icon: IconDatabaseOutlineRegular },
  { id: 'checklist', icon: IconListPenOutlineRegular },
]

/**
 * New-page dialog under the open page. Templates other than the blank page and the database are shown and disabled.
 * @param props - parent doc, commands, and the open callback.
 * @returns the dialog.
 */
export function TemplatesDialog({ t, commands, docs, parent, report, onClose, onOpen }: DialogProps & { readonly parent: DocEntity | null; readonly onOpen: (id: string) => void }): ReactNode {
  const [choice, setChoice] = useState<'blank' | 'db'>('blank')
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const parentId = parent?.id ?? null
  const siblings = docs.filter(doc => doc.trashed !== true && doc.parent === parentId).map(doc => doc.title.toLowerCase())
  const dup = title.trim() !== '' && siblings.includes(title.trim().toLowerCase())
  const create = async (): Promise<void> => {
    const base = title.trim() === '' ? t('title.untitled') : title.trim()
    const outcome = await commands.run('createDoc', { title: dup ? `${base} (2)` : base, parent: parentId, kind: choice === 'db' ? 'db' : 'page' })
    report(outcome)
    if (outcome.ok) onOpen((outcome.value as { readonly id: string }).id)
    onClose()
  }
  return (
    <CreateDialog heading={t('new.title')} context={<PropertyPill label={t('new.location')} icon={<I icon={IconFolderOpenOutlineRegular} size={14} />}>{parent?.title ?? t('new.top')}</PropertyPill>}
      title={title} onTitle={setTitle} titlePlaceholder={t('title.untitled')} titleLabel={t('title.label')} desc={desc} onDesc={setDesc} descPlaceholder={t('new.desc')}
      pills={STARTERS.map((starter) => {
        const live = starter.id === 'blank' || starter.id === 'db'
        const pill = <PropertyPill label={t(`starter.${starter.id}`)} active={choice === starter.id} icon={<I icon={starter.icon} size={14} />}
          onClick={() => { if (starter.id === 'blank' || starter.id === 'db') setChoice(starter.id) }}>{t(`starter.${starter.id}`)}</PropertyPill>
        return live ? <span key={starter.id}>{pill}</span> : <span key={starter.id} className={css.disabled} title={t('reason.notAvailable')}>{pill}</span>
      })}
      createLabel={t('new.create')} onCreate={() => { void create() }} onClose={onClose} {...cancel(t)} dirty={title.trim() !== '' || desc.trim() !== ''}
      discard={{ title: t('discard.title'), body: t('discard.body'), confirm: t('discard.confirm'), cancel: t('discard.keep') }}>
      <p className={css.caption} role="status">{t(choice === 'db' ? 'new.db.desc' : 'new.blank.desc')}{dup ? ` · ${t('new.dup', { title: title.trim() })}` : ''}</p>
    </CreateDialog>
  )
}

/** Destination row of the move dialog. */
function Destination({ row, own, chosen, onChoose, t }: { readonly row: { readonly node: TreeNode; readonly depth: number }; readonly own: ReadonlySet<string>; readonly chosen: string | null; readonly onChoose: (id: string) => void; readonly t: DocsT }): ReactNode {
  const bad = own.has(row.node.doc.id)
  const active = chosen === row.node.doc.id
  return (
    <button type="button" role="option" aria-selected={active} aria-disabled={bad} disabled={bad} className={css.dest} data-active={active || undefined}
      style={{ paddingLeft: 8 + row.depth * 16 }} onClick={() => { onChoose(row.node.doc.id) }}>
      <I icon={row.node.doc.kind === 'folder' ? IconFolderOpenOutlineRegular : IconListPenOutlineRegular} />
      <span className={css.grow}>{row.node.doc.title}</span>{bad ? <span className={css.caption}>{t('move.self')}</span> : null}
    </button>
  )
}

/**
 * Destination picker for moving a page. A page cannot move into itself or its own sub-pages.
 * @param props - moved doc and commands.
 * @returns the dialog.
 */
export function MoveDialog({ t, commands, docs, doc, report, onClose }: DialogProps & { readonly doc: DocEntity }): ReactNode {
  const [query, setQuery] = useState('')
  const [dest, setDest] = useState<{ readonly id: string | null } | null>(null)
  const all = flatten(buildTree(docs))
  const own = new Set([doc.id as string, ...descendantsOf(docs, doc.id)])
  const options = all.filter(row => row.node.doc.kind !== 'db' && row.node.doc.title.toLowerCase().includes(query.toLowerCase()))
  const move = async (parent: string | null): Promise<void> => {
    const outcome = await commands.run('moveDoc', { id: doc.id, parent })
    report(outcome, t('move.done', { title: options.find(row => row.node.doc.id === parent)?.node.doc.title ?? t('new.top') }))
    onClose()
  }
  return (
    <Dialog title={t('move.title', { title: doc.title })} size="sm" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>{dest === null
        ? <Button variant="primary" disabled>{t('move.action')}</Button>
        : <Button variant="primary" onClick={() => { void move(dest.id) }}>{t('move.action')}</Button>}</>}>
      <QuietField autoFocus value={query} onChange={setQuery} placeholder={t('move.search')} label={t('move.search')} width="100%" />
      <div className={css.destList} role="listbox" aria-label={t('move.search')}>
        {query === '' ? <button type="button" role="option" aria-selected={dest?.id === null} className={css.dest} data-active={dest?.id === null || undefined} onClick={() => { setDest({ id: null }) }}>
          <I icon={IconFolderOpenOutlineRegular} /><span className={css.grow}>{t('new.top')}</span></button> : null}
        {options.map(row => <Destination key={row.node.doc.id} row={row} own={own} chosen={dest?.id ?? null} onChoose={(id) => { setDest({ id }) }} t={t} />)}
        {options.length === 0 ? <p className={css.caption}>{t('move.none')}</p> : null}
      </div>
    </Dialog>
  )
}

/**
 * Confirmation for moving a page to trash, listing the sub-pages that go with it and the pages that link to it.
 * @param props - deleted doc and commands.
 * @returns the dialog.
 */
export function DeleteDialog({ t, commands, docs, doc, report, onClose, onDone }: DialogProps & { readonly doc: DocEntity; readonly onDone: (id: string) => void }): ReactNode {
  const sub = descendantsOf(docs, doc.id).length
  const links = backlinksOf(docs, doc.id)
  const remove = async (): Promise<void> => {
    const outcome = await commands.run('deleteDoc', { id: doc.id })
    report(outcome, t('delete.done', { title: doc.title }))
    if (outcome.ok) onDone(doc.id)
    onClose()
  }
  return (
    <ConfirmDialog title={t('delete.title', { title: doc.title })} confirmLabel={t('delete.confirm')} {...cancel(t)} onClose={onClose} onConfirm={() => { void remove() }}>
      <ul className={css.consequences}>
        <li>{t('delete.trash')}</li>
        {sub > 0 ? <li>{t('delete.sub', { count: sub })}</li> : null}
        <li>{links.length > 0 ? t('delete.links', { count: links.length, titles: links.map(link => link.title).join(', ') }) : t('delete.noLinks')}</li>
        {doc.agent === undefined ? null : <li>{t('delete.agent')}</li>}
        {doc.kind === 'db' ? <li>{t('delete.db')}</li> : null}
      </ul>
    </ConfirmDialog>
  )
}

/**
 * Trash: restore, delete forever with confirmation, search, and the empty state. Each row is a page deleted on its own or the
 * top of a deleted sub-tree.
 * @param props - docs, commands, and people.
 * @returns the dialog.
 */
export function TrashDialog({ t, lang, now, commands, docs, people, report, onClose }: DialogProps): ReactNode {
  const [query, setQuery] = useState('')
  const [by, setBy] = useState<'all' | 'agents'>('all')
  const [asking, setAsking] = useState<DocEntity | 'all' | null>(null)
  const trashed = docs.filter(doc => doc.trashed === true)
  const roots = trashed.filter(doc => doc.trashedWith === doc.id)
  const titleOf = (id: string | null): DocEntity | undefined => trashed.find(doc => doc.id === id)
  const orphan = (doc: DocEntity): boolean => doc.parent !== null && titleOf(doc.parent) !== undefined
  const shown = roots.filter(doc => doc.title.toLowerCase().includes(query.toLowerCase())
    && (by === 'all' || personOf(people, doc.trashedBy ?? doc.by ?? '').kind === 'agent'))
  const restore = async (doc: DocEntity): Promise<void> => {
    if (orphan(doc)) report(await commands.run('moveDoc', { id: doc.id, parent: null }))
    report(await commands.run('restoreDoc', { id: doc.id }), orphan(doc) ? t('trash.restoredTop', { title: doc.title }) : t('trash.restored', { title: doc.title }))
  }
  const forever = async (ids: readonly string[]): Promise<void> => {
    for (const id of ids) report(await commands.run('purgeDoc', { id }), t('trash.purged'))
    setAsking(null)
  }
  return (
    <Dialog title={t('trash.title')} description={t('trash.desc')} size="md" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" disabled={roots.length === 0} onClick={() => { setAsking('all') }}>{t('trash.empty.action')}</Button><span className={css.grow} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}>
      {roots.length === 0
        ? <EmptyState icon={IconTrashOutlineRegular} title={t('trash.empty.title')} desc={t('trash.empty.desc')} />
        : <>
          <div className={css.trashBar}>
            <QuietField value={query} onChange={setQuery} placeholder={t('trash.search')} label={t('trash.search')} width="100%" />
            <Segmented variant="light" value={by} onChange={setBy} aria-label={t('trash.filter')} items={[{ id: 'all', label: t('trash.all') }, { id: 'agents', label: t('trash.agents') }]} />
          </div>
          <div role="list">
            {shown.length === 0 ? <p className={css.caption}>{t('trash.none')}</p> : null}
            {shown.map((doc) => {
              const from = doc.parent === null ? undefined : docs.find(other => other.id === doc.parent)
              const person = personOf(people, doc.trashedBy ?? doc.by ?? '')
              return <div key={doc.id} role="listitem" className={css.trashRow}>
                <span className={css.dim}><I icon={IconListPenOutlineRegular} /></span>
                <div className={css.trashText}><span className={css.trunc}>{doc.title}</span>
                  <span className={css.caption}>{from === undefined ? t('trash.fromTop') : t(orphan(doc) ? 'trash.fromDeleted' : 'trash.from', { title: from.title })}
                    {doc.trashedAt === undefined ? '' : ` · ${ago(lang, doc.trashedAt, now)}`}</span></div>
                {doc.trashedBy === undefined && doc.by === undefined ? null : <Avatar kind={person.kind} name={person.name} size={20} />}
                <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { void restore(doc) }}>{orphan(doc) ? t('trash.restoreTop') : t('trash.restore')}</Button>
                <lab.IconButton icon={IconTrashOutlineRegular} size="xs" label={t('trash.forever')} onClick={() => { setAsking(doc) }} />
              </div>
            })}
          </div>
        </>}
      {asking !== null
        ? <ConfirmDialog title={asking === 'all' ? t('trash.confirmAll', { count: roots.length }) : t('trash.confirmOne', { title: asking.title })} confirmLabel={t('trash.forever')} {...cancel(t)}
          onClose={() => { setAsking(null) }} onConfirm={() => { void forever(asking === 'all' ? roots.map(doc => doc.id) : [asking.id]) }}>{t('trash.irreversible')}</ConfirmDialog>
        : null}
    </Dialog>
  )
}
