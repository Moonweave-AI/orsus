/** Page actions in the shell top bar while the Docs panel is selected: save state, comments, Share, and the page menu. */
import type { ReactNode } from 'react'
import { IconEllipsisOutlineRegular, IconMessagesOutlineRegular, IconShareOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { DocsController, DocsModel } from './controller.ts'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

const { Button, IconButton, Menu, fullWidthEntry, usePageFullWidth } = lab

/** Main-panel id of the Docs page. */
export const DOCS_PANEL = 'docs'

/** Props of {@link DocsTopbar}. */
export interface DocsTopbarProps {
  readonly t: DocsT
  readonly commands: DocsController
  readonly useModel: SnapshotSelectorHook<DocsModel>
  readonly usePanel: SnapshotSelectorHook<{ readonly activePanelId: string | null }>
}

/**
 * Render the Docs actions.
 * @param props - translator, commands, and the model and panel sources.
 * @returns the actions, or nothing while another panel is selected.
 */
export function DocsTopbar({ t, commands, useModel, usePanel }: DocsTopbarProps): ReactNode {
  const panel = usePanel(info => info.activePanelId)
  const model = useModel(current => current)
  const node = model.docs.find(doc => doc.id === model.ui.docId && doc.trashed !== true)
  const fullWidth = usePageFullWidth(node?.id)
  if (panel !== DOCS_PANEL || model.status !== 'ready' || node === undefined) return null
  const { save } = model.ui
  const isDb = node.kind !== 'page'
  const soon = ` · ${t('reason.notAvailable')}`
  const duplicate = (): void => {
    void commands.duplicate(node, `${node.title} ${t('menu.copySuffix')}`).then((outcome) => {
      if (outcome.ok) commands.select((outcome.value as { readonly id: string }).id)
    })
  }
  return (
    <>
      {isDb || save === 'idle' ? null : <span className={css.caption} aria-live="polite">{t(save === 'saving' ? 'saving' : save === 'saved' ? 'saved' : 'conflict.short')}</span>}
      {isDb ? null : <IconButton icon={IconMessagesOutlineRegular} label={t('comments.title')} pressed={model.ui.commentsOpen} onClick={() => { commands.toggleComments() }} />}
      <Button v="secondary" size="sm" icon={IconShareOutlineRegular} onClick={() => { commands.openDialog('share') }}>{t('share')}</Button>
      <Menu align="end" label={t('menu.label')}
        trigger={p => <button ref={p.ref} type="button" className="btn" data-v="ghost" data-size="sm" aria-label={t('menu.more')} aria-haspopup="menu" aria-expanded={p.open} onClick={p.onClick}>
          <lab.I icon={IconEllipsisOutlineRegular} /></button>}
        items={[
          fullWidthEntry(node.id, fullWidth.full, t('menu.fullWidth')), { type: 'sep' },
          { id: 'new', label: t('menu.new'), onSelect: () => { commands.openDialog('templates') } },
          { id: 'move', label: t('menu.move'), onSelect: () => { commands.openDialog('move') } },
          { id: 'dup', label: t('menu.duplicate'), onSelect: duplicate },
          { id: 'history', label: `${t('menu.history')}${soon}`, disabled: true },
          { id: 'savetpl', label: `${t('menu.saveTemplate')}${soon}`, disabled: true },
          { id: 'tplm', label: `${t('menu.manageTemplates')}${soon}`, disabled: true },
          { id: 'impexp', label: `${t('menu.importExport')}${soon}`, disabled: true },
          { id: 'trash', label: t('menu.trash'), onSelect: () => { commands.openDialog('trash') } }, { type: 'sep' },
          { id: 'delete', label: t('menu.delete'), danger: true, onSelect: () => { commands.openDialog('delete') } },
        ]} />
    </>
  )
}
