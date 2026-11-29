/** Linked project directories share the workspace sidebar while open files remain in the main area. */
import { useState, type KeyboardEvent } from 'react'
import { FileTypeIcon, Tooltip, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconEditOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconTrashOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectScope, projectTabKey, type ProjectWorkbenchState } from './project.ts'
import { DeleteProjectEntry, RenameProjectEntry, type ProjectEntryTarget } from './ProjectEntryDialogs.tsx'
import css from './SpaceProjectTree.module.css'

/**
 * Render authorized linked roots and independently expandable directory nodes.
 * @param props - workspace state, real directory actions, and navigation callbacks.
 * @returns the sidebar project section; browsing does not create workspace pages.
 */
export function SpaceProjectTree({ screen, actions, t, active, onOpen, onManage, onOpenWorkbench, title, open, onOpenChange }: {
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly active: boolean
  readonly onOpen: () => void
  readonly onManage: () => void
  /** Adds a header button that shows the Files workbench. */
  readonly onOpenWorkbench?: () => void
  /** Section heading; absent uses the linked-projects heading. */
  readonly title?: string
  /** Owner-retained folding; absent keeps it in this instance. */
  readonly open?: boolean
  readonly onOpenChange?: (open: boolean) => void
}) {
  const [localOpen, setLocalOpen] = useState(true)
  const [entryDialog, setEntryDialog] = useState<{ readonly action: 'rename' | 'delete'; readonly target: ProjectEntryTarget } | null>(null)
  const expanded = open ?? localOpen
  const toggle = (): void => { setLocalOpen(!expanded); onOpenChange?.(!expanded) }
  const mounts = screen.snapshot?.mounts.filter(mount => mount.status === 'active') ?? []
  const state = screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]
  const heading = title ?? t('project.section')
  return <section className={css.section} aria-label={heading}>
    <header className={css.header}>
      <button type="button" className={css.heading} aria-expanded={expanded} onClick={toggle}>
        <span>{heading}</span>
        {expanded ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
      </button>
      {onOpenWorkbench === undefined ? null : <Tooltip portal label={t('files.openWorkbench')}><button type="button"
        className={css.iconButton} aria-label={t('files.openWorkbench')} onClick={onOpenWorkbench}>
        <IconFolderOpenOutlineRegular size={14} /></button></Tooltip>}
      <Tooltip portal label={t('project.attach')}><button type="button" className={css.iconButton}
        aria-label={t('project.attach')} onClick={onManage}><IconPlusOutlineRegular size={14} /></button></Tooltip>
    </header>
    {!expanded ? null : mounts.length === 0 ? <p className={css.hint}>{t('project.empty')}</p>
      : <ul className={css.tree} role="tree" aria-label={t('project.explorer')}>
        {mounts.map(mount => <ProjectNode key={mount.id} mountId={mount.id} path="" name={mount.label ?? t('project.root')}
          kind="directory" state={state} actions={actions} t={t} active={active} onOpen={onOpen}
          onEntryAction={(action, target) => { setEntryDialog({ action, target }) }} />)}
      </ul>}
    {entryDialog === null ? null : entryDialog.action === 'rename'
      ? <RenameProjectEntry target={entryDialog.target} actions={actions} t={t} onClose={() => { setEntryDialog(null) }} />
      : <DeleteProjectEntry target={entryDialog.target} actions={actions} t={t} onClose={() => { setEntryDialog(null) }} />}
  </section>
}

function ProjectNode({ mountId, path, name, kind, state, actions, t, active, onOpen, onEntryAction }: {
  readonly mountId: string
  readonly path: string
  readonly name: string
  readonly kind: 'directory' | 'file' | 'other'
  readonly state: ProjectWorkbenchState | undefined
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly active: boolean
  readonly onOpen: () => void
  readonly onEntryAction: (action: 'rename' | 'delete', target: ProjectEntryTarget) => void
}) {
  const key = projectTabKey(mountId, path)
  const directory = state?.directories[key]
  const expanded = kind === 'directory' && directory?.expanded === true
  const selected = kind === 'file' && active && state?.selected === key
  const dirty = kind === 'file' && state?.tabs[key] !== undefined && state.tabs[key].draft !== null
  const activate = (): void => {
    if (kind === 'directory') void actions.toggleProjectDirectory(mountId, path)
    else if (kind === 'file') { onOpen(); void actions.openProjectFile(mountId, path) }
  }
  const keydown = (event: KeyboardEvent<HTMLLIElement>): void => {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return
    const item = event.currentTarget
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); return }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (kind === 'directory' && !expanded) activate()
      else item.querySelector<HTMLElement>('[role="group"] > [role="treeitem"]')?.focus()
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (expanded) activate()
      else item.parentElement?.closest<HTMLElement>('[role="treeitem"]')?.focus()
      return
    }
    const items = [...(item.closest('[role="tree"]') as Element).querySelectorAll<HTMLElement>('[role="treeitem"]:not([aria-disabled="true"])')]
    const index = items.indexOf(item)
    const target = event.key === 'ArrowDown' ? items[index + 1] : event.key === 'ArrowUp' ? items[index - 1]
      : event.key === 'Home' ? items[0] : event.key === 'End' ? items.at(-1) : undefined
    if (target !== undefined) { event.preventDefault(); target.focus() }
  }
  return <li role="treeitem" aria-label={dirty ? `${name} · ${t('project.unsaved')}` : name} aria-expanded={kind === 'directory' ? expanded : undefined}
    aria-selected={kind === 'file' ? selected : undefined} aria-disabled={kind === 'other' || undefined}
    aria-busy={directory?.loading || undefined} tabIndex={kind === 'other' ? -1 : 0}
    className={css.item} onKeyDown={keydown} onClick={(event) => {
      if (!(event.target instanceof Element) || (event.target !== event.currentTarget
        && !event.currentTarget.firstElementChild?.contains(event.target)) || event.target.closest('button') !== null) return
      event.currentTarget.focus()
      activate()
    }}>
    <div className={css.row} data-active={selected}>
      <span className={css.disclosure}>{kind === 'directory'
        ? expanded ? <IconChevronDownOutlineRegular size={13} /> : <IconChevronRightOutlineRegular size={13} /> : null}</span>
      {kind === 'directory' ? <IconFolderOpenOutlineRegular size={16} /> : <FileTypeIcon path={name} size={16} />}
      <span className={css.name}>{name}</span>
      {dirty ? <span className={css.dirty} aria-hidden="true" /> : null}
      {path === '' || kind === 'other' ? null : <span className={css.entryActions}>
        <Tooltip portal label={t('files.rename')}><button type="button" className={css.refresh} aria-label={t('files.rename')}
          onClick={() => { onEntryAction('rename', { mountId, relativePath: path, kind }) }}><IconEditOutlineRegular size={13} /></button></Tooltip>
        <Tooltip portal label={t('files.delete')}><button type="button" className={css.refresh} aria-label={t('files.delete')}
          onClick={() => { onEntryAction('delete', { mountId, relativePath: path, kind }) }}><IconTrashOutlineRegular size={13} /></button></Tooltip>
      </span>}
      {directory?.loading ? <span className={css.loading} role="status" aria-label={t('project.loading')}>
        <IconRefreshOutlineRegular size={13} /></span> : kind === 'directory'
        ? <Tooltip portal label={t('project.reloadNamed', { name })}><button type="button" className={css.refresh}
          aria-label={t('project.reloadNamed', { name })} onClick={() => { void actions.reloadProjectDirectory(mountId, path) }}>
          <IconRefreshOutlineRegular size={13} /></button></Tooltip> : null}
    </div>
    {!expanded ? null : <ul role="group" className={css.children}>
      {directory.entries.map(entry => <ProjectNode key={entry.relativePath} mountId={mountId} path={entry.relativePath}
        name={entry.name} kind={entry.kind} state={state} actions={actions} t={t} active={active} onOpen={onOpen}
        onEntryAction={onEntryAction} />)}
      {directory.error === null ? null : <li role="none" className={css.notice}>
        <p role="alert">{directory.error}</p><button type="button" onClick={() => { void actions.reloadProjectDirectory(mountId, path) }}>
          <IconRefreshOutlineRegular size={13} />{t('editor.retry')}</button></li>}
      {directory.truncated ? <li role="none" className={css.hint}>{t('project.truncated')}</li> : null}
      {!directory.loading && directory.error === null && directory.entries.length === 0
        ? <li role="none" className={css.hint}>{t('project.emptyDirectory')}</li> : null}
    </ul>}
  </li>
}
