/** Editable non-text blocks retain their typed payloads and explicit navigation or execution targets. */
import { useEffect, useRef, useState } from 'react'
import { ErrorBar, PropertyPill,
  Button,
  Input,
  MarkdownText,
  renderTexToReact,
  Menu,
  MenuItemButton,
  Modal,
  IconDownloadOutlineRegular,
  IconFullscreenOutlineRegular,
  IconEditOutlineRegular,
  IconPaperclipOutlineRegular,
  IconDeliverDocRegular,
  IconChecklistOutlineRegular,
  IconCheckOutlineRegular,
  IconDatabaseOutlineRegular,
  IconChevronDownOutlineRegular,
  IconPlusOutlineRegular,
  IconLinkOutlineRegular,
  IconEllipsisOutlineRegular,
  IconNewChatOutlineRegular, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PageRecord } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceBlock } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectMentionProps } from './SpaceProjectMentions.tsx'
import { SpaceNestedEditor } from './SpaceDocumentEditor.tsx'
import { SpaceIconPicker, SpaceIconValue } from './SpaceIconPicker.tsx'
import { SpaceLinkedContent } from './SpaceLinkedContent.tsx'
import { SpaceDiagram } from './SpaceDiagram.tsx'
import css from './SpaceDocumentBlocks.module.css'

interface Props extends ProjectMentionProps {
  readonly block: SpaceBlock
  readonly pages: readonly { id: string; title: string; headRevisionId: string; kind: PageRecord['kind']; organizationRole?: PageRecord['organizationRole'] }[]
  readonly agents: readonly { id: string; name: string; pageId: string }[]
  readonly revisions: readonly { id: string; blocks: readonly SpaceBlock[] }[]
  readonly locked: boolean
  readonly t: SpaceTranslate
  readonly onChange: (block: SpaceBlock) => void
  readonly onOpen: (id: string) => void
  readonly onRun: (id: string) => void
  /** Load the body of a page chosen as a synced source. */
  readonly onLoadSource?: ((pageId: string) => void) | undefined
  readonly resources?: Readonly<Record<string, string>> | undefined
  readonly onUpload?: ((file: File) => Promise<{ uri: string; title: string; mediaType: string } | null>) | undefined
  readonly onCreatePage?: ((kind: 'page' | 'database', title: string, requestId: string) => Promise<string | null>) | undefined
  readonly ancestors?: readonly string[]
}

/**
 * Render each embedded block with its own inline fields and authorized actions.
 * @param props - typed block, readable source catalog, and edit callbacks.
 * @returns the editable block without a separate save or read mode.
 */
export function SpaceDocumentBlock({
  block,
  pages,
  agents,
  revisions,
  locked,
  t,
  onChange,
  onOpen,
  onRun,
  onLoadSource,
  ancestors = [],
  resources,
  onUpload,
  onCreatePage,
  loadContentReferences,
  resolveContentReference,
  referenceIdentities,
  referenceRevisions,
  referenceDetails,
  onOpenReference,
}: Props) {
  const [menu, setMenu] = useState(false)
  const [actionKind, setActionKind] = useState<'open-page' | 'start-task'>(
    block.type === 'button' ? (block.action?.kind ?? 'open-page') : 'open-page',
  )
  const [expanded, setExpanded] = useState(true)
  const [iconMenu, setIconMenu] = useState(false)
  const renderNested = (child: SpaceBlock, update: (block: SpaceBlock) => void): React.ReactNode =>
    <SpaceDocumentBlock block={child} pages={pages} agents={agents} revisions={revisions} locked={locked}
      t={t} onChange={update} onOpen={onOpen} onRun={onRun} onLoadSource={onLoadSource} ancestors={ancestors}
      resources={resources} onUpload={onUpload} onCreatePage={onCreatePage}
      loadContentReferences={loadContentReferences}
      resolveContentReference={resolveContentReference}
      referenceIdentities={referenceIdentities}
      referenceRevisions={referenceRevisions} referenceDetails={referenceDetails}
      onOpenReference={onOpenReference} />
  const nestedEditorProps = {
    locked, t, renderEmbed: renderNested, onUpload, onCreatePage, loadContentReferences, resolveContentReference,
    referenceIdentities, referenceRevisions, referenceDetails, onOpenReference,
  }
  const textField = (value: string, label: string, update: (text: string) => void): React.ReactNode => (
    <SpaceNestedEditor {...nestedEditorProps} id={`${block.id}:${label}`} text={value} label={label} onChange={update} />
  )
  const pagePicker = (value: string, update: (id: string) => void, taskOnly = false, embedded = false): React.ReactNode => (
    <SpaceValuePicker value={value} label={t('block.sourcePage')} locked={locked} embedded={embedded} t={t}
      options={pages.filter(page => !taskOnly || page.kind === 'task').map(page => ({
        id: page.id, label: page.title, icon: page.kind === 'task' ? <IconChecklistOutlineRegular /> : <IconDeliverDocRegular />,
      }))} onSelect={update} />
  )
  switch (block.type) {
    case 'divider':
      return <hr className={css.divider} />
    case 'paragraph':
    case 'heading':
    case 'quote':
    case 'list':
    case 'todo':
    case 'code':
      return null
    case 'databaseView': {
      const database = pages.find(page => page.id === block.databasePageId)
      return (
        <div className={css.reference}>
          <IconDatabaseOutlineRegular />
          <SpaceValuePicker value={block.databasePageId} label={t('block.databasePage')} locked={locked} t={t}
            options={pages.filter(page => page.organizationRole === 'database').map(page => ({
              id: page.id, label: page.title, icon: <IconDatabaseOutlineRegular /> }))}
            onSelect={(databasePageId) => { onChange({ ...block, databasePageId, viewId: null }) }} />
          <Button size="sm" variant="ghost" disabled={database === undefined}
            onClick={() => { onOpen(block.databasePageId) }}>{t('block.openDatabase')}</Button>
        </div>
      )
    }
    case 'callout':
      return (
        <aside className={css.callout} data-tone={block.tone}>
          <Menu portal compact dense listClassName={css.pickerPopover} open={iconMenu} onClose={() =>{  setIconMenu(false) }}
            anchor={<Button size="sm" variant="ghost" disabled={locked} aria-label={t('page.icon')} onClick={() =>{  setIconMenu(value => !value) }}>
              <SpaceIconValue value={block.icon ?? 'icon:IconInfoOutlineRegular'} size={20} />
            </Button>}>
            <SpaceIconPicker value={block.icon ?? null} t={t} onChange={(icon) => { onChange({ ...block, icon }); setIconMenu(false) }} />
          </Menu>
          <div className={css.nestedBody}>
            <SpaceNestedEditor {...nestedEditorProps} id={block.id} text={block.text} blocks={block.children ?? []} label={t('block.text')}
              onChange={(text, children) =>{  onChange({ ...block, text, children: [...children] }) }} />
          </div>
        </aside>
      )
    case 'toggle':
      return (
        <div className={css.toggle}>
          <div className={css.toggleHeading}>
            <button type="button" aria-label={t('editor.block.toggle')} aria-expanded={expanded}
              className={css.toggleButton} onClick={() =>{  setExpanded(value => !value) }}>
              <IconChevronDownOutlineRegular size={16} />
            </button>
            {textField(block.text, t('block.text'), (text) =>{  onChange({ ...block, text }) })}
          </div>
          {expanded ? <div className={css.toggleBody}>
            <SpaceNestedEditor {...nestedEditorProps} id={`${block.id}:children`} text="" blocks={block.children ?? []} label={t('editor.placeholder')}
              onChange={(_text, children) =>{  onChange({ ...block, children: [...children] }) }} />
          </div> : null}
        </div>
      )
    case 'columns':
      return (
        <div className={css.columns}>
          {textField(block.left, t('block.left'), (left) => {
            onChange({ ...block, left })
          })}
          {textField(block.right, t('block.right'), (right) => {
            onChange({ ...block, right })
          })}
        </div>
      )
    case 'equation':
      return <EquationBlock block={block} locked={locked} t={t} onChange={onChange} />
    case 'linkedContent':
      return <SpaceLinkedContent block={block} locked={locked} t={t} onChange={onChange}
        loadContentReferences={loadContentReferences}
        resolveContentReference={resolveContentReference}
        referenceIdentities={referenceIdentities}
        referenceRevisions={referenceRevisions} referenceDetails={referenceDetails}
        onOpenReference={onOpenReference} />
    case 'diagram':
      return <SpaceDiagram block={block} locked={locked} t={t} onChange={onChange} />
    case 'image':
    case 'video':
    case 'file':
    case 'bookmark':
      return <MediaBlock block={block} locked={locked} t={t} onChange={onChange} resources={resources} onUpload={onUpload} />
    case 'reference':
      return (
        <div className={css.reference}>
          <IconLinkOutlineRegular />
          {pagePicker(block.pageId, (pageId) => {
            onChange({ ...block, pageId })
          })}
          <Button
            size="sm"
            variant="ghost"
            disabled={block.pageId === ''}
            onClick={() => {
              onOpen(block.pageId)
            }}
          >
            {t('nav.open')}
          </Button>
        </div>
      )
    case 'synced':
      return <SyncedBlock block={block} pages={pages} agents={agents} revisions={revisions} locked={locked}
        t={t} onChange={onChange} onOpen={onOpen} onRun={onRun} onLoadSource={onLoadSource} ancestors={ancestors} />
    case 'agentEmbed': {
      const agent = agents.find(item => item.id === block.agentId)
      const openAgent = agent === undefined ? undefined : () => { onOpen(agent.pageId) }
      return (
        <div className={css.reference}>
          <IconNewChatOutlineRegular />
          <SpaceValuePicker value={block.agentId} label={t('agent.recipient')} locked={locked} t={t}
            options={agents.map(item => ({ id: item.id, label: item.name, icon: <IconNewChatOutlineRegular /> }))}
            onSelect={(agentId) => { onChange({ ...block, agentId }) }} />
          <Button
            size="sm"
            variant="ghost"
            disabled={openAgent === undefined}
            onClick={openAgent}
          >
            {t('agent.chat')}
          </Button>
        </div>
      )
    }
    case 'button': {
      const action = block.action
      const perform = action === null ? undefined
        : action.kind === 'open-page' ? () => { onOpen(action.pageId) } : () => { onRun(action.taskPageId) }
      return (
        <div className={css.reference}>
          <Button size="sm" variant="secondary"
            disabled={perform === undefined}
            onClick={perform}
          >
            {block.label || t('editor.block.button')}
          </Button>
          {!locked ? (
            <Menu
              compact dense listClassName={css.pickerMenu}
              portal
              open={menu}
              onClose={() => {
                setMenu(false)
              }}
              anchor={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('block.action')}
                  onClick={() => {
                    setMenu(value => !value)
                  }}
                >
                  <IconEllipsisOutlineRegular />
                </Button>
              }
            >
              <div className={css.buttonSettings}>
                <Input
                  value={block.label}
                  aria-label={t('block.buttonLabel')}
                  placeholder={t('block.buttonLabel')}
                  onChange={(event) => {
                    onChange({ ...block, label: event.target.value })
                  }}
                />
                <SpaceValuePicker value={actionKind} label={t('block.action')} locked={locked} embedded t={t}
                  options={[
                    { id: 'open-page', label: t('block.openSource'), icon: <IconDeliverDocRegular /> },
                    { id: 'start-task', label: t('run.start'), icon: <IconChecklistOutlineRegular /> },
                  ]}
                  onSelect={(kind) => {
                    setActionKind(kind)
                    onChange({ ...block, action: null })
                  }} />
                {pagePicker(
                  block.action?.kind === 'open-page' ? block.action.pageId : (block.action?.taskPageId ?? ''),
                  (id) => {
                    onChange({
                      ...block,
                      action: actionKind === 'open-page'
                        ? { kind: actionKind, pageId: id }
                        : { kind: actionKind, taskPageId: id },
                    })
                  },
                  actionKind === 'start-task',
                  true,
                )}
              </div>
            </Menu>
          ) : null}
        </div>
      )
    }
    case 'table':
      return (
        <div className={css.tableWrap}>
          <table className={css.table}>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${block.id}:row:${rowIndex}`}>
                  {row.map((cell, columnIndex) => (
                    <td key={`${block.id}:cell:${rowIndex}:${columnIndex}`}>
                      {textField(cell, t('editor.cell', { row: rowIndex + 1, column: columnIndex + 1 }), (text) => {
                        onChange({ ...block, rows: block.rows.map((candidate, index) => index !== rowIndex ? candidate :
                          candidate.map((value, column) => column !== columnIndex ? value : text)) })
                      })}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!locked ? (
            <div className={css.tableTools}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChange({ ...block, rows: [...block.rows, Array<string>(block.rows[0]?.length ?? 1).fill('')] })
                }}
              >
                <IconPlusOutlineRegular />
                {t('editor.addRow')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChange({ ...block, rows: block.rows.map(row => [...row, '']) })
                }}
              >
                <IconPlusOutlineRegular />
                {t('editor.addColumn')}
              </Button>
            </div>
          ) : null}
        </div>
      )
  }
}
function MediaBlock({ block, locked, t, onChange, resources, onUpload }: Pick<Props, 'locked' | 't' | 'onChange' | 'resources' | 'onUpload'> & {
  readonly block: Extract<SpaceBlock, { type: 'image' | 'video' | 'file' | 'bookmark' }>
}) {
  const current = useRef(block)
  current.current = block
  const [editing, setEditing] = useState(block.uri === '')
  const [expanded, setExpanded] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [failed, setFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const uri = safeUri(block.uri.startsWith('space-blob:') ? resources?.[block.uri] ?? '' : block.uri)
  const title = 'title' in block ? block.title : ''
  const display = block.type === 'bookmark' ? block.display ?? 'bookmark' : null
  return <figure className={css.media} data-display={display}>
    {uri === undefined ? null : block.type === 'image' ? <button type="button" className={css.imageButton} aria-label={t('editor.imageExpand')} onClick={() =>{  setExpanded(true) }}>
      <img src={uri} alt={title} /><span><IconFullscreenOutlineRegular size={16} /></span>
    </button> : block.type === 'video' ? <video src={uri} controls preload="metadata" /> : display === 'embed' && /^https?:/.test(uri) ?
      <iframe className={css.webEmbed} src={uri} title={title || block.uri} sandbox="allow-scripts allow-same-origin allow-presentation" allow="fullscreen" referrerPolicy="no-referrer" /> :
      <a className={display === 'bookmark' ? css.bookmark : display === 'mention' ? css.mention : css.mediaLink}
        href={uri} target="_blank" rel="noreferrer" {...(block.type === 'file' ? { download: title } : {})}>
        {block.type === 'file' ? <IconDownloadOutlineRegular /> : <IconLinkOutlineRegular />}
        <span><span>{title || block.uri}</span>{display === 'bookmark' ? <>
          {block.type === 'bookmark' && block.description ? <small>{block.description}</small> : null}
          <small>{block.uri}</small></> : null}</span>
      </a>}
    <div className={css.mediaTools}>
      {!locked ? <Button size="sm" variant="ghost" onClick={() =>{  setEditing(value => !value) }}><IconEditOutlineRegular size={14} />{t('editor.link')}</Button> : null}
      {uri === undefined ? null : <a href={uri} download={title || true} target="_blank" rel="noreferrer"><IconDownloadOutlineRegular size={14} />{t('file.download')}</a>}
    </div>
    {editing && !locked ? <div className={css.mediaSettings}>
      <Input type="url" disabled={uploading} value={block.uri.startsWith('space-blob:') ? '' : block.uri} aria-label={t('external.uri')} placeholder={t('external.uri')}
        onChange={(event) =>{  onChange({ ...block, uri: event.target.value }) }} />
      {'title' in block ? <Input aria-label={t('editor.caption')} placeholder={t('editor.caption')} value={block.title}
        onChange={(event) =>{  onChange({ ...block, title: event.target.value }) }} /> : null}
      {block.type === 'bookmark' ? <SpaceValuePicker t={t} locked={locked} value={block.display ?? 'bookmark'} label={t('editor.link')}
        options={(['link', 'mention', 'bookmark', 'embed'] as const).map(mode => ({ id: mode, label: t(`editor.linkMode.${mode}`), icon: <IconLinkOutlineRegular /> }))}
        onSelect={(value) => { onChange({ ...block, display: value }) }} /> : null}
      {onUpload === undefined || block.type === 'bookmark' ? null : <>
        <input hidden type="file" ref={input} accept={block.type === 'image' ? 'image/*' : block.type === 'video' ? 'video/*' : undefined}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file === undefined) return
            setUploading(true); setFailed(false)
            void onUpload(file).then((resource) => {
              if (resource === null) { setFailed(true); return }
              onChange({ ...current.current, uri: resource.uri, ...('title' in current.current && current.current.title === '' ? { title: resource.title } : {}) })
              setEditing(false)
            }).catch(() =>{  setFailed(true) }).finally(() => { setUploading(false); if (input.current !== null) input.current.value = '' })
          }} />
        <Button size="sm" variant="ghost" disabled={uploading} onClick={() => input.current?.click()}><IconPaperclipOutlineRegular />{t('editor.mediaUpload')}</Button>
      </>}
      {failed ? <ErrorBar>{t('editor.mediaFailed')}</ErrorBar> : null}
    </div> : null}
    {'title' in block && block.title && block.type === 'image' ? <figcaption>{block.title}</figcaption> : null}
    <Modal open={expanded} onClose={() =>{  setExpanded(false) }} title={title} closeLabel={t('confirm.cancel')}
      className={css.lightbox ?? ''}><img src={uri} alt={title} /></Modal>
  </figure>
}

function safeUri(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    return ['http:', 'https:', 'blob:', 'data:'].includes(parsed.protocol) ? value : undefined
  } catch (_error) {
    return undefined
  }
}

function EquationBlock({
  block,
  locked,
  t,
  onChange,
}: {
  readonly block: Extract<SpaceBlock, { type: 'equation' }>
  readonly locked: boolean
  readonly t: SpaceTranslate
  readonly onChange: (block: SpaceBlock) => void
}) {
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) return
    input.current?.focus()
    input.current?.select()
  }, [editing])
  return (
    <div className={css.equation}>
      <button
        type="button"
        className={css.equationPreview}
        aria-label={t('slash.formula')}
        disabled={locked}
        onClick={() => {
          setEditing(true)
        }}
      >
        {renderTexToReact(block.text, true)}
      </button>
      {editing && !locked ? (
        <textarea
          ref={input}
          rows={4}
          className={css.equationSource}
          aria-label={t('slash.formula')}
          value={block.text}
          spellCheck={false}
          onChange={(event) => {
            onChange({ ...block, text: event.target.value })
          }}
          onBlur={() => {
            setEditing(false)
          }}
          onKeyDown={(event) => {
            if (isComposingKey(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return
            if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) return
            event.preventDefault()
            event.stopPropagation()
            setEditing(false)
          }}
        />
      ) : null}
    </div>
  )
}


/**
 * Select a real page, member, or configured value from compact searchable choices.
 * @param props - visible values, selection, and the owning operation.
 * @returns an inline value or its anchored selection menu.
 */
export function SpaceValuePicker<Id extends string = string>({ value, label, options, locked, embedded = false, t, onSelect }: {
  readonly value: string
  readonly label: string
  readonly options: readonly { id: Id; label: string; icon: React.ReactNode }[]
  readonly locked: boolean
  readonly embedded?: boolean
  readonly t: SpaceTranslate
  readonly onSelect: (id: Id) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = options.find(option => option.id === value)
  const matching = options.filter(option => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const choose = (id: Id): void => {
    onSelect(id)
    setOpen(false)
    setQuery('')
  }
  if (locked) return <span className={css.pickerValue}>{selected?.icon}{selected?.label ?? label}</span>
  // An unset property is the dashed add pill; PropertyPill forwards extra attributes such as aria-haspopup.
  const unset = value === ''
  const text = selected?.label ?? label
  const anchor = <PropertyPill variant={unset ? 'add' : 'value'} label={label} placeholder={text} aria-expanded={open}
    {...(unset || selected?.icon == null ? {} : { icon: selected.icon })} {...{ 'aria-haspopup': 'menu' }}
    onClick={() => { setOpen(!open); setQuery('') }}>
    {unset ? null : text}
  </PropertyPill>
  const choices = <div className={css.pickerChoices}>
    <Input autoFocus value={query} aria-label={t('picker.search')} placeholder={t('picker.search')}
      onChange={(event) => { setQuery(event.target.value) }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !isComposingKey(event)) {
          event.preventDefault()
          const first = matching[0]
          if (first !== undefined) choose(first.id)
        }
        if (event.key === 'Escape' && !isComposingKey(event)) { event.stopPropagation(); setOpen(false) }
      }} />
    <div className={css.pickerList}>
      {matching.map(option => <MenuItemButton key={option.id} icon={option.icon} onSelect={() => { choose(option.id) }}>
        <span className={css.pickerLabel}>{option.label}{option.id === value ? <IconCheckOutlineRegular size={14} /> : null}</span>
      </MenuItemButton>)}
      {matching.length === 0 ? <p className={css.pickerEmpty}>{t('property.noOptions')}</p> : null}
    </div>
  </div>
  // Inside the button settings menu, keep choices in that menu's pointer and focus region.
  if (embedded) return <div className={css.embeddedPicker}>{anchor}{open ? choices : null}</div>
  return <Menu portal compact dense open={open} listClassName={css.pickerMenu}
    onClose={() => { setOpen(false) }} anchor={anchor}>{choices}</Menu>
}

function SyncedBlock(props: Props & { block: Extract<SpaceBlock, { type: 'synced' }>; readonly ancestors: readonly string[] }) {
  const { block, pages, revisions, locked, t, onChange, onOpen } = props
  const [sourceDraft, setSourceDraft] = useState<string | null>(null)
  const sourcePageId = sourceDraft ?? block.sourcePageId
  const source = revisions.find(revision => revision.id === pages.find(page => page.id === sourcePageId)?.headRevisionId)
  const selected = sourceDraft === null ? source?.blocks.find(item => item.id === block.blockId) : undefined
  const key = `${block.sourcePageId}#${block.blockId}`
  const { ancestors } = props
  return <section className={css.synced}>
    {locked ? null : <div className={css.reference}>
      <IconLinkOutlineRegular />
      <SpaceValuePicker value={sourcePageId} label={t('block.sourcePage')} locked={locked} t={t}
        options={pages.map(page => ({ id: page.id, label: page.title, icon: <IconDeliverDocRegular /> }))}
        onSelect={(pageId) => { setSourceDraft(pageId); props.onLoadSource?.(pageId) }} />
      <SpaceValuePicker value={sourceDraft === null ? block.blockId : ''} label={t('block.sourceBlock')} locked={locked} t={t}
        options={(source?.blocks ?? []).map(item => ({ id: item.id, icon: <IconDeliverDocRegular />,
          label: 'text' in item ? item.text || t('block.text') : 'title' in item ? item.title
            : 'label' in item ? item.label : t(`editor.block.${item.type}`),
        }))}
        onSelect={(blockId) => {
          onChange({ ...block, sourcePageId, blockId })
          setSourceDraft(null)
        }} />
    </div>}
    {selected === undefined || ancestors.includes(key) ? null : <SyncedContent {...props} block={selected} locked
      ancestors={[...ancestors, key]} />}
    <Button size="sm" variant="ghost" disabled={sourcePageId === ''} onClick={() => { onOpen(sourcePageId) }}>
      <IconLinkOutlineRegular />{pages.find(page => page.id === sourcePageId)?.title ?? t('block.openSource')}
    </Button>
  </section>
}

function SyncedContent(props: Props) {
  const { block, t } = props
  let text: string
  switch (block.type) {
    case 'paragraph': text = block.text; break
    case 'heading': text = `${'#'.repeat(block.level)} ${block.text}`; break
    case 'list': text = `${block.ordered ? '1.' : '-'} ${block.text}`; break
    case 'todo': text = `- [${block.checked ? 'x' : ' '}] ${block.text}`; break
    case 'code': return <pre><code>{block.text}</code></pre>
    default: return <SpaceDocumentBlock {...props} />
  }
  return <MarkdownText text={text} labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} />
}
