/** Side-peek body of one database card: its title, fields and trash command. */
import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { EmptyState, Button, SidePeekContext } from '@moonweaveai/orsus-client-ui-primitives'
import type { PeekOwnerProps } from '@moonweaveai/orsus-client-ui-layout/client'
import type { SpaceInjected } from './index.ts'
import { readSpaceCardPeekId, spaceCard } from './card-peek.ts'
import { resolveSpaceViewer } from './member-directory.ts'
import { SpaceErrorBanner } from './SpaceErrorBanner.tsx'
import { SpacePageTitle } from './SpacePageTitle.tsx'
import { SpacePageAttributes } from './SpacePageAttributes.tsx'
import css from './SpacePage.module.css'

/** Peek identity, authorized Space data and the full-page command. */
export type SpaceCardPeekProps = PeekOwnerProps & Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'openPage' | 'closePeek'>

/**
 * Edit one database card beside the current panel. The body shows nothing from
 * the card once its Space, viewer or read access changes.
 * @param props - the previewed card and its authorized actions.
 * @returns the card editor, or the unavailable notice.
 */
export function SpaceCardPeek({ id, useSpace, actions, t, openPage, closePeek }: SpaceCardPeekProps): ReactNode {
  const screen = useSpace(value => value)
  const root = useRef<HTMLDivElement>(null)
  const peek = useContext(SidePeekContext)
  // A trash result that arrives after this body was replaced must not close the next preview.
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  // Fields save on blur; blur the focused one before the peek replaces or removes this body.
  useEffect(() => peek?.guard(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && root.current?.contains(active) === true) active.blur()
    return true
  }), [peek])
  const card = spaceCard(screen, readSpaceCardPeekId(id))
  if (screen.accessStale === true && screen.status !== 'error') return <div className={css.cardPeek} aria-busy="true" />
  if (card === undefined) {
    return <div role="status">
      <EmptyState compact illustration="missing" title={t('space.cardUnavailable')} body={t('space.cardUnavailableBody')} />
    </div>
  }
  const { snapshot, page } = card
  const { role: viewer } = resolveSpaceViewer(screen)
  const canTrash = (viewer === 'owner' || viewer === 'admin') && snapshot.creatableParentPageIds.includes(page.id)
  return <div className={css.cardPeek} ref={root}>
    {screen.error === null ? null : <SpaceErrorBanner screen={screen} error={screen.error} t={t} dismiss={actions.dismissError} />}
    <label className={css.databaseRowTitle}><span>{t('database.rowName')}<span className={css.databaseRowRequired} aria-hidden="true">*</span></span>
      <SpacePageTitle key={page.id} row title={page.title} t={t}
        label={t('database.rowName')} draft={screen.titleDrafts[page.id]}
        onDraft={(title, expected) => { actions.updateTitleDraft(page.id, title, expected) }}
        onSave={(title, expected) => actions.renamePage(page.id, title, expected)}
        onDiscard={() => { actions.discardTitleDraft(page.id) }} />
    </label>
    <SpacePageAttributes key={page.id} rowEditor page={page} snapshot={snapshot}
      actions={actions} cellDrafts={screen.cellDrafts} avatars={screen.avatars} t={t} onOpen={openPage} />
    {canTrash && <div className={css.cardPeekCommands}>
      <Button size="sm" variant="secondary" className={css.databaseRowTrash}
        onClick={() => { void actions.trash(page.id).then((trashed) => { if (trashed && shown.current) closePeek() }) }}>
        {t('trash')}
      </Button>
    </div>}
  </div>
}
