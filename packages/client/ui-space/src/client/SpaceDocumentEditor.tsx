import { contentReferenceLink, parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'
import { SpaceProjectMentions, type ProjectMentionProps } from './SpaceProjectMentions.tsx'
import { parseProjectLink } from './project.ts'
/** Inline document editing. Lexical owns selection, composition, history, and native clipboard semantics. */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { SpaceCommentAnchors, type SpaceCommentAnchor, type SpaceCommentSelection } from './SpaceCommentAnchors.tsx'
import type { JSX, ReactNode } from 'react'
import {
  $createParagraphNode,
  $addUpdateTag,
  $createTextNode,
  $setSelection,
  $isParagraphNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isElementNode,
  $isTextNode,
  $getNodeByKey,
  $getNearestNodeFromDOMNode,
  getNearestEditorFromDOMNode,
  $copyNode,
  $getState,
  $setState,
  createState,
  DecoratorNode,
  FORMAT_TEXT_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  SKIP_SELECTION_FOCUS_TAG,
  PASTE_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  COMMAND_PRIORITY_HIGH,
  $insertNodes,
} from 'lexical'
import type {
  EditorConfig,
  LexicalEditor,
  LexicalNode,
  NodeKey,
  SerializedLexicalNode,
  ElementNode,
  BaseSelection,
  RangeSelection,
  TextNode,
} from 'lexical'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin, createEmptyHistoryState } from '@lexical/react/LexicalHistoryPlugin'
import type { HistoryState } from '@lexical/react/LexicalHistoryPlugin'
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { CheckListPlugin } from '@lexical/react/LexicalCheckListPlugin'
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin'
import { ClickableLinkPlugin } from '@lexical/react/LexicalClickableLinkPlugin'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
import { TabIndentationPlugin } from '@lexical/react/LexicalTabIndentationPlugin'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { useLexicalEditable } from '@lexical/react/useLexicalEditable'
import { DraggableBlockPlugin_EXPERIMENTAL as DraggableBlockPlugin } from '@lexical/react/LexicalDraggableBlockPlugin'
import {
  LexicalTypeaheadMenuPlugin,
  MenuOption,
  useBasicTypeaheadTriggerMatch,
  SCROLL_TYPEAHEAD_OPTION_INTO_VIEW_COMMAND,
} from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { HeadingNode, QuoteNode, $createHeadingNode, $createQuoteNode, $isHeadingNode, $isQuoteNode } from '@lexical/rich-text'
import {
  ListNode,
  ListItemNode,
  $isListNode,
  $isListItemNode,
  $createListNode,
  $createListItemNode,
  INSERT_UNORDERED_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_CHECK_LIST_COMMAND,
} from '@lexical/list'
import { LinkNode, AutoLinkNode, $isLinkNode, $createLinkNode, TOGGLE_LINK_COMMAND } from '@lexical/link'
import { CodeNode, CodeHighlightNode, $createCodeNode, $isCodeNode } from '@lexical/code'
import { registerCodeHighlighting, getCodeLanguageOptions } from '@lexical/code-shiki'
import { $setBlocksType, $patchStyleText } from '@lexical/selection'
import {
  $generateNodesFromMarkdownString,
  $convertToMarkdownString,
  TRANSFORMERS,
  CHECK_LIST,
  TEXT_FORMAT_TRANSFORMERS,
  TEXT_MATCH_TRANSFORMERS,
} from '@lexical/markdown'
import type { ElementTransformer, TextMatchTransformer, MultilineElementTransformer } from '@lexical/markdown'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { math } from 'micromark-extension-math'
import { mathFromMarkdown } from 'mdast-util-math'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import {
  Button,
  renderTexToReact,
  Input,
  ConflictNotice,
  Menu,
  MenuItemButton,
  Tooltip,
  IconDeliverDocRegular,
  IconEditOutlineRegular,
  IconChecklistOutlineRegular,
  IconCodeOutlineRegular,
  IconLinkOutlineRegular,
  IconPlusOutlineRegular,
  IconEllipsisOutlineRegular,
  IconCopyOutlineRegular,
  IconTrashOutlineRegular,
  IconNewChatOutlineRegular,
  IconBrowseOutlineRegular,
  IconPlayOutlineRegular,
  IconPaperclipOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconRefreshOutlineRegular,
  IconDatabaseOutlineRegular,
  IconDataOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconChevronRightOutlineRegular, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { proseBlock } from '@moonweaveai/orsus-space/types'
import type { SpaceBlock, SpaceDocumentDraft } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceDocumentEditor.module.css'
import { parseMarkdownTable, serializeMarkdownTable } from './markdown-table.ts'
import { CodeLanguageMenus } from './editor/CodeLanguageMenu.tsx'
import { SpaceCodeNode } from './editor/code-node.ts'
import { documentCodeTokenizer } from './editor/code-highlighting.ts'

const blockIdentity = createState('spaceBlockId', { parse: value => (typeof value === 'string' ? value : '') })
type EmbedRenderer = (block: SpaceBlock, onChange: (block: SpaceBlock) => void) => ReactNode
// Editor-owned renderer bindings are weak so disposal never retains a page or its actions.
const renderers = new WeakMap<LexicalEditor, { current: EmbedRenderer; t: SpaceTranslate }>()
type SerializedEmbed = SerializedLexicalNode & { block: SpaceBlock }

class SpaceEmbedNode extends DecoratorNode<JSX.Element> {
  __block: SpaceBlock
  __sourceBlocks: readonly SpaceBlock[] | null
  constructor(block: SpaceBlock, key?: NodeKey, sourceBlocks: readonly SpaceBlock[] | null = null) {
    super(key)
    this.__block = block
    this.__sourceBlocks = sourceBlocks
  }
  static override getType(): string {
    return 'space-embed'
  }
  static override clone(node: SpaceEmbedNode): SpaceEmbedNode {
    return new SpaceEmbedNode(node.__block, node.__key, node.__sourceBlocks)
  }
  static override importJSON(value: SerializedEmbed): SpaceEmbedNode {
    return new SpaceEmbedNode(proseBlock.parse(value.block))
  }
  override exportJSON(): SerializedEmbed {
    return { ...super.exportJSON(), type: 'space-embed', version: 1, block: this.__block }
  }
  override createDOM(): HTMLElement {
    const element = document.createElement('div')
    element.className = css.embed ?? ''
    return element
  }
  override updateDOM(): false {
    return false
  }
  override isInline(): false {
    return false
  }
  override getTextContent(): string {
    return blockText(this.__block)
  }
  override decorate(editor: LexicalEditor, _config: EditorConfig): JSX.Element {
    return (
      <>
        {renderers.get(editor)?.current(this.__block, (block) => {
          editor.update(() => {
            const node = $getNodeByKey(this.__key)
            if (node instanceof SpaceEmbedNode) {
              const writable = node.getWritable()
              writable.__block = block
              writable.__sourceBlocks = null
            }
          }, { tag: SKIP_DOM_SELECTION_TAG })
        })}
      </>
    )
  }
}

type SerializedEquation = SerializedLexicalNode & { equation: string; display: boolean }

/** TeX remains Markdown in page storage; this node only owns its editable presentation. */
class SpaceEquationNode extends DecoratorNode<JSX.Element> {
  __equation: string
  __display: boolean
  constructor(equation: string, display: boolean, key?: NodeKey) {
    super(key)
    this.__equation = equation
    this.__display = display
  }
  static override getType(): string {
    return 'space-equation'
  }
  static override clone(node: SpaceEquationNode): SpaceEquationNode {
    return new SpaceEquationNode(node.__equation, node.__display, node.__key)
  }
  static override importJSON(value: SerializedEquation): SpaceEquationNode {
    if (typeof value.equation !== 'string' || typeof value.display !== 'boolean')
      throw new Error('Invalid equation clipboard data')
    return new SpaceEquationNode(value.equation, value.display)
  }
  override exportJSON(): SerializedEquation {
    return {
      ...super.exportJSON(),
      type: 'space-equation',
      version: 1,
      equation: this.__equation,
      display: this.__display,
    }
  }
  override createDOM(): HTMLElement {
    const element = document.createElement('span')
    element.className = this.__display ? (css.mathDisplay ?? '') : (css.mathInline ?? '')
    return element
  }
  override updateDOM(): false {
    return false
  }
  override isInline(): true {
    return true
  }
  override getTextContent(): string {
    const fence = this.__display ? '$$' : '$'
    return `${fence}${this.__equation}${fence}`
  }
  override decorate(editor: LexicalEditor): JSX.Element {
    const binding = renderers.get(editor)
    if (binding === undefined) throw new Error('Document renderer is not registered')
    return <Equation nodeKey={this.__key} equation={this.__equation} display={this.__display} t={binding.t} />
  }
}

const equationTransformer: TextMatchTransformer = {
  dependencies: [SpaceEquationNode],
  export: node => (node instanceof SpaceEquationNode ? node.getTextContent() : null),
  importRegExp: /(?<![\\$])(?:\$\$((?:\\.|[^$\\])+)\$\$|\$((?:\\.|[^$\n\\])+)\$)/,
  regExp: /(?<![\\$])(?:\$\$((?:\\.|[^$\\])+)\$\$|\$((?:\\.|[^$\n\\])+)\$)$/,
  trigger: '$',
  replace: (node, match) => {
    node.replace(new SpaceEquationNode((match[1] ?? match[2]) as string, match[1] !== undefined))
  },
  type: 'text-match',
}
const equationBlockTransformer: MultilineElementTransformer = {
  type: 'multiline-element', dependencies: [SpaceEmbedNode], regExpStart: /^\$\$\s*$/, regExpEnd: /^\$\$\s*$/,
  replace: (root, _children, _start, end, lines) => {
    /* v8 ignore next -- shortcuts skip transformers with a required closing pattern and imports supply both values. */
    if (end === null || lines === null) return false
    root.append(new SpaceEmbedNode({ id: randomUUID(), type: 'equation', text: lines.join('\n').trim() }))
  },
  export: node => node instanceof SpaceEmbedNode && node.__block.type === 'equation' ? `$$\n${node.__block.text}\n$$` : null,
}
const tableTransformer: MultilineElementTransformer = {
  type: 'multiline-element', dependencies: [SpaceEmbedNode], regExpStart: /\|/, regExpEnd: { regExp: /^\s*$/, optional: true },
  handleImportAfterStartMatch: ({ lines, startLineIndex, rootNode }) => {
    const source = lines.slice(startLineIndex).join('\n')
    const table = parseMarkdownTable(source)
    if (table === null) return null
    rootNode.append(new SpaceEmbedNode({ id: randomUUID(), type: 'table', rows: table.rows }))
    return [true, startLineIndex + table.endLine - 1]
  },
  replace: () => false,
  export: (node) => {
    if (!(node instanceof SpaceEmbedNode) || node.__block.type !== 'table') return null
    return serializeMarkdownTable(node.__block.rows)
  },
}
const dividerTransformer: ElementTransformer = {
  type: 'element', dependencies: [SpaceEmbedNode], regExp: /^(?:---|\*\*\*|___)\s?$/,
  replace: (parent, _children, _match, importing) => {
    const divider = new SpaceEmbedNode({ id: $getState(parent, blockIdentity) || randomUUID(), type: 'divider' })
    parent.replace(divider)
    if (!importing) {
      const following = $createParagraphNode()
      divider.insertAfter(following)
      following.select()
    }
  },
  export: node => node instanceof SpaceEmbedNode && node.__block.type === 'divider' ? '---' : null,
}
const transformers = [equationBlockTransformer, tableTransformer, dividerTransformer, CHECK_LIST, equationTransformer, ...TRANSFORMERS]
const inlineTransformers = [equationTransformer, ...TEXT_FORMAT_TRANSFORMERS, ...TEXT_MATCH_TRANSFORMERS]

function Equation({
  nodeKey,
  equation,
  display,
  t,
}: {
  readonly nodeKey: NodeKey
  readonly equation: string
  readonly display: boolean
  readonly t: SpaceTranslate
}) {
  const [editor] = useLexicalComposerContext()
  const editable = useLexicalEditable()
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) return
    input.current?.focus()
    input.current?.select()
  }, [editing])
  const close = (): void => {
    setEditing(false)
    editor.update(() => {
      $getNodeByKey(nodeKey)?.selectNext()
    })
  }
  return (
    <span className={css.math}>
      <button
        type="button"
        className={css.mathPreview}
        aria-label={t('slash.formula')}
        disabled={!editable}
        onClick={() => {
          setEditing(true)
        }}
      >
        {renderTexToReact(equation, display)}
      </button>
      {editing && editable ? (
        <span className={css.mathEdit}>
          <textarea
            ref={input}
            rows={display ? 4 : 1}
            aria-label={t('slash.formula')}
            value={equation}
            spellCheck={false}
            onChange={(event) => {
              const text = event.currentTarget.value
              editor.update(
                () => {
                  const node = $getNodeByKey(nodeKey)
                  if (node instanceof SpaceEquationNode) node.getWritable().__equation = text
                },
                { tag: ['history-push', SKIP_DOM_SELECTION_TAG] },
              )
            }}
            onBlur={() => {
              setEditing(false)
            }}
            onKeyDown={(event) => {
              if (isComposingKey(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return
              if (display && event.key === 'Enter' && !event.metaKey && !event.ctrlKey) return
              event.preventDefault()
              event.stopPropagation()
              close()
            }}
          />
        </span>
      ) : null}
    </span>
  )
}

function blockText(block: SpaceBlock): string {
  if ('text' in block) return block.text
  switch (block.type) {
    case 'columns':
      return `${block.left}\n\n${block.right}`
    case 'table':
      return block.rows.map(row => row.join('\t')).join('\n')
    case 'image':
    case 'file':
    case 'bookmark':
      return `[${block.title}](${block.uri})`
    case 'video':
      return block.uri
    case 'reference':
      return `[[${block.pageId}]]`
    case 'synced':
      return `[[${block.sourcePageId}#${block.blockId}]]`
    case 'agentEmbed':
      return `[[${block.agentId}]]`
    case 'button':
      return block.label
    case 'linkedContent':
      return `[${block.label}](${block.url})`
    case 'diagram':
      return `\`\`\`${block.format}\n${block.source}\n\`\`\``
    case 'divider':
      return '---'
    case 'databaseView':
      return `[[${block.databasePageId}]]`
  }
}

function $blockId(identity: ReadonlyMap<string, string>, node: LexicalNode): string {
  return identity.get(node.getKey()) ?? $getState(node, blockIdentity)
}

/** Collect inline Markdown in one root pass; selection exports inspect every root child. */
function $inlineMarkdown(): ReadonlyMap<NodeKey, string> {
  const inline = new Map<NodeKey, string>()
  const capture: ElementTransformer = {
    // Export-only transformer: the Markdown exporter never calls `replace`, which the type requires.
    type: 'element', dependencies: [], regExp: /$^/,
    /* v8 ignore next */
    replace: () => false,
    export: (node, children) => {
      const visit = (element: LexicalNode): void => {
        if ($isListNode(element)) element.getChildren().forEach(visit)
        else if ($isElementNode(element)) {
          inline.set(element.getKey(), children(element))
          element.getChildren().filter($isListNode).forEach(visit)
        }
      }
      visit(node)
      return ''
    },
  }
  const omitNestedLists: TextMatchTransformer = {
    // Export-only transformer: the Markdown exporter never calls `replace`, which the type requires.
    type: 'text-match', dependencies: [ListNode], regExp: /$^/,
    /* v8 ignore next */
    replace: () => {},
    export: node => $isListNode(node) ? '' : null,
  }
  $convertToMarkdownString([capture, omitNestedLists, ...inlineTransformers], undefined, true)
  return inline
}

const textColors = {
  default: 'var(--dsw-alias-label-primary)',
  muted: 'var(--dsw-alias-label-secondary)',
  brown: 'color-mix(in srgb, var(--dsw-static-amber-600) 65%, var(--dsw-alias-label-primary))',
  orange: 'var(--shiki-token-parameter)',
  yellow: 'var(--dsw-alias-state-warn-primary)',
  green: 'var(--dsw-alias-state-success-primary)',
  blue: 'var(--shiki-token-constant)',
  accent: 'var(--dsw-alias-brand-accent)',
  pink: 'var(--shiki-token-keyword)',
  red: 'var(--dsw-alias-state-error-primary)',
} as const
type TextColor = keyof typeof textColors
type TextStyle = { start: number; end: number; color?: TextColor | undefined; backgroundColor?: TextColor | undefined }
const colorNames = Object.keys(textColors) as TextColor[]
const backgroundColor = (color: TextColor): string => color === 'default'
  ? 'transparent' : `color-mix(in srgb, ${textColors[color]} 16%, transparent)`
function $readTextStyles(node: LexicalNode): { textStyles?: TextStyle[] } {
  const styles: TextStyle[] = []
  let offset = 0
  const visit = (child: LexicalNode): void => {
    if ($isListNode(child)) return
    if ($isElementNode(child)) { child.getChildren().forEach(visit); return }
    if ($isTextNode(child)) {
      const declarations = new Map(child.getStyle().split(';').map((declaration) => {
        const colon = declaration.indexOf(':')
        return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()]
      }))
      const color = colorNames.find(key => declarations.get('color') === textColors[key])
      const background = colorNames.find(key => declarations.get('background-color') === backgroundColor(key))
      if (color !== undefined || background !== undefined) styles.push({
        start: offset, end: offset + child.getTextContentSize(),
        ...(color === undefined ? {} : { color }),
        ...(background === undefined ? {} : { backgroundColor: background }),
      })
    }
    offset += child.getTextContentSize()
  }
  visit(node)
  return styles.length === 0 ? {} : { textStyles: styles }
}
function $applyTextStyles(node: LexicalNode, styles: readonly TextStyle[]): void {
  let offset = 0
  const visit = (child: LexicalNode): void => {
    if ($isListNode(child)) return
    if ($isElementNode(child)) { child.getChildren().forEach(visit); return }
    const end = offset + child.getTextContentSize()
    if ($isTextNode(child)) {
      const points = new Set<number>()
      for (const style of styles) for (const point of [style.start, style.end]) {
        if (point > offset && point < end) points.add(point - offset)
      }
      const parts = child.splitText(...[...points].sort((a, b) => a - b))
      let start = offset
      for (const part of parts) {
        const covering = styles.filter(item => item.start <= start && item.end > start)
        const foreground = covering.findLast(item => item.color !== undefined)?.color
        const background = covering.findLast(item => item.backgroundColor !== undefined)?.backgroundColor
        part.setStyle([
          ...(foreground === undefined ? [] : [`color: ${textColors[foreground]};`]),
          ...(background === undefined ? [] : [`background-color: ${backgroundColor(background)};`]),
        ].join(' '))
        start += part.getTextContentSize()
      }
    }
    offset = end
  }
  visit(node)
}

function ColorPalette({ t, onSelect }: {
  readonly t: SpaceTranslate
  readonly onSelect: (property: 'color' | 'background-color', color: TextColor) => void
}) {
  return <div className={css.colorPalette} onMouseDown={(event) => { event.preventDefault() }}>
    {(['color', 'background-color'] as const).map(property => <div key={property}>
      <div className={css.paletteLabel}>{t(property === 'color' ? 'editor.color.foreground' : 'editor.color.background')}</div>
      <div className={css.paletteGrid}>{colorNames.map((color) => {
        const label = `${t(property === 'color' ? 'editor.color.foreground' : 'editor.color.background')}: ${t(`editor.color.${color}`)}`
        return <Tooltip key={color} label={label}><Button size="sm" variant="ghost" aria-label={label}
          onClick={() => { onSelect(property, color) }}>
          <span className={css.colorSwatch} style={{
            color: property === 'color' ? textColors[color] : textColors.default,
            backgroundColor: property === 'color' ? undefined : backgroundColor(color),
          }} aria-hidden><IconEditOutlineRegular size={16} /></span>
        </Button></Tooltip>
      })}</div>
    </div>)}
  </div>
}

function $readDocument(identity: Map<string, string>): { text: string; blocks: SpaceBlock[] } {
  const inline = $inlineMarkdown()
  const blocks: SpaceBlock[] = []
  const used = new Set<string>()
  /* v8 ignore next -- the capture transformer exports every root element, so each key has text. */
  const inlineText = (node: LexicalNode): string => inline.get(node.getKey()) ?? ''
  const idFor = (node: LexicalNode): string => {
    let id = $blockId(identity, node)
    if (!id || used.has(id)) id = randomUUID()
    identity.set(node.getKey(), id)
    used.add(id)
    return id
  }
  const visit = (node: LexicalNode): void => {
    if ($isListNode(node)) {
      node.getChildren().forEach(visit)
      return
    }
    const id = idFor(node)
    if (node instanceof SpaceEmbedNode) {
      const originals = node.__sourceBlocks
      if (originals !== null && originals[0]?.id === id) {
        blocks.push(...originals)
        for (const original of originals) used.add(original.id)
      } else blocks.push({ ...node.__block, id })
      return
    }
    if ($isListItemNode(node)) {
      const parent = node.getParent()
      const text = inlineText(node)
      if (node.getChildren().some(child => !$isListNode(child))) {
        blocks.push(
          $isListNode(parent) && parent.getListType() === 'check'
            ? { id, type: 'todo', text, ...$readTextStyles(node), checked: node.getChecked() === true, indent: node.getIndent() }
            : {
              id,
              type: 'list',
              ...$readTextStyles(node),
              text,
              ordered: $isListNode(parent) && parent.getListType() === 'number',
              indent: node.getIndent(),
            },
        )
      }
      node.getChildren().filter($isListNode).forEach(visit)
    } else if ($isHeadingNode(node)) {
      const tag = node.getTag()
      const text = inlineText(node)
      if (tag === 'h1' || tag === 'h2' || tag === 'h3')
        blocks.push({ id, type: 'heading', ...$readTextStyles(node), level: tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3, text })
      // Other heading levels retain Markdown in the existing paragraph storage kind.
      else blocks.push({ id, type: 'paragraph', ...$readTextStyles(node), text: `${'#'.repeat(Number(tag.slice(1)))} ${text}` })
    } else if ($isCodeNode(node))
      blocks.push({ id, type: 'code', text: node.getTextContent(), language: node.getLanguage() ?? null })
    else if ($isQuoteNode(node)) blocks.push({ id, type: 'quote', ...$readTextStyles(node), text: inlineText(node) })
    else blocks.push({ id, type: 'paragraph', ...$readTextStyles(node), text: inlineText(node) })
  }
  $getRoot().getChildren().forEach(visit)
  return { text: $convertToMarkdownString(transformers, undefined, false), blocks }
}

/** Parse complete structures without combining blocks that own formatting or discussion coordinates. */
function displayBlocks(blocks: readonly SpaceBlock[], protectedIds: ReadonlySet<string>,
  sources: WeakMap<SpaceBlock, readonly SpaceBlock[]>): readonly SpaceBlock[] {
  const output: SpaceBlock[] = []
  const plain = (block: SpaceBlock): block is Extract<SpaceBlock, { type: 'paragraph' }> =>
    block.type === 'paragraph' && (block.textStyles?.length ?? 0) === 0 && !protectedIds.has(block.id)
  for (let index = 0; index < blocks.length; index++) {
    const first = blocks[index] as SpaceBlock
    if (!plain(first)) { output.push(first); continue }
    const isMath = first.text.trimStart().startsWith('$$')
    if (!isMath && !first.text.includes('|')) { output.push(first); continue }
    const candidates: Extract<SpaceBlock, { type: 'paragraph' }>[] = []
    for (const block of blocks.slice(index)) {
      if (block.type !== 'paragraph' || (!isMath && !block.text.includes('|'))) break
      candidates.push(block)
    }
    let source = candidates.map(block => block.text).join('\n')
    let consumed = 0
    let aggregate: SpaceBlock | undefined
    if (isMath) {
      // Flow-math parsers permit an omitted closing fence; imports require an explicit matching pair.
      const trimmed = source.trimStart()
      const closing = trimmed.indexOf('$$', 2)
      if (closing >= 2 && (closing === 2 || trimmed[closing - 1] !== '\\')) {
        const prefix = source.slice(0, source.length - trimmed.length + closing + 2)
        let end = 0
        consumed = candidates.findIndex((block) => { end += block.text.length + 1; return end - 1 >= prefix.length }) + 1
        source = candidates.slice(0, consumed).map(block => block.text).join('\n').trim()
        if (source.endsWith('$$') && source.indexOf('$$', 2) === source.length - 2) {
          const parsed = fromMarkdown(`$$\n${source.slice(2, -2).trim()}\n$$`, {
            extensions: [math()], mdastExtensions: [mathFromMarkdown()],
          }).children
          /* v8 ignore else -- the normalized source holds one closed fence, which always parses as one math node. */
          if (parsed.length === 1 && parsed[0]?.type === 'math')
            aggregate = { id: first.id, type: 'equation', text: parsed[0].value }
        }
      }
    } else {
      const table = parseMarkdownTable(source)
      if (table !== null) {
        let end = 0
        consumed = candidates.findIndex((block) => {
          end += block.text.length + 1
          return end - 1 >= table.endOffset
        }) + 1
        // A parser range must end at a stored block edge, never inside another paragraph.
        if (end - 1 === table.endOffset) aggregate = { id: first.id, type: 'table', rows: table.rows }
      }
    }
    if (aggregate === undefined || consumed === 0 || candidates.slice(0, consumed).some(block => !plain(block))) output.push(first)
    else {
      sources.set(aggregate, candidates.slice(0, consumed))
      output.push(aggregate)
      index += consumed - 1
    }
  }
  return output
}

function protectedBlockIds(props: Pick<SpaceDocumentEditorProps, 'commentAnchors' | 'colors'>): ReadonlySet<string> {
  return new Set([...props.colors.map(color => color.blockId), ...(props.commentAnchors ?? []).flatMap(comment =>
    comment.selection?.ranges.map(range => range.blockId) ?? (comment.anchorUnit === 'block' ? [comment.anchor] : []))])
}

function linkedContentURL(url: string): string | null {
  if (parseContentReferenceLink(url) !== null) return url
  const project = parseProjectLink(url)
  return project === null ? null : contentReferenceLink({ type: 'project', spaceId: project.spaceId,
    mountId: project.mountId, path: project.path, kind: project.kind ?? (project.path === '' ? 'directory' : 'file') })
}

function $loadDocument(text: string, blocks: readonly SpaceBlock[], protectedIds: ReadonlySet<string>, textOnly = false): void {
  const root = $getRoot()
  root.clear()
  const sources = new WeakMap<SpaceBlock, readonly SpaceBlock[]>()
  if (blocks.length === 0) root.append(...$generateNodesFromMarkdownString(text, transformers, false))
  else
    for (const block of displayBlocks(blocks, protectedIds, sources)) {
      let node: LexicalNode
      switch (block.type) {
        case 'paragraph':
        case 'heading':
        case 'quote':
        case 'code':
        case 'list':
        case 'todo': {
          if (block.type === 'list' || block.type === 'todo') {
            const kind = block.type === 'todo' ? 'check' : block.ordered ? 'number' : 'bullet'
            const tail = root.getLastChild()
            const list = $isListNode(tail) && tail.getListType() === kind ? tail : $createListNode(kind)
            if (list !== tail) root.append(list)
            const item = $createListItemNode(block.type === 'todo' ? block.checked : undefined)
            const parsed = $generateNodesFromMarkdownString(block.text, inlineTransformers, true)
            /* v8 ignore next -- inline markdown import yields only paragraph fragments. */
            for (const fragment of parsed) if ($isElementNode(fragment)) item.append(...fragment.getChildren())
            list.append(item)
            item.setIndent(block.indent ?? 0)
            node = item
          } else {
            const prefix = block.type === 'heading' ? `${'#'.repeat(block.level)} ` : ''
            // A quote is stored without its Markdown marker; the importer reads the marker back into a quote node.
            const markdown = block.type === 'quote' ? block.text.split('\n').map(line => line === '' ? '>' : `> ${line}`).join('\n')
              : prefix + block.text
            if (block.type === 'code') {
              const code = $createCodeNode(block.language ?? undefined)
              node = code
              code.append($createTextNode(block.text))
            } else {
              const parsed = $generateNodesFromMarkdownString(markdown, transformers, false)
              // A stored paragraph may contain a multiline Markdown import. Keep every generated block.
              root.append(...parsed.slice(0, -1))
              // A Markdown import always yields at least one node.
              node = parsed[parsed.length - 1] as LexicalNode
            }
            root.append(node)
          }
          break
        }
        default:
          node = new SpaceEmbedNode(block, undefined, sources.get(block) ?? null)
          root.append(node)
      }
      if ('textStyles' in block && block.textStyles !== undefined) $applyTextStyles(node, block.textStyles)
      $setState(node, blockIdentity, block.id)
    }
  if (!textOnly) for (const node of root.getChildren()) {
    if (!$isParagraphNode(node)) continue
    const children = node.getChildren().filter(child => !$isTextNode(child) || child.getTextContent().trim() !== '')
    const link = children[0]
    if (children.length !== 1 || !$isLinkNode(link)) continue
    const url = linkedContentURL(link.getURL())
    if (url === null) continue
    const id = $getState(node, blockIdentity) || randomUUID()
    const reference = new SpaceEmbedNode({ id, type: 'linkedContent', url,
      label: link.getTextContent().replace(/^@/, ''), display: 'reference', width: 'full' })
    $setState(reference, blockIdentity, id)
    node.replace(reference)
  }
  /* v8 ignore next -- an empty block list already appends a paragraph above. */
  if (root.getChildrenSize() === 0) root.append($createParagraphNode())
}

/** Props retain the loaded revision while writes are serialized by the owning space actions. */
export interface SpaceDocumentEditorProps extends ProjectMentionProps {
  readonly reference?: Extract<SpaceContentReference, { type: 'page' }> | undefined
  readonly pageId: string
  readonly revisionId: string
  readonly text: string
  readonly blocks: readonly SpaceBlock[]
  readonly locked: boolean
  readonly draft: SpaceDocumentDraft | undefined
  readonly t: SpaceTranslate
  readonly renderEmbed: EmbedRenderer
  readonly onChange: (text: string, blocks: readonly SpaceBlock[], baseRevisionId: string) => void
  readonly onRetry: () => void
  readonly onDiscard: () => Promise<void>
  readonly onComment: (text: string, blockId: string, selection?: SpaceCommentSelection) => void
  readonly commentAnchors?: readonly SpaceCommentAnchor[] | undefined
  readonly activeCommentId?: string | null | undefined
  readonly pendingCommentSelection?: SpaceCommentSelection | null | undefined
  readonly onOpenComment?: ((id: string) => void) | undefined
  readonly colors: readonly { blockId: string; color: string; backgroundColor?: string | undefined }[]
  readonly onColor: (blockId: string, color: string, backgroundColor?: string) => void
  readonly onCreatePage?: ((kind: 'page' | 'database', title: string, requestId: string) => Promise<string | null>) | undefined
  readonly resources?: Readonly<Record<string, string>> | undefined
  readonly onUpload?: ((file: File) => Promise<{ uri: string; title: string; mediaType: string } | null>) | undefined
  readonly onRewrite?: ((selection: { text: string; start: number; end: number; blockId: string; unit: 'block'; ranges?: readonly { blockId: string; start: number; end: number }[] }) => void) | undefined
  readonly embeddedLabel?: string | undefined
  readonly textOnly?: boolean | undefined
}

/**
 * Render a single continuously editable document; content updates never replace its active editor.
 * @param props - loaded content, page-scoped persistence, and embed rendering.
 * @returns the document, contextual commands, and draft recovery controls.
 */
export function SpaceDocumentEditor(props: SpaceDocumentEditorProps) {
  const [reset, setReset] = useState(0)
  const [discardFailed, setDiscardFailed] = useState(false)
  const failed = props.draft?.status === 'error'
  const changed = failed && props.draft.baseRevisionId !== props.revisionId
  const discard = (): void => {
    setDiscardFailed(false)
    void props.onDiscard().then(() => {
      setReset(value => value + 1)
    }, () => { setDiscardFailed(true) })
  }
  return (
    <>
      <DocumentSession key={`${props.pageId}:${reset}`} {...props} />
      {props.embeddedLabel === undefined ? <div className={css.status} role="status">
        {props.draft?.status === 'saving' ? props.t('editor.saving') : null}
        {props.draft?.status === 'confirmation' ? props.t('editor.confirmation') : null}
        {changed ? <ConflictNotice title={props.t('space.documentConflict')}
          body={props.draft.error ?? props.t('space.actionError')}
          reloadLabel={props.t('editor.restoreServer')} keepLabel={props.t('editor.retry')}
          onReload={discard} onKeepMine={props.onRetry} /> : failed ? <>
          <span>{props.draft.error ?? props.t('space.actionError')}</span>
          <Button size="sm" variant="ghost" onClick={props.onRetry}>{props.t('editor.retry')}</Button>
          <Button size="sm" variant="ghost" onClick={discard}>{props.t('editor.restoreServer')}</Button>
        </> : null}
        {discardFailed && <span role="alert">{props.t('space.actionError')}</span>}
      </div> : null}
    </>
  )
}

// Text is a projection when blocks exist; host and editor markdown spacing can differ.
function documentSignature(value: { text: string; blocks: readonly SpaceBlock[] }): string {
  return JSON.stringify(value.blocks.length === 0 ? value.text : value.blocks, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)))
      : item,
  )
}

function DocumentSession(props: SpaceDocumentEditorProps) {
  const [error, setError] = useState<string | null>(null)
  const [identity] = useState(() => new Map<string, string>())
  const [history] = useState(createEmptyHistoryState)
  const [renderer] = useState(() => ({ current: props.renderEmbed, t: props.t }))
  renderer.current = props.renderEmbed
  renderer.t = props.t
  const [loaded] = useState(() => ({
    base: props.draft?.baseRevisionId ?? props.revisionId,
    signature: '',
    baseSignature: '',
  }))
  return (
    <LexicalComposer
      initialConfig={{
        namespace: `space:${props.pageId}`,
        editable: !props.locked,
        nodes: [
          HeadingNode,
          QuoteNode,
          ListNode,
          ListItemNode,
          LinkNode,
          AutoLinkNode,
          SpaceCodeNode,
          { replace: CodeNode, with: (node: CodeNode) => new SpaceCodeNode(node.getLanguage()), withKlass: SpaceCodeNode },
          CodeHighlightNode,
          SpaceEmbedNode,
          SpaceEquationNode,
        ],
        theme: {
          paragraph: css.paragraph ?? '',
          heading: { h1: css.h1 ?? '', h2: css.h2 ?? '', h3: css.h3 ?? '', h4: css.h4 ?? '', h5: css.h5 ?? '', h6: css.h6 ?? '' },
          quote: css.quote ?? '',
          code: css.code ?? '',
          codeHighlight: { comment: css.codeComment ?? '', keyword: css.codeKeyword ?? '', string: css.codeString ?? '', number: css.codeConstant ?? '', function: css.codeFunction ?? '', operator: css.codeKeyword ?? '' },
          list: {
            ul: css.list ?? '',
            ol: css.list ?? '',
            listitem: css.listItem ?? '',
            listitemChecked: css.checked ?? '',
            listitemUnchecked: css.unchecked ?? '',
            nested: { listitem: css.nested ?? '' },
          },
          text: {
            bold: css.bold ?? '',
            italic: css.italic ?? '',
            strikethrough: css.strike ?? '',
            code: css.inlineCode ?? '',
            underline: css.underline ?? '',
          },
          link: css.link ?? '',
        },
        editorState: (editor) => {
          renderers.set(editor, renderer)
          $loadDocument(props.draft?.text ?? props.text, props.draft?.blocks ?? props.blocks, protectedBlockIds(props), props.textOnly)
          loaded.signature = props.textOnly ? JSON.stringify($readDocument(identity).text) : documentSignature($readDocument(identity))
          loaded.baseSignature =
            props.draft === undefined
              ? loaded.signature
              : documentSignature({ text: props.text, blocks: props.blocks })
        },
        onError: (caught) => {
          setError(caught.message)
        },
      }}
    >
      <SpaceProjectMentions projectReferences={props.projectReferences} projectDirectories={props.projectDirectories}
        onBrowseProject={props.onBrowseProject} onOpenProject={props.onOpenProject}
        loadContentReferences={props.loadContentReferences} onOpenReference={props.onOpenReference} t={props.t}
        onInsertReference={props.textOnly ? undefined : (url, label) => {
          const target = linkedContentURL(url)
          /* v8 ignore next -- the typeahead offers only references that parse as linked content. */
          if (target === null) throw new Error(props.t('reference.invalid'))
          $insertNodes([new SpaceEmbedNode({ id: randomUUID(), type: 'linkedContent', url: target, label,
            display: 'reference', width: 'full' }), $createParagraphNode()])
        }} />
      <DocumentSyncPlugin {...props} loaded={loaded} identity={identity} history={history} />
      <EditorSurface
        t={props.t}
        locked={props.locked}
        onComment={props.onComment}
        renderEmbed={props.renderEmbed}
        identity={identity}
        onColor={props.onColor}
        colors={props.colors}
        onCreatePage={props.onCreatePage}
        embeddedLabel={props.embeddedLabel}
        textOnly={props.textOnly}
        onRewrite={props.onRewrite}
        reference={props.reference}
      />
      <BlockColors colors={props.colors} identity={identity} />
      {props.commentAnchors !== undefined && props.onOpenComment !== undefined ? <SpaceCommentAnchors
        comments={props.commentAnchors} activeId={props.activeCommentId ?? null}
        pending={props.pendingCommentSelection ?? null} identity={identity} onOpen={props.onOpenComment} /> : null}
      {!props.textOnly ? <MediaPastePlugin onUpload={props.onUpload} t={props.t} /> : null}
      <MarkdownPastePlugin />
      <CodeHighlightPlugin />
      <CodeLanguageMenus t={props.t} locked={props.locked} />
      <HistoryPlugin externalHistoryState={history} />
      <ListPlugin />
      <CheckListPlugin />
      <TabIndentationPlugin />
      <LinkPlugin />
      <ClickableLinkPlugin newTab disabled={!props.locked} />
      <MarkdownShortcutPlugin transformers={transformers} />
      {!props.textOnly ? <DividerShortcutPlugin identity={identity} /> : null}
      <OnChangePlugin
        ignoreSelectionChange
        ignoreHistoryMergeTagChange={false}
        onChange={(state, _editor, tags) => {
          if (tags.has('space-load')) return
          state.read(() => {
            const next = $readDocument(identity)
            const signature = props.textOnly ? JSON.stringify(next.text) : documentSignature(next)
            if (signature === loaded.signature) return
            loaded.signature = signature
            if (!props.locked) props.onChange(next.text, next.blocks, loaded.base)
          })
        }}
      />
      {error === null ? null : <p role="alert">{error}</p>}
    </LexicalComposer>
  )
}

function BlockColors({
  colors,
  identity,
}: {
  readonly colors: SpaceDocumentEditorProps['colors']
  readonly identity: Map<string, string>
}) {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    const apply = (): void => {
      editor.getEditorState().read(() => {
        const visit = (node: LexicalNode): void => {
          const id = $blockId(identity, node)
          const element = editor.getElementByKey(node.getKey())
          if (element !== null) {
            const style = colors.find(item => item.blockId === id)
            element.style.color = style?.color ?? ''
            element.style.backgroundColor = style?.backgroundColor ?? ''
          }
          if ($isListNode(node) || $isListItemNode(node)) node.getChildren().forEach(visit)
        }
        $getRoot().getChildren().forEach(visit)
      })
    }
    apply()
    return editor.registerUpdateListener(apply)
  }, [editor, colors, identity])
  return null
}

/** Synchronize the imperative editor lifecycle; dirty content remains owned by the draft queue. */
function DocumentSyncPlugin({
  locked,
  renderEmbed,
  draft,
  revisionId,
  text,
  blocks,
  loaded,
  identity,
  history,
  textOnly,
  commentAnchors,
  colors,
}: SpaceDocumentEditorProps & {
  readonly loaded: { base: string; signature: string; baseSignature: string }
  readonly identity: Map<string, string>
  readonly history: HistoryState
}) {
  const [editor] = useLexicalComposerContext()
  // Reference titles and synced source blocks can change without changing this document.
  useEffect(() => {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren()) if (node instanceof SpaceEmbedNode) node.markDirty()
      },
      // Native selection restoration must not move focus out of another editor or a portaled field.
      { tag: ['history-merge', editorSelectionTag(editor)] },
    )
  }, [editor, renderEmbed])
  useEffect(() => {
    editor.setEditable(!locked)
    history.current ??= { editor, editorState: editor.getEditorState() }
    if (draft !== undefined || revisionId === loaded.base) return
    const incoming = textOnly ? JSON.stringify(text) : documentSignature({ text, blocks })
    // Clearing a saved draft can expose an older already-published snapshot before refresh finishes.
    // A local edit remains authoritative until the host acknowledges that exact content.
    if (loaded.signature !== loaded.baseSignature && incoming !== loaded.signature) return
    if (incoming !== loaded.signature) {
      editor.update(
        () => {
          identity.clear()
          $loadDocument(text, blocks, protectedBlockIds({ commentAnchors, colors }), textOnly)
          loaded.signature = textOnly ? JSON.stringify($readDocument(identity).text) : documentSignature($readDocument(identity))
        },
        { tag: 'space-load', discrete: true },
      )
      history.undoStack.length = 0
      history.redoStack.length = 0
      history.current = { editor, editorState: editor.getEditorState() }
    }
    loaded.base = revisionId
    loaded.baseSignature = loaded.signature
  }, [editor, locked, draft, revisionId, text, blocks, loaded, identity, history, commentAnchors, colors])
  return null
}

function editorSelectionTag(editor: LexicalEditor): string {
  const active = editor.getRootElement()?.ownerDocument.activeElement
  return active !== undefined && active !== null && getNearestEditorFromDOMNode(active) !== editor
    ? SKIP_DOM_SELECTION_TAG : SKIP_SELECTION_FOCUS_TAG
}

/** Clone of the current Lexical selection, or null when the editor has none. */
function $cloneSelection(): BaseSelection | null {
  return $getSelection()?.clone() ?? null
}

/** Bounding box of the editor root, used to anchor menus that have no selection to follow. */
function rootRect(editor: LexicalEditor): DOMRect | null {
  /* v8 ignore next -- a mounted editor always has a root element. */
  return editor.getRootElement()?.getBoundingClientRect() ?? null
}

/** Bounding box of the native selection, or of the editor root when the page has no selection. */
function selectionRect(editor: LexicalEditor): DOMRect | null {
  const range = window.getSelection()
  if (range !== null && range.rangeCount > 0) return range.getRangeAt(0).getBoundingClientRect()
  return rootRect(editor)
}

function selectedBlockRanges(selection: import('lexical').RangeSelection, identity: Map<string, string>): {
  blockId: string
  start: number
  end: number
}[] {
  const startPoint = selection.isBackward() ? selection.focus : selection.anchor
  const endPoint = selection.isBackward() ? selection.anchor : selection.focus
  const selected = new Set(selection.getNodes().map(node => node.getKey()))
  const ranges: { blockId: string; start: number; end: number }[] = []
  const visitBlock = (block: LexicalNode): void => {
    if ($isListNode(block)) { block.getChildren().forEach(visitBlock); return }
    if (block instanceof SpaceEmbedNode && !('text' in block.__block)) return
    let offset = 0, start = Infinity, end = 0
    const visit = (node: LexicalNode): void => {
      if ($isListNode(node)) return
      if ($isElementNode(node)) { node.getChildren().forEach(visit); return }
      const size = node.getTextContentSize()
      if (selected.has(node.getKey())) {
        const from = node.getKey() === startPoint.key ? startPoint.offset : 0
        const to = node.getKey() === endPoint.key ? endPoint.offset : size
        if (to > from) { start = Math.min(start, offset + from); end = Math.max(end, offset + to) }
      }
      offset += size
    }
    visit(block)
    const blockId = $blockId(identity, block)
    if (end > start && blockId !== '') ranges.push({ blockId, start, end })
    if ($isListItemNode(block)) block.getChildren().filter($isListNode).forEach(visitBlock)
  }
  $getRoot().getChildren().forEach(visitBlock)
  return ranges
}

function EditorSurface({
  t,
  locked,
  onComment,
  renderEmbed,
  identity,
  onColor,
  colors,
  onCreatePage,
  embeddedLabel,
  textOnly,
  onRewrite,
  reference,
}: Pick<SpaceDocumentEditorProps, 't' | 'locked' | 'onComment' | 'renderEmbed' | 'onColor' | 'colors' | 'onCreatePage' | 'embeddedLabel' | 'textOnly' | 'onRewrite' | 'reference'> & {
  readonly identity: Map<string, string>
}) {
  const [editor] = useLexicalComposerContext()
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)
  const [selectionRect, setSelectionRect] = useState<DOMRect | null>(null)
  const [referenceResult, setReferenceResult] = useState<'copied' | 'copyFailed' | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [linkSelection, setLinkSelection] = useState<BaseSelection | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const targetLineRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState<HTMLElement | null>(null)
  const [blockMenu, setBlockMenu] = useState(false)
  const [detailMenu, setDetailMenu] = useState<'color' | 'language' | null>(null)
  const [languageQuery, setLanguageQuery] = useState('')
  const blockAnchor = useRef<DOMRect | null>(null)
  const [commandRect, setCommandRect] = useState<DOMRect | 'document-end' | null>(null)
  const canAppend = !locked && !textOnly && embeddedLabel === undefined
  const isOnMenu = useCallback((element: HTMLElement): boolean =>
    blockMenu || detailMenu !== null || commandRect !== null || Boolean(menuRef.current?.contains(element)),
  [blockMenu, commandRect, detailMenu])
  const onElementChanged = useCallback((element: HTMLElement | null): void => {
    if (element !== null) setHovered(element)
  }, [])
  const updateSelection = (): void => {
    const selection = window.getSelection()
    const root = editor.getRootElement()
    setSelectionRect(
      selection !== null &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        root?.contains(selection.anchorNode) && selection.anchorNode !== null &&
        getNearestEditorFromDOMNode(selection.anchorNode) === editor
        ? selection.getRangeAt(0).getBoundingClientRect()
        : null,
    )
  }
  useEffect(() => editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
    if (embeddedLabel !== undefined || isComposingKey(event) || !(event.metaKey || event.ctrlKey)
      || !event.shiftKey || event.key.toLowerCase() !== 'm') return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return false
    const ranges = selectedBlockRanges(selection, identity)
    const first = ranges[0]
    if (first === undefined) return false
    event.preventDefault()
    onComment(selection.getTextContent(), first.blockId, { quote: selection.getTextContent(), ranges })
    setSelectionRect(null)
    return true
  }, COMMAND_PRIORITY_HIGH), [editor, embeddedLabel, identity, onComment])
  const blockAction = (action: string): void => {
    setBlockMenu(false)
    if (action === 'color' || action === 'language') { setDetailMenu(action); setLanguageQuery(''); return }
    setDetailMenu(null)
    if (hovered === null) return
    editor.update(() => {
      const hoveredNode = $getNearestNodeFromDOMNode(hovered)
      if (hoveredNode === null) return
      const selected = hoveredNode.getTopLevelElementOrThrow()
      const idFor = (node: LexicalNode): string => $blockId(identity, node)
      const blockNodes = (node: LexicalNode): LexicalNode[] =>
        $isListNode(node) ? node.getChildren().flatMap(blockNodes) : [node]
      if (action.startsWith('language:') && $isCodeNode(selected)) {
        selected.setLanguage(action.slice('language:'.length))
      } else if (action === 'comment') {
        for (const first of blockNodes(selected).slice(0, 1)) onComment(selected.getTextContent(), idFor(first))
      } else if (action.startsWith('color:') || action.startsWith('background:')) {
        const background = action.startsWith('background:')
        const color = action.slice(action.indexOf(':') + 1)
        for (const node of blockNodes(selected)) {
          const id = idFor(node)
          /* v8 ignore next -- a block has no identity only until the update that created it is read. */
          if (id !== '') onColor(id, background ? colors.find(item => item.blockId === id)?.color ?? 'inherit' : color,
            background ? color : undefined)
        }
      } else if (action === 'delete') selected.remove()
      else if (action === 'copy') {
        const copy = (node: LexicalNode): LexicalNode => {
          const duplicate = $copyNode(node)
          $setState(duplicate, blockIdentity, '')
          if ($isElementNode(node) && $isElementNode(duplicate)) duplicate.append(...node.getChildren().map(copy))
          if (duplicate instanceof SpaceEmbedNode) duplicate.__block = { ...duplicate.__block, id: randomUUID() }
          return duplicate
        }
        selected.insertAfter(copy(selected))
      } else if (action === 'convert' && $isElementNode(selected)) {
        selected.select()
        setCommandRect(hovered.getBoundingClientRect())
      } else {
        const paragraph = $createParagraphNode()
        selected.insertAfter(paragraph)
        paragraph.select()
        setCommandRect(hovered.getBoundingClientRect())
      }
      if ($getRoot().getChildrenSize() === 0) $getRoot().append($createParagraphNode())
    })
  }
  return (
    <div ref={setAnchor} className={`${css.editor} ${embeddedLabel === undefined ? '' : css.embedded} ${textOnly ? css.inlineField : ''}`}
      data-append-block={canAppend ? '' : undefined} onMouseUp={updateSelection} onKeyUp={updateSelection}>
      <RichTextPlugin
        contentEditable={<ContentEditable className={css.content} aria-label={embeddedLabel ?? t('body.placeholder')} />}
        placeholder={<div className={css.placeholder}>{embeddedLabel ?? t('editor.placeholder')}</div>}
        ErrorBoundary={LexicalErrorBoundary}
      />
      {!locked ? (
        <>
          <SpaceDocumentInsertMenu
            t={t}
            renderEmbed={renderEmbed}
            onCreatePage={onCreatePage}
            textOnly={textOnly}
            commandRect={commandRect}
            {...(canAppend ? { onAppendOpen: () => { setCommandRect('document-end') } } : {})}
            closeCommands={() => {
              setCommandRect(null)
            }}
          />
          {anchor === null ? null : (
            <DraggableBlockPlugin
              anchorElem={anchor}
              menuRef={menuRef}
              targetLineRef={targetLineRef}
              isOnMenu={isOnMenu}
              onElementChanged={onElementChanged}
              menuComponent={
                <div ref={menuRef} className={css.handle}>
                  <Tooltip label={t('editor.insertBelow')}>
                    <button
                      type="button"
                      aria-label={t('editor.insertBelow')}
                      onClick={() => {
                        blockAction('insert')
                      }}
                    >
                      <IconPlusOutlineRegular />
                    </button>
                  </Tooltip>
                  <Menu
                    portal compact dense listClassName={css.popover}
                    open={blockMenu}
                    getAnchorRect={() => blockAnchor.current}
                    onClose={() => {
                      setBlockMenu(false)
                    }}
                    anchor={
                      <Tooltip label={t('block.drag')}>
                        <button
                          type="button"
                          aria-label={t('block.drag')}
                          onMouseDown={(event) =>{  event.preventDefault() }}
                          onClick={(event) => {
                            blockAnchor.current = event.currentTarget.getBoundingClientRect()
                            setBlockMenu(value => !value)
                          }}
                        >
                          <IconEllipsisOutlineRegular />
                        </button>
                      </Tooltip>
                    }
                    items={[
                      { id: 'insert', label: t('editor.insertBelow'), icon: <IconPlusOutlineRegular /> },
                      { id: 'convert', label: t('block.convert'), icon: <IconDeliverDocRegular /> },
                      ...(hovered?.tagName !== 'CODE' ? [] : [{ id: 'language', label: t('block.language'), icon: <IconCodeOutlineRegular /> }]),
                      ...(embeddedLabel === undefined ? [
                        { id: 'comment', label: t('format.comment'), icon: <IconNewChatOutlineRegular /> },
                        { id: 'color', label: t('block.color'), icon: <IconEditOutlineRegular /> },
                      ] : []),
                      { id: 'copy', label: t('block.copy'), icon: <IconCopyOutlineRegular /> },
                      { id: 'delete', label: t('block.delete'), icon: <IconTrashOutlineRegular />, danger: true },
                    ]}
                    onSelect={blockAction}
                  />
                </div>
              }
              targetLineComponent={<div ref={targetLineRef} className={css.dropLine} />}
            />
          )}
          <Menu portal compact dense listClassName={css.popover} anchor={<span />} open={detailMenu !== null}
            getAnchorRect={() => blockAnchor.current} onClose={() =>{  setDetailMenu(null) }}>
            {detailMenu === 'language' ? <>
              <Input autoFocus value={languageQuery} aria-label={t('block.language')} placeholder={t('picker.search')}
                onChange={(event) =>{  setLanguageQuery(event.target.value) }} />
              {getCodeLanguageOptions().filter(([id, name]) => `${id} ${name}`.toLowerCase().includes(languageQuery.toLowerCase())).map(([id, label]) =>
                <MenuItemButton key={id} onSelect={() =>{  blockAction(`language:${id}`) }}><IconCodeOutlineRegular />{label}</MenuItemButton>)}
            </> : <ColorPalette t={t} onSelect={(property, color) => {
              blockAction(property === 'color'
                ? `color:${color === 'default' ? 'inherit' : textColors[color]}`
                : `background:${backgroundColor(color)}`)
            }} />}
          </Menu>
          <Menu
            portal compact dense listClassName={css.popover}
            side="top"
            open={selectionRect !== null}
            getAnchorRect={() => selectionRect}
            onClose={() => {
              setSelectionRect(null)
              setLinkOpen(false)
              setColorOpen(false)
            }}
            anchor={<span />}
          >
            <div
              className={css.formatting}
              onMouseDown={(event) => {
                event.preventDefault()
              }}
            >
              {(['bold', 'italic', 'code', 'strikethrough'] as const).map(format => (
                <Button
                  key={format}
                  size="sm"
                  variant="ghost"
                  onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format)}
                >
                  {format === 'code' ? (
                    <IconCodeOutlineRegular />
                  ) : (
                    <span aria-hidden className={css.formatGlyph} data-format={format}>
                      {t(
                        format === 'bold'
                          ? 'editor.glyph.bold'
                          : format === 'italic'
                            ? 'editor.glyph.italic'
                            : 'editor.glyph.strike',
                      )}
                    </span>
                  )}
                  {t(`editor.${format}`)}
                </Button>
              ))}
              {!textOnly && <Button size="sm" variant="ghost" onClick={() => { setColorOpen(value => !value); setLinkOpen(false) }}>
                <IconEditOutlineRegular />{t('block.color')}
              </Button>}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  editor.getEditorState().read(() => {
                    const selection = $getSelection()
                    setLinkSelection(selection?.clone() ?? null)
                    if ($isRangeSelection(selection)) {
                      const link = selection.anchor.getNode().getParents().find($isLinkNode)
                      setUrl(link?.getURL() ?? '')
                    }
                  })
                  setLinkOpen(value => !value)
                }}
              >
                <IconLinkOutlineRegular />
                {t('format.link')}
              </Button>
              {reference === undefined ? null : <Button size="sm" variant="ghost" onClick={() => {
                editor.getEditorState().read(() => {
                  const selection = $getSelection()
                  if (!$isRangeSelection(selection) || selection.isCollapsed()) return
                  const ranges = selectedBlockRanges(selection, identity), first = ranges[0]
                  if (first === undefined) return
                  const target = { ...reference, anchor: ranges.length === 1 ? { unit: 'block' as const, ...first }
                    : { unit: 'blocks' as const, ranges } }
                  const label = selection.getTextContent().replace(/[\\\[\]]/g, '\\$&').replace(/\s+/g, ' ')
                  void navigator.clipboard.writeText(`[${label}](${contentReferenceLink(target)})`).then(
                    () => { setReferenceResult('copied') }, () => { setReferenceResult('copyFailed') })
                })
              }}><IconLinkOutlineRegular />{t('reference.copy')}</Button>}
              {referenceResult === null ? null : <span role="status">{t(`reference.${referenceResult}`)}</span>}
              {onRewrite === undefined ? null : <Button size="sm" variant="ghost" onClick={() => {
                editor.getEditorState().read(() => {
                  const selection = $getSelection()
                  if (!$isRangeSelection(selection) || selection.isCollapsed()) return
                  const ranges = selectedBlockRanges(selection, identity)
                  const first = ranges[0]
                  if (first !== undefined) onRewrite({ text: selection.getTextContent(), ...first, unit: 'block', ranges })
                })
              }}><IconAgentPresetOutlineRegular />{t('editor.rewrite')}</Button>}
              {embeddedLabel === undefined ? <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  editor.getEditorState().read(() => {
                    const selection = $getSelection()
                    if ($isRangeSelection(selection)) {
                      const ranges = selectedBlockRanges(selection, identity)
                      const first = ranges[0]
                      if (first !== undefined) onComment(selection.getTextContent(), first.blockId,
                        { quote: selection.getTextContent(), ranges })
                    }
                    setSelectionRect(null)
                  })
                }}
              >
                <IconNewChatOutlineRegular />
                {t('format.comment')}
              </Button> : null}
            </div>
            {colorOpen && <ColorPalette t={t} onSelect={(property, color) => {
              editor.update(() => {
                const selection = $getSelection()
                if ($isRangeSelection(selection)) $patchStyleText(selection, {
                  [property]: color === 'default' ? null : property === 'color' ? textColors[color] : backgroundColor(color),
                })
              })
            }} />}
            {linkOpen ? (
              <form
                className={css.linkForm}
                onSubmit={(event) => {
                  event.preventDefault()
                  editor.update(() => {
                    $setSelection(linkSelection)
                    editor.dispatchCommand(TOGGLE_LINK_COMMAND, url || null)
                  })
                  setSelectionRect(null)
                  setLinkOpen(false)
                }}
              >
                <Input
                  type="url"
                  aria-label={t('external.uri')}
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value)
                  }}
                />
                <Button variant="secondary" type="submit" size="sm">
                  <IconLinkOutlineRegular />
                  {t('editor.link')}
                </Button>
                {/^https?:\/\//.test(url) ? (
                  <a href={url} target="_blank" rel="noreferrer">
                    <IconLinkOutlineRegular />
                    {t('nav.open')}
                  </a>
                ) : null}
              </form>
            ) : null}
          </Menu>
        </>
      ) : null}
    </div>
  )
}

/** Blocks inserted by one command each; their order sets the order inside a command group. */
const COMMAND_BLOCK_TYPES = [
  'callout', 'toggle', 'divider', 'equation', 'image', 'video', 'file', 'bookmark', 'reference', 'synced',
  'agentEmbed', 'columns', 'table', 'button', 'databaseView',
] as const
const COMMAND_GROUPS = ['basic', 'media', 'advanced'] as const
type CommandGroup = typeof COMMAND_GROUPS[number]

class CommandOption extends MenuOption {
  label: string
  override icon: JSX.Element
  apply: (trigger?: TextNode | null) => void
  searchTerms: string
  group: CommandGroup
  constructor(key: string, label: string, icon: JSX.Element, apply: (trigger?: TextNode | null) => void) {
    super(key)
    this.label = label
    this.icon = icon
    this.apply = apply
    this.group = ['image', 'video', 'file', 'bookmark'].includes(key) ? 'media'
      : ['equation', 'reference', 'synced', 'agentEmbed', 'columns', 'table', 'button', 'linkedContent', 'mermaid', 'echarts', 'databaseView'].includes(key) ? 'advanced' : 'basic'
    const aliases: Record<string, string> = {
      paragraph: 'text paragraph',
      h1: 'heading title h1',
      h2: 'heading title h2',
      h3: 'heading title h3',
      bullet: 'list unordered bullet',
      number: 'list ordered numbered',
      todo: 'checkbox task todo',
      reference: 'page link reference',
      newpage: 'new page child subpage 新建 子页面',
      database: 'new database collection 新建 数据库',
      agentEmbed: 'agent ai',
      databaseView: 'database view table board embed',
      quote: 'quote blockquote citation',
      synced: 'synced sync',
      equation: 'math formula equation',
      bookmark: 'web link bookmark',
    }
    this.searchTerms = `${label} ${key} ${aliases[key] ?? ''}`
  }
}
/**
 * Share insertion commands between the slash trigger and the block menu.
 * @param props - editor-local placement, embedded block controls, and authorized child creation.
 * @returns contextual insertion menus backed by the active Lexical editor.
 */
export function SpaceDocumentInsertMenu({
  t,
  renderEmbed,
  commandRect,
  closeCommands,
  onCreatePage,
  textOnly,
  onAppendOpen,
}: {
  readonly textOnly?: boolean | undefined
  readonly onCreatePage: SpaceDocumentEditorProps['onCreatePage']
  readonly t: SpaceTranslate
  readonly renderEmbed: EmbedRenderer
  readonly commandRect: DOMRect | 'document-end' | null
  readonly onAppendOpen?: () => void
  readonly closeCommands: () => void
}) {
  const [editor] = useLexicalComposerContext()
  const [query, setQuery] = useState<string | null>(null)
  /* v8 ignore next -- the typeahead reports its rectangle before it renders the menu. */
  const slashRect = useRef<() => DOMRect | null>(() => null)
  const lastTrigger = useRef<string | null>(null)
  const dismissedTrigger = useRef<string | null>(null)
  useEffect(() => editor.registerCommand(KEY_ESCAPE_COMMAND, (event) => {
    if (isComposingKey(event) || editor.isComposing()) return false
    if (lastTrigger.current !== null) dismissedTrigger.current = lastTrigger.current
    return false
  }, COMMAND_PRIORITY_HIGH), [editor])
  useEffect(() => editor.registerCommand(SCROLL_TYPEAHEAD_OPTION_INTO_VIEW_COMMAND, ({ option }) => {
    option.ref?.current?.scrollIntoView({ block: 'nearest' })
    return true
  }, COMMAND_PRIORITY_HIGH), [editor])
  const [pending, setPending] = useState<{ block: SpaceBlock; selection: BaseSelection | null; rect: DOMRect | null } | null>(null)
  const [creation, setCreation] = useState<{
    kind: 'page' | 'database'
    title: string
    requestId: string
    selection: BaseSelection | null
    triggerKey: string | null
    triggerText: string | null
    rect: DOMRect | null
    createdId: string | null
    error: boolean
  } | null>(null)
  const [creating, setCreating] = useState(false)
  const pendingRect = pending?.rect ?? null
  const creationRect = creation?.rect ?? null
  const create = (kind: 'page' | 'database', trigger: TextNode | null = null): void => {
    setCreation({ kind, title: '', requestId: randomUUID(), selection: $cloneSelection(),
      triggerKey: trigger?.getKey() ?? null, triggerText: trigger?.getTextContent() ?? null,
      rect: rootRect(editor), createdId: null, error: false })
  }
  const matchSlash = useBasicTypeaheadTriggerMatch('/', { minLength: 0, allowWhitespace: true })
  const trigger = useCallback((text: string, editor: LexicalEditor) => {
    const match = matchSlash(text, editor)
    if (match === null) {
      lastTrigger.current = null
      dismissedTrigger.current = null
      return null
    }
    // The typeahead plugin evaluates its trigger only inside a collapsed range selection.
    const { anchor } = $getSelection() as RangeSelection
    const signature = JSON.stringify([match.replaceableString, anchor.key, anchor.offset])
    if (signature === dismissedTrigger.current) return null
    dismissedTrigger.current = null
    lastTrigger.current = signature
    return match
  }, [matchSlash])
  const textIcon = <IconDeliverDocRegular />
  const changeType = (create: () => ElementNode): void => {
    const selection = $getSelection()
    /* v8 ignore else -- block commands run from menus opened at a range selection. */
    if ($isRangeSelection(selection)) $setBlocksType(selection, create)
  }
  const embed = (block: SpaceBlock): void => {
    if (block.type === 'reference' || block.type === 'synced' || block.type === 'agentEmbed' || block.type === 'linkedContent' || 'uri' in block)
      setPending({ block, selection: $cloneSelection(), rect: selectionRect(editor) })
    else $insertNodes([new SpaceEmbedNode(block), $createParagraphNode()])
  }
  const options = [
    ...(onCreatePage === undefined || textOnly ? [] : [new CommandOption('newpage', t('editor.createPage'), <IconDeliverDocRegular />, (node) => { create('page', node ?? null) }),
      new CommandOption('database', t('database.new'), <IconDatabaseOutlineRegular />, (node) => { create('database', node ?? null) })]),
    new CommandOption('paragraph', t('block.text'), textIcon, () => {
      changeType($createParagraphNode)
    }),
    ...([1, 2, 3] as const).map(
      level =>
        new CommandOption(`h${level}`, t('editor.heading', { level }), textIcon, () => {
          changeType(() => $createHeadingNode(`h${level}`))
        }),
    ),
    new CommandOption('bullet', t('editor.bullet'), <IconChecklistOutlineRegular />, () => {
      editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
    }),
    new CommandOption('number', t('editor.number'), <IconChecklistOutlineRegular />, () => {
      editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
    }),
    new CommandOption('todo', t('editor.todo'), <IconChecklistOutlineRegular />, () => {
      editor.dispatchCommand(INSERT_CHECK_LIST_COMMAND, undefined)
    }),
    new CommandOption('quote', t('editor.quote'), textIcon, () => {
      changeType($createQuoteNode)
    }),
    new CommandOption('code', t('editor.code'), <IconCodeOutlineRegular />, () => {
      changeType(() => $createCodeNode())
    }),
    new CommandOption('linkedContent', t('editor.block.linkedContent'), <IconLinkOutlineRegular />, () => {
      embed({ id: randomUUID(), type: 'linkedContent', url: '', label: '', display: 'reference', width: 'full' })
    }),
    ...(['mermaid', 'echarts'] as const).map(format => new CommandOption(format, t(`editor.block.${format}`), <IconDataOutlineRegular />, () => {
      embed({ id: randomUUID(), type: 'diagram', format, source: '', title: '', width: 'full' })
    })),
    ...(
      COMMAND_BLOCK_TYPES
    ).map(
      type =>
        new CommandOption(
          type,
          t(`editor.block.${type}`),
          <BlockCommandIcon type={type} />,
          () => {
            embed(emptyBlock(type))
          },
        ),
    ),
  ]
  const ordered = COMMAND_GROUPS.flatMap(group => options.filter(option => option.group === group && (!textOnly || ['paragraph', 'h1', 'h2', 'h3', 'bullet', 'number', 'todo', 'quote', 'code'].includes(option.key))))
  const filtered = ordered.filter(
    option => query === null || option.searchTerms.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  )
  const appending = commandRect === 'document-end'
  const complete = pending !== null && completeEmbed(pending.block) ? pending : null
  return (
    <>
      <Menu
        portal compact dense listClassName={css.popover}
        open={commandRect !== null}
        autoFocus={appending}
        anchor={onAppendOpen === undefined ? <span /> : <Button className={css.appendBlock} size="sm" variant="ghost"
          aria-haspopup="menu" aria-expanded={appending} icon={<IconPlusOutlineRegular size={14} />} onClick={onAppendOpen}>
          {t('editor.addBlock')}
        </Button>}
        {...(commandRect === 'document-end' ? {} : { getAnchorRect: () => commandRect })}
        onClose={closeCommands}
        items={COMMAND_GROUPS.flatMap(group => [
          { type: 'label' as const, id: group, text: t(`editor.group.${group}`) },
          ...ordered.filter(option => option.group === group).map(option => ({
            id: option.key, label: option.label, icon: option.icon,
          })),
        ])}
        onSelect={(id) => {
          editor.update(() => {
            if (appending) {
              const root = $getRoot()
              const last = root.getLastChild()
              const paragraph = $isParagraphNode(last) && last.isEmpty() ? last : $createParagraphNode()
              if (paragraph !== last) root.append(paragraph)
              paragraph.selectEnd()
            }
            options.find(option => option.key === id)?.apply()
          })
          if (appending) editor.focus()
          closeCommands()
        }}
      />
      <Menu portal compact dense listClassName={css.insertPopover}
        open={pending !== null}
        anchor={<span />}
        getAnchorRect={() => pendingRect}
        onClose={() => { setPending(null); editor.focus() }}
      >
        <div className={css.insertContent}>
          <div className={css.insertHeading}>{t('editor.insert')}</div>
          {pending === null ? null : renderEmbed(pending.block, (block) => {
            setPending({ ...pending, block })
          })}
          <Button variant="secondary" size="sm"
            disabled={complete === null}
            onClick={complete === null ? undefined : () => {
              editor.update(() => {
                $setSelection(complete.selection)
                $insertNodes([new SpaceEmbedNode(complete.block), $createParagraphNode()])
              })
              setPending(null)
              editor.focus()
            }}
          >
            <IconPlusOutlineRegular />{t('editor.insert')}
          </Button>
        </div>
      </Menu>
      <Menu portal compact dense listClassName={css.insertPopover}
        open={creation !== null} anchor={<span />}
        getAnchorRect={() => creationRect}
        onClose={() => { if (!creating) { setCreation(null); editor.focus() } }}>
        {creation === null ? null : <form className={css.createPageForm} onSubmit={(event) => {
          event.preventDefault()
          if (creating || creation.title.trim() === '') return
          const request = creation
          setCreating(true)
          void (async () => {
            const pageId = request.createdId ?? (await onCreatePage?.(request.kind, request.title.trim(), request.requestId) ?? null)
            if (pageId === null) { setCreation({ ...request, error: true }); return }
            if (editor.getRootElement() === null) return
            const insertion = { complete: false }
            editor.update(() => {
              const selection = request.createdId === null ? request.selection : $getSelection()
              const trigger = request.triggerKey === null ? null : $getNodeByKey(request.triggerKey)
              if ($isRangeSelection(selection) && (
                $getNodeByKey(selection.anchor.key) === null || $getNodeByKey(selection.focus.key) === null
              )) return
              if (request.createdId === null && request.triggerKey !== null && trigger?.getTextContent() !== request.triggerText) return
              $setSelection(selection)
              if (trigger?.getTextContent() === request.triggerText) trigger.remove()
              $insertNodes([new SpaceEmbedNode({ id: randomUUID(), type: 'reference', pageId }), $createParagraphNode()])
              insertion.complete = true
            }, { discrete: true })
            if (insertion.complete) { setCreation(null); editor.focus() }
            else setCreation({ ...request, createdId: pageId, error: true })
          })().finally(() => { setCreating(false) })
        }}>
          <label><span>{t(creation.kind === 'page' ? 'editor.createPage' : 'database.new')}</span>
            <Input autoFocus required aria-label={t('title.placeholder')} placeholder={t('title.placeholder')}
              disabled={creating || creation.createdId !== null} value={creation.title}
              onChange={(event) => { setCreation({ ...creation, title: event.target.value, requestId: randomUUID(), error: false }) }} />
          </label>
          {creation.error ? <p role="alert">{t(creation.createdId === null ? 'editor.createFailed' : 'editor.insertPositionChanged')}</p> : null}
          <Button variant="secondary" type="submit" size="sm" disabled={creating || creation.title.trim() === ''}>
            <IconPlusOutlineRegular size={16} />{t(creation.createdId === null ? 'create.action' : 'editor.insert')}
          </Button>
        </form>}
      </Menu>
      <LexicalTypeaheadMenuPlugin
        anchorClassName={css.typeaheadAnchor ?? ''}
        options={filtered}
        onOpen={(resolution) => { slashRect.current = resolution.getRect }}
        onQueryChange={setQuery}
        triggerFn={trigger}
        onSelectOption={(option, node, close) => {
          dismissedTrigger.current = lastTrigger.current
          editor.update(() => {
            if (option.key !== 'newpage' && option.key !== 'database') node?.remove()
            option.apply(node)
            close()
          })
        }}
        menuRenderFn={(anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) =>
          anchor.current === null || filtered.length === 0
            ? null
            : <Menu portal open compact dense listClassName={css.slashPopover} anchor={<span />}
              getAnchorRect={() => slashRect.current()}
              onClose={() => {
                dismissedTrigger.current = lastTrigger.current
                editor.dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape' }))
              }}>
              <div className={css.commands} role="listbox" aria-label={t('slash.menu')}>
                {filtered.map((option, index) => (
                  <Fragment key={option.key}>
                    {filtered[index - 1]?.group === option.group ? null : <div className={css.commandGroup} role="presentation">{t(`editor.group.${option.group}`)}</div>}
                    <button
                      ref={(element) => {
                        option.setRefElement(element)
                      }}
                      type="button"
                      role="option"
                      aria-selected={selectedIndex === index}
                      className={css.command}
                      onMouseDown={(event) => {
                        event.preventDefault()
                      }}
                      onMouseEnter={() => {
                        setHighlightedIndex(index)
                      }}
                      onClick={() => {
                        selectOptionAndCleanUp(option)
                      }}
                    >
                      {option.icon}
                      <span className={css.commandLabel}>{option.label}</span>
                      <kbd className={css.commandHint} aria-hidden="true">{selectedIndex === index ? '↵' : `/${option.key}`}</kbd>
                    </button>
                  </Fragment>
                ))}
              </div>
            </Menu>
        }
      />
    </>
  )
}
function BlockCommandIcon({ type }: { type: typeof COMMAND_BLOCK_TYPES[number] }) {
  switch (type) {
    case 'reference': case 'bookmark': return <IconLinkOutlineRegular />
    case 'image': return <IconBrowseOutlineRegular />
    case 'video': case 'button': return <IconPlayOutlineRegular />
    case 'file': return <IconPaperclipOutlineRegular />
    case 'agentEmbed': return <IconAgentPresetOutlineRegular />
    case 'synced': return <IconRefreshOutlineRegular />
    case 'table': case 'databaseView': return <IconDatabaseOutlineRegular />
    case 'columns': return <IconPanelLeftOutlineRegular />
    case 'equation': return <IconDataOutlineRegular />
    case 'callout': return <IconNewChatOutlineRegular />
    case 'toggle': return <IconChevronRightOutlineRegular />
    case 'divider': return <IconDeliverDocRegular />
  }
}
function completeEmbed(block: SpaceBlock): boolean {
  switch (block.type) {
    case 'linkedContent': return block.url.trim() !== ''
    case 'reference': return block.pageId !== ''
    case 'synced': return block.sourcePageId !== '' && block.blockId !== ''
    case 'agentEmbed': return block.agentId !== ''
    case 'image': case 'video': case 'file': case 'bookmark':
      try {
        const uri = new URL(block.uri)
        return uri.protocol === 'https:' || uri.protocol === 'http:'
      } catch (_error) {
        return false
      }
    /* v8 ignore next 2 -- only blocks that take details reach this check, and each has a case above. */
    default:
      return true
  }
}
function emptyBlock(
  type:
    | 'callout'
    | 'toggle'
    | 'divider'
    | 'equation'
    | 'image'
    | 'video'
    | 'file'
    | 'bookmark'
    | 'reference'
    | 'synced'
    | 'agentEmbed'
    | 'columns'
    | 'table'
    | 'button'
    | 'databaseView',
): SpaceBlock {
  const id = randomUUID()
  switch (type) {
    case 'callout':
      return { id, type, text: '', tone: 'info' }
    case 'toggle':
    case 'equation':
      return { id, type, text: '' }
    case 'divider':
      return { id, type }
    case 'image':
    case 'file':
    case 'bookmark':
      return { id, type, uri: '', title: '' }
    case 'video':
      return { id, type, uri: '' }
    case 'reference':
      return { id, type, pageId: '' }
    case 'synced':
      return { id, type, sourcePageId: '', blockId: '' }
    case 'agentEmbed':
      return { id, type, agentId: '' }
    case 'columns':
      return { id, type, left: '', right: '' }
    case 'table':
      return {
        id,
        type,
        rows: [
          ['', ''],
          ['', ''],
        ],
      }
    case 'button':
      return { id, type, label: '', action: null }
    case 'databaseView':
      return { id, type, databasePageId: '', viewId: null }
  }
}

function DividerShortcutPlugin({ identity }: { readonly identity: Map<string, string> }) {
  const [editor] = useLexicalComposerContext()
  useEffect(() => editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
    if (editor.isComposing() || (event !== null && isComposingKey(event)) || event?.shiftKey) return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
    const paragraph = selection.anchor.getNode().getTopLevelElement()
    if (!$isParagraphNode(paragraph) || !/^(?:---|\*\*\*|___)$/.test(paragraph.getTextContent())) return false
    event?.preventDefault()
    const id = $blockId(identity, paragraph)
    const divider = new SpaceEmbedNode({ id: id || randomUUID(), type: 'divider' })
    const following = $createParagraphNode()
    paragraph.replace(divider)
    divider.insertAfter(following)
    following.select()
    return true
  }, COMMAND_PRIORITY_HIGH), [editor, identity])
  return null
}

function CodeHighlightPlugin() {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    const theme = editor.registerNodeTransform(CodeNode, (node) => {
      $addUpdateTag(editorSelectionTag(editor))
      if (node.getTheme() !== documentCodeTokenizer.defaultTheme) node.setTheme(documentCodeTokenizer.defaultTheme)
    })
    const highlighting = registerCodeHighlighting(editor, documentCodeTokenizer)
    return () => { highlighting(); theme() }
  }, [editor])
  return null
}

/**
 * Edit nested block content with independent composition and history while preserving its parent identity.
 * @param props - nested Markdown, optional structured children, and their parent persistence callback.
 * @returns a compact rich-text editor with the same keyboard and insertion behavior as the document.
 */
export function SpaceNestedEditor(props: ProjectMentionProps & {
  readonly id: string
  readonly text: string
  readonly blocks?: readonly SpaceBlock[] | undefined
  readonly locked: boolean
  readonly label: string
  readonly t: SpaceTranslate
  readonly renderEmbed: EmbedRenderer
  readonly onUpload?: SpaceDocumentEditorProps['onUpload']
  readonly onCreatePage?: SpaceDocumentEditorProps['onCreatePage']
  readonly onChange: (text: string, blocks: readonly SpaceBlock[]) => void
}) {
  return <SpaceDocumentEditor loadContentReferences={props.loadContentReferences} onOpenReference={props.onOpenReference}
    pageId={props.id} revisionId={JSON.stringify([props.text, props.blocks])} text={props.text}
    blocks={props.blocks ?? []} embeddedLabel={props.label} textOnly={props.blocks === undefined}
    locked={props.locked} t={props.t} renderEmbed={props.renderEmbed} colors={[]} draft={undefined}
    onCreatePage={props.onCreatePage} onUpload={props.onUpload} onChange={props.onChange}
    // An embedded editor shows no draft recovery, comment or block color commands, so these are never called.
    /* v8 ignore start */
    onRetry={() => {}} onDiscard={async () => {}} onComment={() => {}} onColor={() => {}} />
  /* v8 ignore stop */
}

function MediaPastePlugin({ onUpload, t }: Pick<SpaceDocumentEditorProps, 'onUpload' | 't'>) {
  const [editor] = useLexicalComposerContext()
  const [pending, setPending] = useState<{ files: File[]; selection: BaseSelection | null } | null>(null)
  const [link, setLink] = useState<{ uri: string; selection: BaseSelection | null; rect: DOMRect | null } | null>(null)
  const linkRect = link?.rect ?? null
  const [failed, setFailed] = useState(false)
  const [uploading, setUploading] = useState(false)
  useEffect(() => editor.registerCommand(PASTE_COMMAND, (event) => {
    if (!('clipboardData' in event) || event.clipboardData === null || !editor.isEditable()) return false
    const files = [...event.clipboardData.files]
    if (files.length > 0 && onUpload !== undefined) {
      event.preventDefault()
      setPending({ files, selection: $cloneSelection() })
      setFailed(false)
      return true
    }
    const text = event.clipboardData.getData('text/plain').trim()
    if (event.clipboardData.getData('text/html') !== '' || !/^https?:\/\/\S+$/.test(text)) return false
    event.preventDefault()
    setLink({ uri: text, selection: $cloneSelection(), rect: selectionRect(editor) })
    return true
  }, COMMAND_PRIORITY_HIGH), [editor, onUpload])
  useEffect(() => {
    if (pending === null || failed || uploading || onUpload === undefined) return
    setUploading(true)
    void (async () => {
      const blocks: SpaceBlock[] = []
      for (const file of pending.files) {
        const resource = await onUpload(file)
        if (resource === null) { setFailed(true); return }
        const id = randomUUID()
        blocks.push(resource.mediaType.startsWith('image/') ? { id, type: 'image', uri: resource.uri, title: resource.title } :
          resource.mediaType.startsWith('video/') ? { id, type: 'video', uri: resource.uri } : { id, type: 'file', uri: resource.uri, title: resource.title })
      }
      const insertion = { complete: false }
      editor.update(() => {
        if (!selectionAttached(pending.selection)) return
        $setSelection(pending.selection)
        $insertNodes([...blocks.map(block => new SpaceEmbedNode(block)), $createParagraphNode()])
        insertion.complete = true
      }, { discrete: true })
      if (insertion.complete) setPending(null)
      else setFailed(true)
    })().catch(() =>{  setFailed(true) }).finally(() =>{  setUploading(false) })
  }, [editor, pending, failed, uploading, onUpload])
  return <>
    {uploading ? <p className={css.status} role="status">{t('editor.saving')}</p> : null}
    {failed ? <p className={css.status} role="alert">{t('editor.mediaFailed')}<Button size="sm" variant="ghost" onClick={() =>{  setFailed(false) }}>{t('editor.retry')}</Button></p> : null}
    <Menu portal compact dense listClassName={css.popover} open={link !== null} anchor={<span />}
      getAnchorRect={() => linkRect} onClose={() =>{  setLink(null) }}
      items={(['link', 'mention', 'bookmark', 'embed'] as const).map(mode => ({ id: mode, label: t(`editor.linkMode.${mode}`), icon: <IconLinkOutlineRegular /> }))}
      onSelect={(mode) => {
        /* v8 ignore next -- the menu is open only for a pasted link and lists exactly these four modes. */
        if (link === null || (mode !== 'link' && mode !== 'mention' && mode !== 'bookmark' && mode !== 'embed')) return
        editor.update(() => {
          if (!selectionAttached(link.selection)) return
          $setSelection(link.selection)
          if (mode === 'link') {
            $insertNodes([$createLinkNode(link.uri).append($createTextNode(link.uri))])
          } else $insertNodes([new SpaceEmbedNode({ id: randomUUID(), type: 'bookmark', uri: link.uri, title: '', display: mode }), $createParagraphNode()])
        })
        setLink(null)
      }} />
  </>
}
function selectionAttached(selection: BaseSelection | null): boolean {
  return $isRangeSelection(selection) && $getNodeByKey(selection.anchor.key) !== null && $getNodeByKey(selection.focus.key) !== null
}

function MarkdownPastePlugin() {
  const [editor] = useLexicalComposerContext()
  useEffect(() => editor.registerCommand(PASTE_COMMAND, (event) => {
    if (!('clipboardData' in event) || event.clipboardData === null || !editor.isEditable()) return false
    const text = event.clipboardData.getData('text/plain')
    if (text === '' || event.clipboardData.files.length > 0 || event.clipboardData.getData('text/html') !== '' || /^https?:\/\/\S+$/.test(text.trim())) return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || selection.anchor.getNode().getParents().some($isCodeNode)) return false
    event.preventDefault()
    $insertNodes($generateNodesFromMarkdownString(text, transformers, false))
    return true
  }, COMMAND_PRIORITY_HIGH), [editor])
  return null
}
