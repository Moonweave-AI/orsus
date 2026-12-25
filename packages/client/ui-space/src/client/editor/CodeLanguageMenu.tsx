/** Each code block exposes its maintained language catalog without moving the document selection. */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { $getNodeByKey, $nodesOfType, SKIP_DOM_SELECTION_TAG, type NodeKey } from 'lexical'
import { $isCodeNode } from '@lexical/code'
import { getCodeLanguageOptions, normalizeCodeLanguage } from '@lexical/code-shiki'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { Button, Input, Menu, MenuItemButton, IconChevronDownOutlineRegular, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from '../SpacePage.tsx'
import { DiagramPreview } from '../SpaceDiagram.tsx'
import { SpaceCodeNode } from './code-node.ts'
import css from '../SpaceDocumentEditor.module.css'

const languages = getCodeLanguageOptions()
const languageNames: ReadonlyMap<string, string> = new Map(languages)
type CodeTarget = { key: NodeKey; language: string; source: string; element: HTMLElement; preview: HTMLElement }

function LanguageMenu({ nodeKey, language, t }: { readonly nodeKey: NodeKey; readonly language: string; readonly t: SpaceTranslate }) {
  const [editor] = useLexicalComposerContext()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const normalized = normalizeCodeLanguage(language)
  const label = normalized === 'text' ? t('block.text') : languageNames.get(normalized) ?? language
  const search = query.trim().toLowerCase()
  const rank = ([id, name]: readonly [string, string]): number => id.toLowerCase() === search || name.toLowerCase() === search ? 0
    : id.toLowerCase().startsWith(search) || name.toLowerCase().startsWith(search) ? 1 : 2
  const options: readonly (readonly [string, string])[] = open ? [['text', t('block.text')], ...languages] : []
  const matching = options.filter(([id, name]) => `${id} ${name}`.toLowerCase().includes(search))
    .sort((left, right) => rank(left) - rank(right))
  const choose = (id: string): void => {
    editor.update(() => {
      const node = $getNodeByKey(nodeKey)
      if ($isCodeNode(node)) node.setLanguage(id)
    }, { tag: SKIP_DOM_SELECTION_TAG })
    setOpen(false)
  }
  return <Menu portal compact dense open={open} listClassName={css.popover}
    onClose={() => { setOpen(false) }}
    anchor={<Button size="sm" variant="ghost" aria-label={t('block.language')}
      aria-haspopup="menu" aria-expanded={open} onMouseDown={(event) => { event.preventDefault() }}
      onClick={() => { setQuery(''); setOpen(value => !value) }}>
      {label || t('block.text')}<IconChevronDownOutlineRegular size={12} />
    </Button>}>
    <Input autoFocus aria-label={t('block.language')} placeholder={t('picker.search')} value={query}
      onChange={(event) => { setQuery(event.currentTarget.value) }} onKeyDown={(event) => {
        if (isComposingKey(event) || event.key !== 'Enter' || matching[0] === undefined) return
        event.preventDefault()
        choose(matching[0][0])
      }} />
    {matching.map(([id, name]) => <MenuItemButton key={id} onSelect={() => { choose(id) }}>{name}</MenuItemButton>)}
  </Menu>
}

/**
 * Mount code language controls in the node's unmanaged leading slot.
 * @param props - localized command labels.
 * @returns one independent language menu for each mounted code block.
 */
export function CodeLanguageMenus({ t, locked }: { readonly t: SpaceTranslate; readonly locked: boolean }) {
  const [editor] = useLexicalComposerContext()
  const [targets, setTargets] = useState<readonly CodeTarget[]>([])
  useEffect(() => editor.registerMutationListener(SpaceCodeNode, () => {
    editor.getEditorState().read(() => {
      const next = $nodesOfType(SpaceCodeNode).flatMap((node) => {
        const element = editor.getElementByKey(node.getKey())?.querySelector<HTMLElement>('[data-space-code-toolbar]')
        const preview = editor.getElementByKey(node.getKey())?.querySelector<HTMLElement>('[data-space-code-preview]')
        const language = node.getLanguage() ?? ''
        return element == null || preview == null ? [] : [{ key: node.getKey(), language,
          source: language === 'mermaid' || language === 'echarts' ? node.getTextContent() : '', element, preview }]
      })
      setTargets(previous => previous.length === next.length && previous.every((target, index) => {
        const current = next.at(index)
        return current !== undefined && target.key === current.key && target.language === current.language
          && target.source === current.source && target.element === current.element && target.preview === current.preview
      })
        ? previous : next)
    })
  }), [editor])
  return targets.flatMap(target => [
    createPortal(locked ? <span>{target.language}</span> : <LanguageMenu nodeKey={target.key} language={target.language} t={t} />,
      target.element, target.key),
    ...(target.language === 'mermaid' || target.language === 'echarts' ? [createPortal(
      <DiagramPreview format={target.language} source={target.source} label={t(`editor.block.${target.language}`)} t={t} />,
      target.preview, `${target.key}:preview`)] : []),
  ])
}
