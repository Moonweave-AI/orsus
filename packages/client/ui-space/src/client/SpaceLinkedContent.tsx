/** Live, authorized workspace references with compact, card, and full presentations. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Menu, MenuItemButton, MarkdownText, FileTypeIcon, IconLinkOutlineRegular,
  IconFolderOpenOutlineRegular, IconDeliverDocRegular, IconNewChatOutlineRegular, IconChevronRightOutlineRegular,
  IconChecklistOutlineRegular, IconChevronLeftOutlineRegular, extractMarkdownPlainText, languageForPath, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/dsh-space/references'
import type { SpaceResolvedContentReference, SpaceReferenceCandidate } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceBlock } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectMentionProps } from './SpaceProjectMentions.tsx'
import { SpaceBlockPresentation } from './SpaceBlockPresentation.tsx'
import { SpaceReferenceBrowser, type LoadContentReferences } from './SpaceReferenceBrowser.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import css from './SpaceLinkedContent.module.css'

/** An authorized resolution may be aborted when its source view is unmounted. */
export type ResolveLinkedContent = (reference: SpaceContentReference, signal?: AbortSignal) => Promise<SpaceResolvedContentReference>

/**
 * Render one original source in the chosen layout, resolving only when near the viewport.
 * @param props - persisted link, current access-controlled source lookup and navigation.
 * @returns a bounded reference that never copies its source into the document.
 */
export function SpaceLinkedContent({ block, t, locked, onChange, loadContentReferences, resolveContentReference,
  onOpenReference, referenceIdentities, referenceRevisions, referenceDetails }: {
    readonly block: Extract<SpaceBlock, { type: 'linkedContent' }>
    readonly t: SpaceTranslate
    readonly locked: boolean
    readonly onChange: (block: SpaceBlock) => void
  } & ProjectMentionProps) {
  const host = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(false)
  const [resolved, setResolved] = useState<SpaceResolvedContentReference | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [picker, setPicker] = useState(false)
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<readonly SpaceReferenceCandidate[]>([])
  const [browsing, setBrowsing] = useState<{ item: SpaceReferenceCandidate; rect: DOMRect } | null>(null)
  const parsedTarget = parseContentReferenceLink(block.url)
  const currentRevision = parsedTarget?.type === 'page' && parsedTarget.revisionId === undefined ? referenceRevisions?.[parsedTarget.pageId] : undefined
  useEffect(() => {
    const element = host.current
    if (element === null) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some(entry => entry.isIntersecting))
    }, { rootMargin: '240px' })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  useEffect(() => {
    setResolved(null); setError(null)
    if (!visible || block.url === '' || resolveContentReference === undefined) return
    const reference = parseContentReferenceLink(block.url)
    if (reference === null) { setError(t('reference.invalid')); return }
    const abort = new AbortController()
    void resolveContentReference(reference, abort.signal).then((value) => {
      if (!abort.signal.aborted) setResolved(value)
    }, (failure: unknown) => {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { abort.abort() }
  }, [block.url, resolveContentReference, visible, attempt, currentRevision, t])
  useEffect(() => {
    if (!picker || loadContentReferences === undefined) return
    let active = true
    const timer = setTimeout(() => {
      void loadContentReferences(query).then((value) => { if (active) setCandidates(value.candidates) }, (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : String(failure))
      })
    }, 120)
    return () => { active = false; clearTimeout(timer) }
  }, [picker, query, loadContentReferences])
  const select = (item: SpaceReferenceCandidate): void => {
    onChange({ ...block, url: item.url, label: item.label }); setPicker(false); setBrowsing(null)
  }
  const open = (): void => {
    void onOpenReference?.(block.url).catch((failure: unknown) => {
      setError(failure instanceof Error ? failure.message : String(failure))
    })
  }
  const original = resolved?.selectedText ?? (resolved?.body?.kind === 'text' ? resolved.body.text : '')
  const taskDetails = resolved?.kind === 'page' && resolved.task != null
    ? [resolved.task.objective, resolved.task.acceptanceCriteria].filter(Boolean).join('\n\n')
    : parsedTarget?.type === 'page' && parsedTarget.revisionId === undefined ? referenceDetails?.[parsedTarget.pageId] : undefined
  const target = resolved?.reference ?? parseContentReferenceLink(block.url)
  const identity = referenceIdentities?.find(item => target?.type === 'page' ? item.pageId === target.pageId
    : target?.type === 'session' && item.sessionId === target.sessionId)
  const agent = resolved?.kind === 'page' || resolved?.kind === 'session' ? resolved.agent : undefined
  const source = [taskDetails || (resolved?.kind === 'page' && resolved.page.kind === 'agent' ? agent?.duty : undefined), original].filter(Boolean).join('\n\n')
  const title = resolved?.title ?? block.label
  const type = target?.type === 'project' ? target.kind === 'directory' ? 'folder' : 'file'
    : resolved?.kind === 'page' && resolved.page.kind === 'task' ? 'task'
      : resolved?.kind === 'page' && resolved.page.kind === 'agent' ? 'agent' : target?.type === 'session' ? 'session' : 'page'
  const path = target?.type === 'project' ? target.path || '/' : title
  const footer = resolved?.location ? type === 'file' || type === 'folder' ? `${resolved.location} / ${title}` : resolved.location
    : (type === 'session' ? agent?.name ?? identity?.name : undefined) || path
  const responsibility = agent?.duty ?? identity?.responsibility
  const preview = useMemo(() => extractMarkdownPlainText(source, { mode: 'first-paragraph' }).replace(/\s+/g, ' '), [source])
  const details = type === 'agent' || type === 'session' ? responsibility || preview : preview
  const avatarUrl = resolved?.kind === 'page' || resolved?.kind === 'session' ? resolved.agentAvatarUrl ?? identity?.avatarUrl : undefined
  const icon = avatarUrl !== undefined ? <img src={avatarUrl} alt="" />
    : agent?.avatar.kind === 'emoji' ? <SpaceIconValue value={agent.avatar.value} />
      : identity?.icon != null ? <SpaceIconValue value={identity.icon} />
        : resolved?.kind === 'page' && resolved.page.icon !== null ? <SpaceIconValue value={resolved.page.icon} />
          : type === 'file' ? <FileTypeIcon path={path} size={20} /> : type === 'folder' ? <IconFolderOpenOutlineRegular size={20} />
            : type === 'session' || type === 'agent' ? <IconNewChatOutlineRegular size={20} /> : type === 'task'
              ? <IconChecklistOutlineRegular size={20} /> : <IconDeliverDocRegular size={20} />
  const isInline = block.display === 'reference'
  return <section ref={host} className={`${css.root} ${isInline ? css.inline : ''}`} data-linked-content data-display={block.display}
    data-width={block.display === 'card' ? block.width : 'full'} aria-label={title || t('linkedContent.choose')}>
    <header className={css.header}>
      <button type="button" className={css.open} onClick={open} disabled={block.url === ''} title={title}>
        <span className={css.icon}>{icon}</span>{isInline ? null : <span className={css.type}>{t(`linkedContent.type.${type}`)}</span>}
        {block.display === 'card' ? null : <span className={css.title}>{title || t('linkedContent.choose')}</span>}
        {isInline ? <span className={css.preview} data-path={target?.type === 'project' || undefined}
          title={target?.type === 'project' ? footer : details}>{target?.type === 'project' ? <bdi dir="ltr">{footer}</bdi> : details}</span> : null}
      </button>
      <SpaceBlockPresentation width={block.width} display={block.display} locked={locked} t={t}
        onWidth={(width) => { onChange({ ...block, width }) }} onDisplay={(display) => {
          onChange({ ...block, display, width: display === 'card' && block.width === 'full' ? 'third' : block.width })
        }} />
      {locked || loadContentReferences === undefined ? null : <Menu portal compact dense open={picker}
        onClose={() => { setPicker(false) }} anchor={
          <Tooltip label={t('linkedContent.choose')}><button type="button" className={css.control} aria-label={t('linkedContent.choose')}
            onClick={() => { setPicker(value => !value) }}><IconLinkOutlineRegular size={15} /></button></Tooltip>
        }><Input autoFocus className={css.search ?? ''} value={query} aria-label={t('reference.search')} placeholder={t('reference.search')}
          onChange={(event) => { setQuery(event.target.value) }} />
        <div className={css.results}>{candidates.map(item => <div className={css.result} key={item.url}>
          <MenuItemButton onSelect={() => { select(item) }}><span>{item.label}<small>{item.description}</small></span></MenuItemButton>
          <button type="button" className={css.control} aria-label={`${t('reference.browse')}: ${item.label}`} onClick={(event) => {
            setBrowsing({ item, rect: event.currentTarget.getBoundingClientRect() }); setPicker(false)
          }}><IconChevronRightOutlineRegular size={15} /></button>
        </div>)}</div>
      </Menu>}
    </header>
    {block.display !== 'card' ? null : <><h3 className={css.cardTitle}><button type="button" onClick={open}
      disabled={block.url === ''}>{title || t('linkedContent.choose')}</button></h3>
    {resolved?.kind === 'project' && resolved.reference.kind === 'directory' && loadContentReferences !== undefined
      ? <LinkedDirectory key={block.url} reference={resolved.reference} load={loadContentReferences}
        open={onOpenReference} t={t} compact />
      : <p className={css.preview}>{details || t('linkedContent.openPreview')}</p>}</>}
    {error === null ? null : <div className={css.error} role="alert">{error}<Button variant="ghost" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('reference.retry')}</Button></div>}
    {block.display !== 'full' || resolved === null ? null : <div className={css.body} role="region" aria-label={title} tabIndex={0}>
      {resolved.kind === 'session' && resolved.reference.seq === undefined && loadContentReferences !== undefined
        ? <LinkedConversation key={block.url} reference={resolved.reference} load={loadContentReferences} open={onOpenReference} t={t} />
        : resolved.kind === 'project' && resolved.reference.kind === 'directory' && loadContentReferences !== undefined
          ? <LinkedDirectory key={block.url} reference={resolved.reference} load={loadContentReferences} open={onOpenReference} t={t} />
          : resolved.body?.kind === 'text' ? <MarkdownText text={resolved.body.mediaType.startsWith('text/markdown') || resolved.kind === 'session' || resolved.kind === 'page'
            ? source : codeMarkdown(source, path)}
          labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} />
            : resolved.body?.kind === 'bytes' ? <LinkedMedia resolved={resolved} t={t} /> : resolved.body?.kind === 'unavailable'
              ? <p>{resolved.body.reason}</p> : <Button size="sm" variant="ghost" onClick={open}>{t('reference.openSource')}</Button>}
    </div>}
    {isInline ? null : <footer className={css.path} title={footer}><bdi dir="ltr">{footer}</bdi></footer>}
    {browsing === null || loadContentReferences === undefined ? null : <SpaceReferenceBrowser initial={browsing.item} rect={browsing.rect}
      load={loadContentReferences} t={t} onInsert={select} onClose={() => { setBrowsing(null) }} />}
  </section>
}

function LinkedMedia({ resolved, t }: { readonly resolved: SpaceResolvedContentReference; readonly t: SpaceTranslate }) {
  const body = resolved.body
  if (body?.kind !== 'bytes') return null
  const uri = `data:${body.mediaType};base64,${body.data}`
  if (body.mediaType.startsWith('image/')) return <img src={uri} alt={resolved.title} />
  if (body.mediaType.startsWith('video/')) return <video src={uri} controls />
  if (body.mediaType.startsWith('audio/')) return <audio src={uri} controls />
  if (body.mediaType === 'application/pdf') return <iframe src={uri} title={resolved.title} />
  return <a href={uri} download={resolved.title}>{t('linkedContent.download')}</a>
}

function LinkedDirectory({ reference, load, open, t, compact = false }: {
  readonly reference: Extract<SpaceContentReference, { type: 'project' }>
  readonly load: LoadContentReferences
  readonly open: ProjectMentionProps['onOpenReference']
  readonly t: SpaceTranslate
  readonly compact?: boolean
}) {
  const [path, setPath] = useState<readonly SpaceContentReference[]>([reference])
  const [items, setItems] = useState<readonly SpaceReferenceCandidate[]>([])
  const [error, setError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const current = path[path.length - 1] ?? reference
  useEffect(() => {
    let active = true
    setItems([]); setError(null); setTruncated(false)
    void load('', current).then((result) => {
      if (active) { setItems(result.candidates); setTruncated(result.truncated) }
    }, (failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { active = false }
  }, [current, load])
  return <div className={css.directory} data-compact={compact || undefined}>
    {path.length < 2 ? null : <button type="button" onClick={() => { setPath(value => value.slice(0, -1)) }}>
      <IconChevronLeftOutlineRegular size={16} />{t('project.mentionBack')}</button>}
    {(compact ? items.slice(0, 3) : items).map((item) => {
      const target = parseContentReferenceLink(item.url)
      const folder = target?.type === 'project' && target.kind === 'directory'
      return <button key={item.url} type="button" title={item.description ?? item.label} onClick={() => {
        if (folder && !compact) setPath(value => [...value, target])
        else void open?.(item.url).catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      }}>{folder ? <IconFolderOpenOutlineRegular size={17} /> : <FileTypeIcon path={item.label} size={17} />}
        <span>{item.label}</span></button>
    })}
    {error === null ? null : <p role="alert">{error}</p>}
    {truncated && !compact ? <p className={css.notice}>{t('reference.narrow')}</p> : null}
  </div>
}

function codeMarkdown(source: string, path: string): string {
  const runs = source.match(/`+/g) ?? []
  const fence = '`'.repeat(Math.max(3, ...runs.map(value => value.length + 1)))
  return `${fence}${languageForPath(path) ?? ''}\n${source}\n${fence}`
}

function LinkedConversation({ reference, load, open, t }: {
  readonly reference: Extract<SpaceContentReference, { type: 'session' }>
  readonly load: LoadContentReferences
  readonly open: ProjectMentionProps['onOpenReference']
  readonly t: SpaceTranslate
}) {
  const [messages, setMessages] = useState<readonly SpaceReferenceCandidate[]>([])
  const [before, setBefore] = useState<number | undefined>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    setPending(true); setError(null)
    void load('', reference).then((result) => {
      if (active) { setMessages(result.candidates.toReversed()); setBefore(result.nextBeforeSeq) }
    }, (failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : String(failure)) })
      .finally(() => { if (active) setPending(false) })
    return () => { active = false }
  }, [load, reference])
  return <div className={css.conversation}>
    {before === undefined ? null : <Button size="sm" variant="ghost" disabled={pending} onClick={() => {
      setPending(true); setError(null)
      void load('', reference, before).then((result) => {
        setMessages(current => [...result.candidates.toReversed(), ...current]); setBefore(result.nextBeforeSeq)
      }, (failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
        .finally(() => { setPending(false) })
    }}>{t('reference.earlier')}</Button>}
    {messages.map(message => <article key={message.url}>
      <MarkdownText text={message.label} labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} />
      <Button size="sm" variant="ghost" onClick={() => {
        void open?.(message.url).catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      }}>{t('reference.openSource')}<IconChevronRightOutlineRegular size={14} /></Button>
    </article>)}
    {error === null ? null : <p role="alert">{error}</p>}
  </div>
}
