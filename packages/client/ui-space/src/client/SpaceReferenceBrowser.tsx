/** Hierarchical source selection shared by prose and source editors. */
import { useEffect, useState } from 'react'
import { SkeletonRows,
  Input,
  Menu,
  MenuItemButton,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconDeliverDocRegular,
  IconFolderOpenOutlineRegular,
  IconNewChatOutlineRegular,
  IconLinkOutlineRegular,
  isComposingKey,
  Button,
  IconButton,
} from '@moonweaveai/orsus-client-ui-primitives'
import { parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'
import type { SpaceReferenceCandidate, SpaceReferenceCandidatesValue } from '@moonweaveai/orsus-api-space-controller/types'
import { spaceFailureText } from './SpaceErrorBanner.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceProjectMentions.module.css'

/** Source lookup with authorization owned by the remote controller. */
export type LoadContentReferences = (query: string, parent?: SpaceContentReference, beforeSeq?: number)
=> Promise<SpaceReferenceCandidatesValue>

/**
 * Browse page blocks, project descendants, or conversation messages before inserting a link.
 * @param props - stable menu position, initial source, authorized lookup, and insertion callback.
 * @returns a bounded, keyboard-accessible menu with explicit source selection.
 */
export function SpaceReferenceBrowser({ initial, rect, load, onInsert, onClose, t }: {
  readonly initial: SpaceReferenceCandidate
  readonly rect: DOMRect
  readonly load: LoadContentReferences
  readonly onInsert: (item: SpaceReferenceCandidate) => void
  readonly onClose: () => void
  readonly t: SpaceTranslate
}) {
  const [path, setPath] = useState<readonly SpaceReferenceCandidate[]>([initial])
  const [query, setQuery] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [beforeSeq, setBeforeSeq] = useState<number | undefined>(undefined)
  const [result, setResult] = useState<{ items: readonly SpaceReferenceCandidate[]
    error: string | null
    nextBeforeSeq?: number
    truncated?: boolean } | null>(null)
  const current = path[path.length - 1] ?? initial
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isComposingKey(event)) return
      event.preventDefault(); event.stopImmediatePropagation(); onClose()
    }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true) }
  }, [onClose])
  useEffect(() => {
    let active = true
    setResult(null)
    const parent = parseContentReferenceLink(current.url)
    if (parent === null) { setResult({ items: [], error: t('reference.invalid') }); return }
    if ((parent.type === 'project' && parent.kind === 'file') || (parent.type === 'page' && parent.anchor !== undefined) || (parent.type === 'session' && parent.seq !== undefined)) { setResult({ items: [], error: null }); return }
    void load(query, parent, beforeSeq).then((value) => {
      if (active) setResult({ items: value.candidates, error: null, truncated: value.truncated,
        ...(value.nextBeforeSeq === undefined ? {} : { nextBeforeSeq: value.nextBeforeSeq }) })
    }, (error: unknown) => {
      if (active) setResult({ items: [], error: spaceFailureText(error, t) })
    })
    return () => { active = false }
  }, [current.url, load, query, attempt, beforeSeq, t])
  return <Menu portal open compact dense listClassName={css.menu} anchor={<span />} getAnchorRect={() => rect} onClose={onClose}>
    <div className={css.browser}>
      <div className={css.heading}>
        {path.length < 2 ? null : <IconButton size="xs" icon={IconChevronLeftOutlineRegular} label={t('project.mentionBack')} onClick={() => {
          setPath(value => value.slice(0, -1)); setQuery(''); setBeforeSeq(undefined)
        }} />}
        <span>{current.label}</span>
      </div>
      <Input autoFocus className={css.search ?? ''} aria-label={t('reference.search')} placeholder={t('reference.search')}
        value={query} onChange={(event) => { setQuery(event.target.value); setBeforeSeq(undefined) }} />
      <MenuItemButton onSelect={() => { onInsert(current) }}><IconLinkOutlineRegular size={16} />{t('reference.choose')}</MenuItemButton>
      <div className={css.entries}>
        {result === null ? <SkeletonRows rows={2} label={t('project.loading')} /> : result.error !== null
          ? <div className={css.notice} role="alert">{result.error}<Button size="xs" variant="secondary" onClick={() => { setAttempt(value => value + 1) }}>{t('reference.retry')}</Button></div>
          : result.items.map((item) => {
            const target = parseContentReferenceLink(item.url)
            const expandable = target?.type === 'project' ? target.kind === 'directory'
              : target?.type === 'page' ? target.anchor === undefined : target?.type === 'session' && target.seq === undefined
            return <div key={item.url} className={css.entry}>
              <MenuItemButton onSelect={() => { onInsert(item) }}>
                {item.kind === 'project' ? <IconFolderOpenOutlineRegular size={16} /> : item.kind === 'session'
                  ? <IconNewChatOutlineRegular size={16} /> : <IconDeliverDocRegular size={16} />}
                <span>{item.label}{item.description === undefined ? null : <small>{item.description}</small>}</span>
              </MenuItemButton>
              {!expandable ? null : <IconButton icon={IconChevronRightOutlineRegular} label={`${t('reference.browse')}: ${item.label}`} onClick={() => {
                setPath(value => [...value, item]); setQuery(''); setBeforeSeq(undefined)
              }} />}
            </div>
          })}
        {result?.nextBeforeSeq === undefined ? null : <MenuItemButton onSelect={() => { setBeforeSeq(result.nextBeforeSeq) }}>{t('reference.earlier')}</MenuItemButton>}
        {beforeSeq === undefined ? null : <MenuItemButton onSelect={() => { setBeforeSeq(undefined) }}>{t('reference.latest')}</MenuItemButton>}
        {result?.truncated !== true || result.nextBeforeSeq !== undefined ? null : <p className={css.notice}>{t('reference.narrow')}</p>}
      </div>
    </div>
  </Menu>
}
