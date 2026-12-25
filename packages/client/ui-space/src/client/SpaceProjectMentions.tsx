import { SpaceReferenceBrowser, type LoadContentReferences } from './SpaceReferenceBrowser.tsx'
/** Project mentions insert durable references without adopting files as pages. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { $createTextNode, $getNodeByKey, $getSelection, $insertNodes, $isRangeSelection, $setSelection, KEY_ESCAPE_COMMAND } from 'lexical'
import type { RangeSelection, TextNode } from 'lexical'
import { $createLinkNode } from '@lexical/link'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { LexicalTypeaheadMenuPlugin, MenuOption, useBasicTypeaheadTriggerMatch } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { SkeletonRows,
  Menu,
  MenuItemButton,
  Input,
  FileTypeIcon,
  IconFolderOpenOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconLinkOutlineRegular,
  IconRefreshOutlineRegular,
  IconDeliverDocRegular,
  IconNewChatOutlineRegular,
  isComposingKey,
  Button,
  IconButton,
} from '@moonweaveai/orsus-client-ui-primitives'
import { parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
import type { SpaceReferenceCandidate } from '@moonweaveai/orsus-api-space-controller/types'
import { parseProjectLink, projectLink, projectTabKey, type ProjectDirectoryState, type ProjectEntry } from './project.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ResolveLinkedContent } from './SpaceLinkedContent.tsx'
import editorCss from './SpaceDocumentEditor.module.css'
import css from './SpaceProjectMentions.module.css'

type Reference = NonNullable<ReturnType<typeof parseProjectLink>>
/** References and already-read directory data available to the current editor. */
export interface ProjectMentionProps {
  readonly resolveContentReference?: ResolveLinkedContent | undefined
  readonly referenceDetails?: Readonly<Record<string, string>> | undefined
  readonly referenceRevisions?: Readonly<Record<string, string>> | undefined
  readonly referenceIdentities?: readonly {
    pageId: string
    sessionId: string | null
    name: string
    responsibility: string
    icon: string | null
    avatarUrl?: string | undefined
  }[] | undefined
  readonly loadContentReferences?: LoadContentReferences | undefined
  readonly onOpenReference?: ((url: string) => Promise<void>) | undefined
  readonly projectReferences?: readonly { label: string; url: string }[] | undefined
  readonly projectDirectories?: Readonly<Record<string, ProjectDirectoryState>> | undefined
  readonly onBrowseProject?: ((mountId: string | null, path: string) => Promise<void>) | undefined
  readonly onOpenProject?: ((reference: Reference) => void) | undefined
}
class ProjectOption extends MenuOption {
  constructor(readonly label: string, readonly url: string, readonly kind: SpaceReferenceCandidate['kind'] = 'project',
    readonly description?: string) { super(url) }
}
interface Browsing {
  readonly root: Reference
  readonly label: string
  readonly rect: DOMRect
  readonly selection: RangeSelection
  readonly source: string
}
/**
 * Insert project references through @ and browse directories before replacing the typed query.
 * @param props - available roots, localized labels, authorized project actions and optional insertion within the active editor update.
 * @returns a typeahead menu and, after choosing a project, its directory picker.
 */
export function SpaceProjectMentions({ projectReferences, projectDirectories, onBrowseProject,
  onOpenProject, loadContentReferences, onOpenReference, onInsertReference, t }:
  ProjectMentionProps & { readonly t: SpaceTranslate; readonly onInsertReference?: ((url: string, label: string) => void) | undefined }) {
  const [editor] = useLexicalComposerContext()
  const [query, setQuery] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState<Browsing | null>(null)
  const [contentBrowsing, setContentBrowsing] = useState<{ item: SpaceReferenceCandidate
    rect: DOMRect
    selection: RangeSelection
    source: string } | null>(null)
  const [insertError, setInsertError] = useState(false)
  const [candidates, setCandidates] = useState<readonly SpaceReferenceCandidate[]>([])
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [lookupAttempt, setLookupAttempt] = useState(0)
  useEffect(() => {
    if (query === null || loadContentReferences === undefined) { setCandidates([]); return }
    let active = true
    setLookupError(null)
    void loadContentReferences(query).then((items) => { if (active) setCandidates(items.candidates) }, (error: unknown) => {
      if (active) { setCandidates([]); setLookupError(error instanceof Error ? error.message : String(error)) }
    })
    return () => { active = false }
  }, [query, loadContentReferences, lookupAttempt])
  const rect = useRef<(() => DOMRect) | null>(null)
  const insertReference = (url: string, label: string): void => {
    if (onInsertReference !== undefined) onInsertReference(url, label)
    else $insertNodes([$createLinkNode(url).append($createTextNode(`@${label}`)), $createTextNode(' ')])
  }
  const trigger = useBasicTypeaheadTriggerMatch('@', { minLength: 0, allowWhitespace: true })
  const options = useMemo(() => {
    const roots = (loadContentReferences === undefined ? projectReferences ?? [] : []).filter(item => item.label.toLocaleLowerCase().includes((query ?? '').toLocaleLowerCase()))
      .map(item => new ProjectOption(item.label, item.url))
    return [...roots, ...candidates.filter(item => !roots.some(root => root.url === item.url))
      .map(item => new ProjectOption(item.label, item.url, item.kind, item.description))]
  }, [projectReferences, query, candidates, loadContentReferences])
  useEffect(() => {
    const open = (event: MouseEvent): void => {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null
      const reference = parseProjectLink(anchor?.getAttribute('href') ?? '')
      if (reference !== null && onOpenProject !== undefined) {
        event.preventDefault(); event.stopPropagation(); onOpenProject(reference)
      } else if (anchor !== null && onOpenReference !== undefined && parseContentReferenceLink(anchor.getAttribute('href') ?? '') !== null) {
        event.preventDefault(); event.stopPropagation(); void onOpenReference(anchor.getAttribute('href') ?? '').catch((error: unknown) => { setLookupError(error instanceof Error ? error.message : String(error)) })
      }
    }
    return editor.registerRootListener((root, previous) => {
      previous?.removeEventListener('click', open, true)
      root?.addEventListener('click', open, true)
    })
  }, [editor, onOpenProject, onOpenReference])
  const insert = (reference: Reference, label: string): void => {
    if (browsing === null) return
    editor.update(() => {
      const selection = browsing.selection.clone()
      const node = $getNodeByKey(selection.anchor.key)
      // A remote replacement must not redirect a pending mention to unrelated text.
      if (node === null || node.getTextContent() !== browsing.source || selection.anchor.key !== selection.focus.key) {
        setInsertError(true)
        return
      }
      $setSelection(selection)
      insertReference(projectLink(reference.spaceId, reference.mountId, reference.path, reference.kind), label)
      setBrowsing(null)
      editor.focus()
    })
  }
  /** Close the typeahead and record the selected query text so a folder or content browser can replace it later. */
  const captureMention = (node: TextNode, close: () => void, capture: (selection: RangeSelection, source: string) => void): void => {
    // Capture the normalized selection after Lexical merges any split query nodes.
    editor.update(() => { node.select(0, node.getTextContentSize()); close() }, { onUpdate: () => {
      editor.getEditorState().read(() => {
        // The update above selected the query node, so the selection is a range inside that single node.
        for (const selection of [$getSelection()].filter($isRangeSelection)) {
          setInsertError(false)
          capture(selection.clone(), selection.anchor.getNode().getTextContent())
        }
      })
    } })
  }
  return <>
    <LexicalTypeaheadMenuPlugin options={options} onQueryChange={setQuery} triggerFn={trigger}
      onOpen={(resolution) => { rect.current = resolution.getRect }}
      onSelectOption={(option, node, close) => {
        const target = parseContentReferenceLink(option.url)
        const root = parseProjectLink(option.url), position = rect.current?.()
        if (root !== null && position !== undefined && onBrowseProject !== undefined && node !== null) {
          captureMention(node, close, (selection, source) => {
            setBrowsing({ root, label: option.label, rect: position, selection, source })
          })
          return
        }
        if (target !== null && position !== undefined && loadContentReferences !== undefined && node !== null) {
          captureMention(node, close, (selection, source) => {
            setContentBrowsing({ item: { label: option.label, url: option.url, kind: option.kind },
              rect: position, selection, source })
          })
          return
        }
        editor.update(() => {
          node?.select(0, node.getTextContentSize())
          insertReference(option.url, option.label)
          close()
        })
      }}
      menuRenderFn={(anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) =>
        anchor.current === null || (options.length === 0 && lookupError === null) || browsing !== null || contentBrowsing !== null ? null :
          <Menu portal open compact dense listClassName={editorCss.slashPopover}
            anchor={<span />} getAnchorRect={() => rect.current?.() ?? null}
            onClose={() => { editor.dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape' })) }}>
            <div className={editorCss.commands} role="listbox" aria-label={t('project.references')}>
              {options.map((option, index) => <button key={option.key} ref={(element) => { option.setRefElement(element) }} type="button" role="option"
                aria-selected={selectedIndex === index} className={editorCss.command} onMouseDown={(event) => { event.preventDefault() }}
                onMouseEnter={() => { setHighlightedIndex(index) }} onClick={() => { selectOptionAndCleanUp(option) }}>
                {option.kind === 'project' ? <IconFolderOpenOutlineRegular size={16} /> : option.kind === 'page'
                  ? <IconDeliverDocRegular size={16} /> : <IconNewChatOutlineRegular size={16} />}
                <span className={editorCss.commandLabel}>{option.label}
                  {option.description === undefined ? null : <small>{option.description}</small>}</span>
                {option.kind !== 'project' || onBrowseProject === undefined ? null : <IconChevronRightOutlineRegular size={14} />}
              </button>)}
              {lookupError === null ? null : <div role="alert" className={css.notice}>{lookupError}
                <Button size="xs" variant="secondary" onClick={() => { setLookupAttempt(value => value + 1) }}>{t('editor.retry')}</Button></div>}
            </div>
          </Menu>} />
    {contentBrowsing === null || loadContentReferences === undefined ? null : <SpaceReferenceBrowser
      initial={contentBrowsing.item} rect={contentBrowsing.rect} load={loadContentReferences} t={t}
      onClose={() => {
        const saved = contentBrowsing.selection.clone()
        editor.update(() => {
          if ($getNodeByKey(saved.anchor.key) !== null && $getNodeByKey(saved.focus.key) !== null) $setSelection(saved)
        })
        setContentBrowsing(null); editor.focus()
      }} onInsert={(item) => {
        editor.update(() => {
          const selection = contentBrowsing.selection.clone(), node = $getNodeByKey(selection.anchor.key)
          if (node === null || node.getTextContent() !== contentBrowsing.source) {
            setLookupError(t('project.mentionChanged')); setContentBrowsing(null); return
          }
          $setSelection(selection)
          insertReference(item.url, item.label)
          setContentBrowsing(null); editor.focus()
        })
      }} />}
    {query !== null || lookupError === null ? null : <p role="alert" className={css.notice}>{lookupError}</p>}
    {browsing === null || onBrowseProject === undefined ? null : <ProjectReferenceBrowser browsing={browsing}
      directories={projectDirectories} onBrowse={onBrowseProject} t={t} error={insertError}
      onInsert={insert} onClose={() => { setBrowsing(null) }} onCancel={() => { setBrowsing(null); editor.focus() }} />}
  </>
}

function ProjectReferenceBrowser({ browsing, directories, onBrowse, onInsert, onClose, onCancel, error, t }: {
  readonly browsing: Browsing
  readonly directories: ProjectMentionProps['projectDirectories']
  readonly onBrowse: NonNullable<ProjectMentionProps['onBrowseProject']>
  readonly onInsert: (reference: Reference, label: string) => void
  readonly onClose: () => void
  readonly onCancel: () => void
  readonly error: boolean
  readonly t: SpaceTranslate
}) {
  const [path, setPath] = useState(browsing.root.path)
  const [search, setSearch] = useState('')
  const currentBrowse = useRef(onBrowse)
  currentBrowse.current = onBrowse
  const input = useRef<HTMLInputElement>(null)
  const browser = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isComposingKey(event) || !browser.current?.contains(document.activeElement)) return
      event.preventDefault(); event.stopPropagation(); onCancel()
    }
    // Restore the editor selection before the shared menu handles Escape at document capture.
    window.addEventListener('keydown', cancel, true)
    return () => { window.removeEventListener('keydown', cancel, true) }
  }, [onCancel])
  const root = browsing.root
  const directory = directories?.[projectTabKey(root.mountId, path)]
  useEffect(() => { void currentBrowse.current(root.mountId, path) }, [root.mountId, path])
  const query = search.trim().toLocaleLowerCase()
  const entries = useMemo(() => {
    if (query === '') return directory?.entries ?? []
    const matches: ProjectEntry[] = [], pending = [path], visited = new Set<string>()
    while (pending.length > 0) {
      const current = pending.pop()
      if (current === undefined) break
      if (visited.has(current)) continue
      visited.add(current)
      for (const entry of directories?.[projectTabKey(root.mountId, current)]?.entries ?? []) {
        if (`${entry.name} ${entry.relativePath}`.toLocaleLowerCase().includes(query)) matches.push(entry)
        if (entry.kind === 'directory' && directories?.[projectTabKey(root.mountId, entry.relativePath)] !== undefined) pending.push(entry.relativePath)
      }
    }
    return matches
  }, [directory, directories, root.mountId, path, query])
  const choose = (entry: ProjectEntry): void => {
    if (entry.kind === 'directory') { setPath(entry.relativePath); setSearch(''); input.current?.focus() }
    else if (entry.kind === 'file') onInsert({ ...root, path: entry.relativePath, kind: 'file' }, entry.name)
  }
  const name = path.split('/').at(-1) || browsing.label
  return <Menu portal open compact dense listClassName={css.menu} anchor={<span />} getAnchorRect={() => browsing.rect} onClose={onClose}>
    <div className={css.browser} ref={browser}>
      <div className={css.heading}><IconButton size="xs" icon={IconChevronLeftOutlineRegular} label={t('project.mentionBack')}
        onClick={() => { if (path === browsing.root.path) onCancel(); else { setPath(path.split('/').slice(0, -1).join('/')); setSearch(''); input.current?.focus() } }} /><span>{browsing.label}{path === '' ? '' : ` / ${path}`}</span></div>
      <Input ref={input} className={css.search ?? ''} autoFocus value={search} aria-label={t('project.mentionSearch')} placeholder={t('project.mentionSearch')}
        onChange={(event) => { setSearch(event.target.value) }} onKeyDown={(event) => {
          if (isComposingKey(event)) return
          if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
          if (event.key === 'Enter') { event.preventDefault(); const first = entries.find(entry => entry.kind !== 'other'); if (first !== undefined) choose(first) }
        }} />
      <MenuItemButton disabled={directory === undefined || directory.loading || directory.error !== null}
        icon={<IconLinkOutlineRegular size={16} />} onSelect={() => { onInsert({ ...root, path, kind: 'directory' }, name) }}>
        {t('project.mentionSelectFolder')}
      </MenuItemButton>
      {error ? <p role="alert" className={css.notice}>{t('project.mentionChanged')}</p> : null}
      {directory?.loading ? <SkeletonRows rows={2} label={t('project.loading')} /> : null}
      {directory?.error == null ? null : <div className={css.notice}><p role="alert">{directory.error}</p>
        <Button size="xs" variant="secondary" onClick={() => { void onBrowse(root.mountId, path) }}><IconRefreshOutlineRegular size={14} />{t('editor.retry')}</Button></div>}
      <div className={css.entries}>
        {entries.map(entry => <MenuItemButton key={entry.relativePath} disabled={entry.kind === 'other'}
          icon={entry.kind === 'directory' ? <IconFolderOpenOutlineRegular size={16} /> : <FileTypeIcon path={entry.name} size={16} />}
          onSelect={() => { choose(entry) }}><span className={css.entry}><span>{query === '' ? entry.name : entry.relativePath}</span>
            {entry.kind === 'directory' ? <IconChevronRightOutlineRegular size={14} /> : null}</span></MenuItemButton>)}
      </div>
      {directory !== undefined && !directory.loading && directory.error === null && entries.length === 0
        ? <p className={css.notice}>{t(query === '' ? 'project.emptyDirectory' : 'project.mentionNoMatches')}</p> : null}
      {directory?.truncated ? <p className={css.notice}>{t('project.truncated')}</p> : null}
    </div>
  </Menu>
}
