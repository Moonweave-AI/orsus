/** Searchable active and archived Space directory. */
import { appLocale } from './format-locale.ts'
import { useId, useState } from 'react'
import { ErrorBar,
  Button,
  IconPlusOutlineRegular,
  IconSettingsOutlineRegular,
  SegmentedTabs,
  EmptyState,
  SearchField,
  Tag,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions, SpaceScreen } from './store.ts'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceLandingHeading } from './SpaceLanding.tsx'
import css from './SpaceLanding.module.css'

type Tab = 'active' | 'archived'

/**
 * Browse available Spaces and restore archived Spaces through the registry.
 * @param props - accessible Spaces, current selection and lifecycle commands.
 * @returns the Space directory.
 */
export function SpaceList({ spaces, currentId, actions, onOpen, onSettings, onCreate, canRestore, onLifecycleStart, t }: {
  readonly spaces: SpaceScreen['spaces']
  readonly currentId: string | null
  readonly actions: SpaceActions
  readonly onOpen: (id: string) => void
  readonly onSettings: (id: string) => void
  readonly onCreate: () => void
  readonly canRestore: boolean
  /** A restore started by the person; an earlier Undo offer no longer applies. */
  readonly onLifecycleStart?: (() => void) | undefined
  readonly t: SpaceTranslate
}) {
  const id = useId()
  const activeCount = spaces.filter(space => !space.archived).length
  const [tab, setTab] = useState<Tab>(activeCount === 0 && spaces.length > 0 ? 'archived' : 'active')
  const [query, setQuery] = useState('')
  const [restoring, setRestoring] = useState<string>()
  const [error, setError] = useState<string>()
  const matches = spaces.filter(space => space.archived === (tab === 'archived')
    && [space.title, space.settings.purpose ?? ''].some(text => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
  return <section className={css.content}>
    <SpaceLandingHeading title={t('space.all')} subtitle={t(activeCount === 1 ? 'space.allCount.one' : 'space.allCount', { count: activeCount })}
      actions={<Button size="sm" variant="primary" onClick={onCreate} icon={<IconPlusOutlineRegular size={16} />}>{t('create.title')}</Button>} />
    <div className={css.filters} data-align="start">
      <SearchField value={query} onChange={setQuery} ariaLabel={t('space.search')} clearLabel={t('space.clearSearch')} />
      <SegmentedTabs<Tab> label={t('space.all')} value={tab} onChange={setTab} appearance="line"
        items={[{ value: 'active', label: `${t('space.activeSpaces')} ${activeCount}`, id: `${id}-active`, panelId: `${id}-panel` },
          { value: 'archived', label: `${t('space.archivedSpaces')} ${spaces.length - activeCount}`, id: `${id}-archived`, panelId: `${id}-panel` }]} />
    </div>
    {error !== undefined && <ErrorBar>{error}</ErrorBar>}
    <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
      {matches.length === 0 ? query !== ''
        ? <EmptyState illustration="search-none" title={t('space.empty')} body={t('space.emptyBody')}
          action={<Button size="md" variant="secondary" onClick={() => { setQuery('') }}>{t('space.clearSearch')}</Button>} />
        : tab === 'archived'
          ? <EmptyState illustration="history" title={t('space.noArchived')} body={t('space.noArchivedBody')} />
          : <EmptyState illustration="folder" title={t('space.noActive')} body={t('space.noActiveBody')} /> :
        <ul className={css.spaceList}>{matches.map((space) => {
          const label = <>
            <SpaceIdentityTile icon={space.settings.icon} />
            <span className={css.tileText}>
              <span className={css.spaceName}><strong>{space.title}</strong>
                {space.id === currentId && <Tag tone="neutral">{t('space.current')}</Tag>}
                {space.archived && <Tag tone="neutral">{t('space.archivedSpaces')}</Tag>}
              </span>
              <span className={css.muted}>{space.settings.purpose || t('space.noPurpose')} · {t('space.createdAt', {
                date: new Date(space.createdAt).toLocaleDateString(appLocale(), { dateStyle: 'medium' }),
              })}</span>
            </span>
          </>
          return <li className={css.spaceListRow} data-current={(!space.archived && space.id === currentId) || undefined} key={space.id}>
            {space.archived ? <span className={css.archivedSpace}>{label}</span>
              : <button className={css.record} type="button" aria-current={space.id === currentId ? 'page' : undefined}
                onClick={() => { onOpen(space.id) }}>{label}</button>}
            {space.archived ? canRestore && <Button variant="secondary" size="sm" disabled={restoring !== undefined} onClick={() => {
              onLifecycleStart?.()
              setRestoring(space.id)
              setError(undefined)
              const fail = (): void => { setError(t('space.restoreError', { name: space.title })) }
              void actions.setArchived(space.id, false).then((restored) => { if (!restored) fail() }, fail)
                .finally(() => { setRestoring(undefined) })
            }}>{t('restore')}</Button> :
              <Button size="sm" variant="ghost" aria-label={t('settings.heading')} icon={<IconSettingsOutlineRegular size={16} />}
                onClick={() => { onSettings(space.id) }} />}
          </li>
        })}</ul>}
    </div>
  </section>
}
