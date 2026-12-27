import { SpaceSourceReferences } from './SpaceSourceReferences.tsx'
import type { LoadContentReferences } from './SpaceReferenceBrowser.tsx'
import { contentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'
import { CopyContentReference } from './SpaceContentReference.tsx'
/** Source editing preserves raw text while Lexical owns selection, composition, and undo history. */
import { useCallback, useEffect, useState } from 'react'
import { $createTextNode, $getRoot, $getSelection, $isRangeSelection, ParagraphNode,
  COMMAND_PRIORITY_LOW, COMMAND_PRIORITY_NORMAL, KEY_DOWN_COMMAND, KEY_TAB_COMMAND } from 'lexical'
import type { LexicalEditor, LexicalNode } from 'lexical'
import { diffArrays } from 'diff'
import { CodeNode, CodeHighlightNode, $createCodeNode } from '@lexical/code'
import { registerCodeHighlighting } from '@lexical/code-prism'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin, createEmptyHistoryState } from '@lexical/react/LexicalHistoryPlugin'
import type { HistoryState } from '@lexical/react/LexicalHistoryPlugin'
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ErrorBar, Button, IconPlayOutlineRegular, IconEnhanceOutlineRegular, FileTypeIcon, languageForPath, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceDocumentDraft } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceSourceEditor.module.css'

/** Page-scoped source persistence; selections use start-inclusive/end-exclusive offsets and expire when source changes. */
export interface SpaceSourceEditorProps {
  readonly loadContentReferences?: LoadContentReferences | undefined
  readonly reference?: Exclude<SpaceContentReference, { type: 'session' }> | undefined
  readonly pageId: string
  readonly revisionId: string
  readonly text: string
  readonly title: string
  readonly locked: boolean
  readonly draft: SpaceDocumentDraft | undefined
  readonly t: SpaceTranslate
  readonly onChange: (text: string, baseRevisionId: string) => void
  /** Workbench files fill the document area; page sources retain their inline frame. */
  readonly presentation?: 'document' | 'workbench'
  readonly selectionUnit?: 'line' | 'char'
  readonly onSelect?: ((text: string, start: number, end: number, characters: { start: number; end: number }) => void) | undefined
  readonly onRewrite?: (selection: { text: string; start: number; end: number }) => void
  readonly onRun?: () => void
  readonly onRetry: () => void
  readonly onDiscard: () => Promise<void>
}

/**
 * Render one source editor with continuous page-scoped saves and recoverable local drafts.
 * @param props - source revision, draft state, and persistence/selection callbacks.
 * @returns the editable source, line gutter, and draft recovery controls.
 */
export function SpaceSourceEditor(props: SpaceSourceEditorProps) {
  return <SourcePage key={props.pageId} {...props} />
}

function SourcePage(props: SpaceSourceEditorProps) {
  const [reset, setReset] = useState(0)
  const [selection, setSelection] = useState<{ text: string
    start: number
    end: number
    characters: { start: number; end: number } } | null>(null)
  const clearSelection = useCallback(() => { setSelection(null) }, [])
  return (
    <div className={props.presentation === 'workbench' ? css.workbench : undefined}>
      {props.presentation !== 'workbench' || props.onRewrite !== undefined || props.onRun !== undefined || props.reference !== undefined ? <div className={css.toolbar} onMouseDown={(event) => {
        if (event.target instanceof Element && event.target.closest('button') !== null) event.preventDefault()
      }}>
        <span><FileTypeIcon path={props.title} size={16} />{props.title}</span>
        {selection === null || props.reference === undefined || props.draft !== undefined ? null : <CopyContentReference
          t={props.t} label={`${props.title}: ${selection.text.slice(0, 80)}`} url={contentReferenceLink({ ...props.reference,
            anchor: { unit: 'char', ...selection.characters } })} />}
        {selection === null || props.onRewrite === undefined ? null : <Button size="sm" variant="ghost"
          onClick={() => { props.onRewrite?.({ text: selection.text, start: selection.start, end: selection.end }) }}>
          <IconEnhanceOutlineRegular size={16} />{props.t('editor.rewrite')}</Button>}
        {props.onRun === undefined ? null : <Button size="sm" variant="ghost" onClick={props.onRun}>
          <IconPlayOutlineRegular size={16} />{props.t('execution.command')}</Button>}
      </div> : null}
      <SourceSession key={`${props.pageId}:${reset}`} {...props} onClearSelection={clearSelection} onSelect={(text, start, end, characters) => {
        setSelection(text === '' ? null : { text, start, end, characters })
        props.onSelect?.(text, start, end, characters)
      }} />
      {props.presentation !== 'workbench' || props.draft !== undefined ? <div className={css.status} role="status">
        {props.draft?.status === 'saving' ? props.t('editor.saving') : null}
        {props.draft?.status === 'confirmation' ? props.t('editor.confirmation') : null}
        {props.draft?.status === 'error' ? (
          <>
            <span>{props.draft.error}</span>
            <Button size="sm" variant="ghost" onClick={props.onRetry}>
              {props.t('editor.retry')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void props.onDiscard().then(() => {
                  clearSelection()
                  setReset(value => value + 1)
                })
              }}
            >
              {props.t('editor.restoreServer')}
            </Button>
          </>
        ) : null}
      </div> : null}
    </div>
  )
}

interface LoadedSource {
  base: string
  baseText: string
  current: string
  // Undo restores immutable roots; retain the exact raw endings for those states.
  sources: WeakMap<LexicalNode, string>
}

function displaySource(text: string): string {
  return text.replace(/\r\n|\r/g, '\n')
}

/** Preserve unchanged raw line endings while Lexical edits normalized display text. */
function editedSource(previous: string, display: string): string {
  const raw = previous.match(/\r\n|[\s\S]/g) ?? []
  const ending = previous.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  let offset = 0
  const output: string[] = []
  for (const part of diffArrays(raw.map(displaySource), display.split(''))) {
    if (part.added) output.push(part.value.map(value => value === '\n' ? ending : value).join(''))
    else {
      if (!part.removed) output.push(raw.slice(offset, offset + part.value.length).join(''))
      offset += part.value.length
    }
  }
  return output.join('')
}

/** Translate a DOM UTF-16 offset to the retained source, including both bytes of CRLF. */
function sourceOffset(text: string, displayOffset: number): number {
  let rawOffset = 0, displayed = 0
  while (displayed < displayOffset && rawOffset < text.length) {
    rawOffset += text[rawOffset] === '\r' && text[rawOffset + 1] === '\n' ? 2 : 1
    displayed += 1
  }
  return rawOffset
}

function $loadSource(text: string, title: string): void {
  $getRoot()
    .clear()
    .append($createCodeNode(languageForPath(title)).append($createTextNode(displaySource(text))))
}

type SourceSessionProps = SpaceSourceEditorProps & { readonly onClearSelection: () => void }

function SourceSession(props: SourceSessionProps) {
  const [error, setError] = useState<string | null>(null)
  const [history] = useState(createEmptyHistoryState)
  const [loaded] = useState<LoadedSource>(() => ({
    base: props.draft?.baseRevisionId ?? props.revisionId,
    baseText: props.text,
    current: props.draft?.text ?? props.text,
    sources: new WeakMap(),
  }))
  return (
    <LexicalComposer
      initialConfig={{
        namespace: `space-source:${props.pageId}`,
        editable: !props.locked,
        nodes: [CodeNode, CodeHighlightNode],
        theme: {
          code: css.code ?? '',
          codeHighlight: {
            comment: css.comment ?? '',
            keyword: css.keyword ?? '',
            string: css.string ?? '',
            number: css.constant ?? '',
            boolean: css.constant ?? '',
            function: css.function ?? '',
            'class-name': css.function ?? '',
            operator: css.keyword ?? '',
            tag: css.keyword ?? '',
            'attr-name': css.function ?? '',
            'attr-value': css.string ?? '',
          },
        },
        editorState: () => {
          $loadSource(loaded.current, props.title)
        },
        onError: (caught) => {
          setError(caught.message)
        },
      }}
    >
      {props.loadContentReferences === undefined || props.locked ? null
        : <SpaceSourceReferences load={props.loadContentReferences} t={props.t} />}
      <SourceSync {...props} loaded={loaded} history={history} />
      {props.presentation !== 'workbench' || props.locked ? null : <TabIndent />}
      <SourceSurface title={props.title} loaded={loaded} onSelect={props.onSelect} onClearSelection={props.onClearSelection}
        selectionUnit={props.selectionUnit} />
      <HistoryPlugin externalHistoryState={history} />
      <OnChangePlugin
        ignoreSelectionChange
        ignoreHistoryMergeTagChange={false}
        onChange={(state, _editor, tags) => {
          if (tags.has('space-source-load')) return
          state.read(() => {
            const display = $getRoot().getTextContent()
            if (display === displaySource(loaded.current)) {
              loaded.sources.set($getRoot(), loaded.current)
              return
            }
            const text = loaded.sources.get($getRoot()) ?? editedSource(loaded.current, display)
            loaded.sources.set($getRoot(), text)
            loaded.current = text
            props.onClearSelection()
            if (!props.locked) props.onChange(text, loaded.base)
          })
        }}
      />
      {props.presentation !== 'workbench' || props.locked ? null : <p className={css.keyHint}>{props.t('files.tabKeyHint')}</p>}
      {error === null ? null : <ErrorBar>{error}</ErrorBar>}
    </LexicalComposer>
  )
}

/** Tab inserts two spaces; Escape releases the next Tab so the keyboard can leave the editor. */
function TabIndent() {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    let released = false
    const stopKeys = editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
      if (event.key === 'Escape' && !isComposingKey(event)) released = true
      else if (event.key !== 'Tab' && event.key !== 'Shift') released = false
      return false
    }, COMMAND_PRIORITY_LOW)
    // Code highlighting also indents on Tab, so this handler runs first and claims every Tab it receives.
    const stopTab = editor.registerCommand(KEY_TAB_COMMAND, (event) => {
      const selection = $getSelection()
      if (released || event.shiftKey || !$isRangeSelection(selection)) {
        // Claiming the command without preventing the event lets the browser move focus.
        released = false
        return true
      }
      event.preventDefault()
      selection.insertText('  ')
      return true
    }, COMMAND_PRIORITY_NORMAL)
    return () => { stopKeys(); stopTab() }
  }, [editor])
  return null
}

/** Apply clean remote revisions without replacing an editor that owns unsaved content. */
function SourceSync({
  locked,
  draft,
  revisionId,
  text,
  title,
  loaded,
  history,
  onClearSelection,
}: SourceSessionProps & {
  readonly loaded: LoadedSource
  readonly history: HistoryState
}) {
  const [editor] = useLexicalComposerContext()
  useEffect(() => registerCodeHighlighting(editor), [editor])
  useEffect(() => editor.registerNodeTransform(ParagraphNode, (node) => {
    // Lexical inserts a paragraph when deletion empties the root. Source text must remain inside a code node.
    node.replace($createCodeNode(languageForPath(title)), true)
  }), [editor, title])
  useEffect(() => {
    editor.setEditable(!locked)
    history.current ??= { editor, editorState: editor.getEditorState() }
    loaded.sources.set(editor.getEditorState().read($getRoot), loaded.current)
    if (draft !== undefined || revisionId === loaded.base) return
    // A refresh can arrive before React receives the queued draft. Only an exact acknowledgment may clear it.
    if (loaded.current !== loaded.baseText && text !== loaded.current) return
    if (text !== loaded.current) {
      onClearSelection()
      editor.update(
        () => {
          $loadSource(text, title)
          loaded.current = text
        },
        { tag: 'space-source-load', discrete: true },
      )
      history.undoStack.length = 0
      history.redoStack.length = 0
      history.current = { editor, editorState: editor.getEditorState() }
      loaded.sources.set(editor.getEditorState().read($getRoot), loaded.current)
    }
    loaded.base = revisionId
    loaded.baseText = text
  }, [editor, locked, draft, revisionId, text, title, loaded, history, onClearSelection])
  return null
}

// Code DOM contains text tokens and line breaks; generated gutter content is never part of a selection.
function sourceLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.length ?? 0
  if (node.nodeName === 'BR') return 1
  return Array.from(node.childNodes).reduce((sum, child) => sum + sourceLength(child), 0)
}

function selectedSourceRange(editor: LexicalEditor): { root: HTMLElement; range: Range } | null {
  const root = editor.getRootElement()
  const selection = root?.ownerDocument.getSelection()
  if (root === null || selection == null || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  return root.contains(range.startContainer) && root.contains(range.endContainer) ? { root, range } : null
}

function SourceSurface({ title, loaded, onSelect, onClearSelection, selectionUnit }: Pick<SourceSessionProps, 'title' | 'onSelect' | 'onClearSelection'> & {
  readonly loaded: LoadedSource
  readonly selectionUnit: 'line' | 'char' | undefined
}) {
  const [editor] = useLexicalComposerContext()
  const select = useCallback((): void => {
    const selected = selectedSourceRange(editor)
    if (selected === null) { onClearSelection(); return }
    const { root, range } = selected
    const prefix = root.ownerDocument.createRange()
    prefix.selectNodeContents(root)
    prefix.setEnd(range.startContainer, range.startOffset)
    const text = loaded.current
    const start = sourceOffset(text, sourceLength(prefix.cloneContents()))
    prefix.setEnd(range.endContainer, range.endOffset)
    const end = sourceOffset(text, sourceLength(prefix.cloneContents()))
    onSelect?.(
      text.slice(start, end),
      selectionUnit === 'char' ? start : displaySource(text.slice(0, start)).split('\n').length - 1,
      selectionUnit === 'char' ? end : displaySource(text.slice(0, Math.max(start, end - 1))).split('\n').length,
      { start, end },
    )
  }, [editor, loaded, onSelect, onClearSelection, selectionUnit])
  useEffect(() => {
    const document = editor.getRootElement()?.ownerDocument
    if (document === undefined) return
    // Programmatic reconciliation may restore a DOM range after a content change. Only a user gesture captures it again.
    const invalidate = (): void => { if (selectedSourceRange(editor) === null) onClearSelection() }
    document.addEventListener('selectionchange', invalidate)
    return () => { document.removeEventListener('selectionchange', invalidate) }
  }, [editor, onClearSelection])
  return (
    <div className={css.editor}>
      <PlainTextPlugin
        contentEditable={
          <ContentEditable
            className={css.content}
            aria-label={title}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onMouseUp={select}
            onKeyUp={select}
          />
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
    </div>
  )
}
