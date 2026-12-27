/** Source references operate on code text rather than plain-text-only typeahead nodes. */
import { useEffect, useRef, useState } from 'react'
import { $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $createRangeSelection, $setSelection,
  COMMAND_PRIORITY_HIGH, KEY_ARROW_DOWN_COMMAND, KEY_ARROW_UP_COMMAND, KEY_ENTER_COMMAND, KEY_TAB_COMMAND, KEY_ESCAPE_COMMAND,
  type RangeSelection } from 'lexical'
import { createDOMRange } from '@lexical/selection'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { useBasicTypeaheadTriggerMatch } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { ErrorBar, Button, Menu, IconLinkOutlineRegular, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceReferenceCandidate } from '@moonweaveai/orsus-api-space-controller/types'
import { spaceFailureText } from './SpaceErrorBanner.tsx'
import { SpaceReferenceBrowser, type LoadContentReferences } from './SpaceReferenceBrowser.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceDocumentEditor.module.css'

interface SourceQuery {
  readonly text: string
  readonly source: string
  readonly start: number
  readonly end: number
  readonly rect: DOMRect
}

/** Code highlighting can split a mention across tokens; offsets remain relative to the code text. */
function $sourceRange(start: number, end: number): RangeSelection | null {
  const code = $getRoot().getFirstChild()
  if (!$isElementNode(code)) return null
  const selection = $createRangeSelection()
  let offset = 0, anchor = false, focus = false
  for (const node of code.getChildren()) {
    const size = node.getTextContentSize()
    if ($isTextNode(node)) {
      if (!anchor && start >= offset && start <= offset + size) {
        selection.anchor.set(node.getKey(), start - offset, 'text'); anchor = true
      }
      if (!focus && end >= offset && end <= offset + size) {
        selection.focus.set(node.getKey(), end - offset, 'text'); focus = true
      }
    }
    offset += size
  }
  return anchor && focus ? selection : null
}

/**
 * Insert a portable reference at an explicit @ query in any syntax-highlighted source buffer.
 * @param props - authorized lookup and localized labels.
 * @returns a keyboard-accessible source picker which retains untouched text and the insertion position.
 */
export function SpaceSourceReferences({ load, t }: { readonly load: LoadContentReferences; readonly t: SpaceTranslate }) {
  const [editor] = useLexicalComposerContext()
  const [query, setQuery] = useState<SourceQuery | null>(null)
  const [options, setOptions] = useState<readonly SpaceReferenceCandidate[]>([])
  const [selected, setSelected] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [browsing, setBrowsing] = useState<{ item: SpaceReferenceCandidate; query: SourceQuery } | null>(null)
  const current = useRef({ query, options, selected, browsing })
  current.current = { query, options, selected, browsing }
  const dismissed = useRef<string | null>(null)
  const trigger = useBasicTypeaheadTriggerMatch('@', { minLength: 0, allowWhitespace: true })
  const close = (): void => {
    const active = current.current.query
    if (active !== null) dismissed.current = `${active.source}\0${active.end}`
    setQuery(null)
  }
  const choose = (item: SpaceReferenceCandidate): void => {
    const active = current.current.query
    if (active === null) return
    dismissed.current = `${active.source}\0${active.end}`
    setBrowsing({ item, query: active }); setQuery(null)
  }
  const handlers = useRef({ close, choose })
  handlers.current = { close, choose }
  useEffect(() => editor.registerUpdateListener(() => {
    if (current.current.browsing !== null || editor.isComposing()) return
    editor.getEditorState().read(() => {
      const selection = $getSelection(), code = $getRoot().getFirstChild()
      if (!$isRangeSelection(selection) || !selection.isCollapsed() || !$isElementNode(code) || !editor.isEditable()) {
        setQuery(null); return
      }
      const prefix = selection.clone()
      prefix.anchor.set(code.getKey(), 0, 'element')
      const before = prefix.getTextContent(), source = code.getTextContent(), end = before.length
      const match = trigger(before, editor)
      if (match === null || dismissed.current === `${source}\0${end}`) { setQuery(null); return }
      const start = end - match.replaceableString.length, range = $sourceRange(start, end)
      if (range === null) { setQuery(null); return }
      const dom = createDOMRange(editor, range.anchor.getNode(), range.anchor.offset, range.focus.getNode(), range.focus.offset)
      if (dom === null) { setQuery(null); return }
      setQuery({ text: match.matchingString, source, start, end, rect: dom.getBoundingClientRect() })
    })
  }), [editor, trigger])
  useEffect(() => {
    const move = (offset: number) => (event: KeyboardEvent): boolean => {
      const value = current.current
      if (isComposingKey(event) || value.query === null || value.options.length === 0) return false
      event.preventDefault()
      setSelected((value.selected + offset + value.options.length) % value.options.length)
      return true
    }
    const enter = (event: KeyboardEvent | null): boolean => {
      const value = current.current, item = value.options[value.selected]
      if ((event !== null && isComposingKey(event)) || value.query === null || item === undefined) return false
      event?.preventDefault(); handlers.current.choose(item); return true
    }
    const disposers = [
      editor.registerCommand(KEY_ARROW_DOWN_COMMAND, move(1), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ARROW_UP_COMMAND, move(-1), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ENTER_COMMAND, enter, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_TAB_COMMAND, enter, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ESCAPE_COMMAND, (event) => {
        if (isComposingKey(event) || current.current.query === null) return false
        event.preventDefault(); handlers.current.close(); return true
      }, COMMAND_PRIORITY_HIGH),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, [editor])
  const text = query?.text ?? null
  useEffect(() => {
    if (text === null) { setOptions([]); return }
    let active = true
    setError(null); setOptions([]); setSelected(0)
    void load(text).then((value) => { if (active) setOptions(value.candidates) }, (failure: unknown) => {
      if (active) setError(spaceFailureText(failure, t))
    })
    return () => { active = false }
  }, [load, text, attempt])
  const restore = (active: SourceQuery, insert?: SpaceReferenceCandidate): void => {
    editor.update(() => {
      const source = $getRoot().getFirstChild()?.getTextContent()
      const range = $sourceRange(active.start, active.end)
      if (source !== active.source || range === null) { setError(t('project.mentionChanged')); setBrowsing(null); return }
      $setSelection(range)
      if (insert !== undefined) range.insertText(`[${insert.label.replace(/[\\\[\]]/g, '\\$&').replace(/\s+/g, ' ')}](${insert.url})`)
      setBrowsing(null)
    }, { onUpdate: () => { editor.focus() } })
  }
  return <>
    {query === null || browsing !== null || (options.length === 0 && error === null) ? null : <Menu portal open compact dense
      listClassName={css.slashPopover} anchor={<span />} getAnchorRect={() => query.rect} onClose={close}>
      <div className={css.commands} role="listbox" aria-label={t('reference.section')}>
        {options.map((item, index) => <button key={item.url} type="button" role="option" aria-selected={index === selected}
          className={css.command} onMouseDown={(event) => { event.preventDefault() }}
          onMouseEnter={() => { setSelected(index) }} onClick={() => { choose(item) }}>
          <IconLinkOutlineRegular size={16} /><span className={css.commandLabel}>{item.label}</span>
        </button>)}
        {error === null ? null : <ErrorBar>{error}<Button size="xs" variant="secondary" onClick={() => { setAttempt(value => value + 1) }}>{t('reference.retry')}</Button></ErrorBar>}
      </div>
    </Menu>}
    {browsing === null ? null : <SpaceReferenceBrowser initial={browsing.item} rect={browsing.query.rect} load={load} t={t}
      onClose={() => { restore(browsing.query) }} onInsert={(item) => { restore(browsing.query, item) }} />}
    {query !== null || error === null ? null : <ErrorBar>{error}</ErrorBar>}
  </>
}
