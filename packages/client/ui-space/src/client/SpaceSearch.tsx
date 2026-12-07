/** Search overlays the current page and filters only pages visible to the current principal. */
import { appLocale } from './format-locale.ts'
import { useRef, useState } from 'react'
import { Button, Menu, Modal, MarkdownText, IconSearchOutlineRegular, IconCloseOutlineRegular,
  IconDeliverDocRegular, IconDatabaseOutlineRegular, IconAgentPresetOutlineRegular, IconClockOutlineRegular,
  IconChevronRightOutlineRegular, IconRefreshOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import { displayPageTitle } from './page-title.ts'
import css from './SpaceSearch.module.css'

/**
 * Find titles immediately and include host-indexed body matches when the request completes.
 * @param props - authorized snapshot, search command, and navigation callbacks.
 * @returns the search dialog while retaining the current document behind it.
 */
export function SpaceSearch({ screen, actions, t, onClose, onOpen }: {
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly onClose: () => void
  readonly onOpen: (pageId: string) => void
}) {
  const [query, setQuery] = useState('')
  const [creator, setCreator] = useState('')
  const [parent, setParent] = useState('')
  const [after, setAfter] = useState('')
  const [before, setBefore] = useState('')
  const [dateOpen, setDateOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState(0)
  const generation = useRef(0)
  const rows = useRef<(HTMLButtonElement | null)[]>([])
  const snapshot = screen.snapshot
  const pages = ordinaryNavigationPages(snapshot)
  const recent = snapshot?.recentVisits ?? []
  const normalized = query.trim().toLocaleLowerCase()
  const matching = pages.filter((page) => {
    const meta = snapshot?.pageMeta.find(item => item.pageId === page.id)
    return (creator === '' || meta?.createdBy === creator)
      && (parent === '' || page.parentId === parent)
      && (after === '' || page.updatedAt.slice(0, 10) >= after)
      && (before === '' || page.updatedAt.slice(0, 10) <= before)
      && (normalized === '' || page.title.toLocaleLowerCase().includes(normalized)
        || (!pending && !failed && screen.hits?.includes(page.id)))
  }).sort((left, right) => {
    if (normalized !== '') {
      const titleOrder = Number(right.title.toLocaleLowerCase().includes(normalized))
        - Number(left.title.toLocaleLowerCase().includes(normalized))
      if (titleOrder !== 0) return titleOrder
    }
    const leftVisit = recent.findIndex(visit => visit.pageId === left.id)
    const rightVisit = recent.findIndex(visit => visit.pageId === right.id)
    return (leftVisit < 0 ? Infinity : leftVisit) - (rightVisit < 0 ? Infinity : rightVisit)
      || right.updatedAt.localeCompare(left.updatedAt)
  })
  const search = (value: string): void => {
    setQuery(value)
    setSelected(0)
    setFailed(false)
    setPending(value.trim() !== '')
    const request = ++generation.current
    void actions.find(value).then((saved) => {
      if (request !== generation.current) return
      setPending(false)
      setFailed(!saved)
    })
  }
  const creators = snapshot?.principals.filter(principal => snapshot.pageMeta.some(meta => meta.createdBy === principal.id)) ?? []
  const filtered = creator !== '' || parent !== '' || after !== '' || before !== ''
  return <Modal open headless title={t('search')} onClose={onClose} className={css.dialog as string}>
    <div className={css.searchBar}>
      <IconSearchOutlineRegular size={20} />
      <input data-modal-autofocus aria-label={t('search')} placeholder={t('search.placeholder')} value={query}
        onChange={(event) => { search(event.target.value) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = Math.max(0, Math.min(matching.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)))
            setSelected(next)
            rows.current[next]?.scrollIntoView({ block: 'nearest' })
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            const page = matching[Math.min(selected, matching.length - 1)]
            if (page !== undefined) onOpen(page.id)
          }
        }} />
      <button className={css.close} aria-label={t('confirm.cancel')} onClick={onClose}><IconCloseOutlineRegular size={16} /></button>
    </div>
    <div className={css.filters}>
      <SpaceValuePicker label={t('search.creator')} value={creator} locked={false} t={t}
        options={[{ id: '', label: t('search.creator'), icon: <IconAgentPresetOutlineRegular /> },
          ...creators.map(item => ({ id: item.id, label: item.displayName, icon: <IconAgentPresetOutlineRegular /> }))]}
        onSelect={(value) => { setCreator(value); setSelected(0) }} />
      <SpaceValuePicker label={t('search.parent')} value={parent} locked={false} t={t}
        options={[{ id: '', label: t('search.parent'), icon: <IconDeliverDocRegular /> },
          ...pages.filter(page => pages.some(child => child.parentId === page.id)).map(page => ({
            id: page.id, label: displayPageTitle(page.title, t('page.new')), icon: <IconDeliverDocRegular />,
          }))]} onSelect={(value) => { setParent(value); setSelected(0) }} />
      <Menu portal compact dense listClassName={css.dateMenu} open={dateOpen} onClose={() => { setDateOpen(false) }}
        anchor={<Button size="sm" variant="ghost" onClick={() => { setDateOpen(!dateOpen) }}>
          <IconClockOutlineRegular size={15} />{after || before ? [after, before].filter(Boolean).join(' – ') : t('search.date')}
        </Button>}>
        <div className={css.dateFields}>
          <label>{t('search.after')}<input type="date" value={after} onChange={(event) => { setAfter(event.target.value); setSelected(0) }} /></label>
          <label>{t('search.before')}<input type="date" value={before} onChange={(event) => { setBefore(event.target.value); setSelected(0) }} /></label>
        </div>
      </Menu>
      {filtered ? <Button size="sm" variant="ghost" onClick={() => { setCreator(''); setParent(''); setAfter(''); setBefore(''); setSelected(0) }}>{t('search.clearFilters')}</Button> : null}
    </div>
    <div className={css.resultHeading} aria-live="polite">
      {normalized === '' ? t('shell.recent') : t(matching.length === 1 ? 'search.results.one' : 'search.results', { count: matching.length })}
      {pending ? <span>{t('search.indexing')}</span> : null}
    </div>
    {failed ? <div className={css.error} role="alert">{screen.error}<Button size="sm" variant="ghost" onClick={() => { search(query) }}><IconRefreshOutlineRegular />{t('editor.retry')}</Button></div> : null}
    <div className={css.results}>
      {matching.map((page, index) => {
        const agent = snapshot?.agents.find(item => item.pageId === page.id)
        const owner = pages.find(item => item.id === page.parentId)
        const avatar = agent?.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined
        return <button key={page.id} ref={(element) => { rows.current[index] = element }}
          className={css.result} data-selected={index === selected} onMouseEnter={() => { setSelected(index) }}
          onClick={() => { onOpen(page.id) }}>
          <span className={css.icon}>{avatar ? <img src={avatar} alt="" /> : agent?.avatar.kind === 'emoji' ? <SpaceIconValue value={agent.avatar.value} size={19} />
            : (page.icon ? <SpaceIconValue value={page.icon} size={19} /> : null) || (agent ? <IconAgentPresetOutlineRegular size={19} />
              : page.organizationRole === 'database' ? <IconDatabaseOutlineRegular size={19} /> : <IconDeliverDocRegular size={19} />)}</span>
          <span className={css.resultText}>
            <span className={css.resultTitle}><MarkdownText text={displayPageTitle(page.title, t('page.new'))}
              labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} /></span>
            <span className={css.path}>{snapshot?.space.title}
              {owner ? <><IconChevronRightOutlineRegular size={11} />{owner.title}</> : null}</span>
          </span>
          <time dateTime={page.updatedAt}>{new Date(page.updatedAt).toLocaleDateString(appLocale())}</time>
        </button>
      })}
      {matching.length === 0 ? <div className={css.empty}><IconSearchOutlineRegular size={24} /><p>{t('search.empty')}</p><span>{t('search.emptyHint')}</span></div> : null}
    </div>
    <div className={css.footer}><span>↑ ↓ {t('search.navigate')}</span><span>↵ {t('nav.open')}</span><span>⎋ {t('confirm.cancel')}</span></div>
  </Modal>
}
