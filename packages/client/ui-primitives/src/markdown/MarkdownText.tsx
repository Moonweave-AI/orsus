/**
 * Untrusted assistant-Markdown renderer over the direct mdast pipeline:
 * `parse.ts` grammars, the incremental streaming parser, and `render.tsx`.
 * While a message streams, all but the trailing two blocks freeze as cached
 * React elements and only the source tail behind them re-parses per chunk,
 * so per-chunk work tracks the tail size instead of the whole reply. Frozen
 * blocks keep their source-offset keys when they cross the freeze boundary,
 * so React reconciles instead of remounting. Known deviation while
 * streaming: a reference-style link or footnote whose definition sits on the
 * other side of the freeze boundary renders literally until the settled
 * full parse self-heals it.
 */

import { memo, useContext, useMemo, useRef } from 'react'
import type { Key, ReactNode } from 'react'
import type { Root } from 'mdast'
import clsx from 'clsx'
import { EntitySurfaceContext, type EntitySurfaceHost } from '../EntitySurfaceContext.tsx'
import { IncrementalMarkdownParser, type PositionedBlock } from './incremental.ts'
import { defaultIntelligentMarkdownLabels } from './locales.ts'
import {
  MarkdownDelegateProvider,
  useMarkdownDelegate,
  type MarkdownActionPromptHandler,
} from './MarkdownDelegate.tsx'
import { parseGfm, parseGfmWithMath } from './parse.ts'
import {
  collectReferenceTargets, createReferenceTargets, renderBlocks, renderFootnoteSection,
  wrapBlockChildren,
} from './render.tsx'
import type {
  MarkdownFenceRenderer, MarkdownFileMentions, MarkdownLabels, MarkdownPathImages, MarkdownRenderContext, ReferenceTargets,
} from './render.tsx'
import { analyzeStreamingMarkdown } from './streamdown.ts'
import 'katex/dist/katex.min.css'
import css from './MarkdownText.module.css'

export type { MarkdownCodeLabels, MarkdownFence, MarkdownFenceRenderer, MarkdownFileMentions, MarkdownLabels, MarkdownPathImages } from './render.tsx'

/** One settled full render: parse with math, resolve references, append the footnote section. */
function renderSettled(
  text: string,
  labels: MarkdownLabels,
  fileMentions: MarkdownFileMentions | undefined,
  pathImages: MarkdownPathImages | undefined,
  intelligentUi?: boolean,
  renderInlineText?: (text: string) => ReactNode,
  entitySurface?: EntitySurfaceHost | null,
  renderFence?: MarkdownFenceRenderer,
): ReactNode[] {
  const root = parseGfmWithMath(text)
  const targets = createReferenceTargets()
  collectReferenceTargets(root.children, targets)
  const context: MarkdownRenderContext = {
    streaming: false,
    labels,
    fileMentions,
    pathImages,
    targets,
    footnoteOrder: [],
    footnoteCounts: new Map(),
    ...(intelligentUi === true ? { intelligentUi: true } : {}),
    ...(renderInlineText !== undefined ? { renderInlineText } : {}),
    ...(entitySurface != null ? { entitySurface } : {}),
    ...(renderFence !== undefined ? { renderFence } : {}),
  }
  const blocks = wrapBlockChildren(
    renderBlocks(root.children.map((node, index) => ({
      node,
      /* v8 ignore next -- parseFull uses parseGfm, which stamps every top-level node. */
      key: node.position?.start.offset ?? -(index + 1),
    })), context),
    false,
  )
  const section = renderFootnoteSection(context)
  return section === null ? blocks : [...blocks, '\n', section]
}

interface CachedTailCodeElement {
  readonly lang: string | null | undefined
  readonly value: string
  readonly unclosed: boolean
  readonly element: ReactNode
}

/**
 * Streaming render state for one growing message: the incremental parser,
 * the frozen blocks' cached elements, and the reference/footnote state their
 * rendering consumed (footnote numbering assigned to frozen references is
 * final, so the tail continues from a copy of it each frame).
 *
 * When `intelligentUi` is enabled, completed prefix blocks (including closed
 * `ui`/`widget`/`mermaid`/`html` fences) freeze identically to standard
 * streaming, while Streamdown healing runs strictly on the unstable tail slice.
 */
export class StreamingRenderer {
  private readonly parseGrammar: (text: string) => Root
  private readonly parser: IncrementalMarkdownParser
  private generation = -1
  private frozenCount = 0
  private frozenElements: ReactNode[] = []
  private frozenTargets: ReferenceTargets = createReferenceTargets()
  private frozenFootnoteOrder: string[] = []
  private frozenFootnoteCounts = new Map<string, number>()
  private tailCodeCache = new Map<Key, CachedTailCodeElement>()
  private lastText: string | null = null
  private lastRendered: ReactNode[] = []

  /**
   * @param labels - Localized Markdown chrome baked into cached elements; the owner replaces the renderer when it changes.
   * @param renderInlineText - Optional inline text segment renderer preserved across streaming blocks.
   * @param entitySurface - Optional shell EntitySurfaceHost preserved across streaming blocks.
   * @param intelligentUi - Enable incremental Intelligent UI streaming with tail-only Streamdown healing.
   * @param grammar - Optional grammar override (defaults to `parseGfmWithMath` for Intelligent UI, `parseGfm` otherwise).
   * @param renderFence - Optional owner presentation of fences.
   */
  constructor(
    private readonly labels: MarkdownLabels,
    private readonly renderInlineText?: (text: string) => ReactNode,
    private readonly entitySurface?: EntitySurfaceHost | null,
    private readonly intelligentUi = false,
    grammar?: (text: string) => Root,
    private readonly renderFence?: MarkdownFenceRenderer,
  ) {
    this.parseGrammar = grammar ?? (intelligentUi ? parseGfmWithMath : parseGfm)
    this.parser = new IncrementalMarkdownParser(this.parseGrammar)
  }

  /**
   * Render the current accumulated text. Idempotent per text value, so React
   * may re-execute the calling render freely.
   * @param text - The full accumulated markdown source.
   * @returns Frozen elements, re-rendered tail, and the footnote section.
   */
  render(text: string): ReactNode[] {
    if (text === this.lastText) return this.lastRendered
    const { frozen, tail, generation, tailStart } = this.parser.update(text)
    if (generation !== this.generation) {
      this.generation = generation
      this.frozenCount = 0
      this.frozenElements = []
      this.frozenTargets = createReferenceTargets()
      this.frozenFootnoteOrder = []
      this.frozenFootnoteCounts = new Map()
      this.tailCodeCache.clear()
    }

    let activeTail: readonly PositionedBlock[] = tail
    let unclosedUiBlockKey: Key | undefined
    let unclosedFenceBlockKey: Key | undefined
    if (this.intelligentUi || this.renderFence !== undefined) {
      const tailSource = text.slice(tailStart)
      const analysis = analyzeStreamingMarkdown(tailSource)
      if (analysis.healed !== tailSource && analysis.hasUnclosedFence !== true) {
        const healedRoot = this.parseGrammar(analysis.healed)
        activeTail = healedRoot.children.map((node, index) => ({
          node,
          key: node.position?.start.offset === undefined ? -(index + 1) : tailStart + node.position.start.offset,
        }))
      }
      const lastBlock = activeTail[activeTail.length - 1]
      if (lastBlock?.node.type === 'code') {
        if (analysis.hasUnclosedUiFence) unclosedUiBlockKey = lastBlock.key
        if (analysis.hasUnclosedFence === true) unclosedFenceBlockKey = lastBlock.key
      }
    }

    const newlyFrozen = frozen.slice(this.frozenCount)
    collectReferenceTargets(newlyFrozen.map(block => block.node), this.frozenTargets)
    // Targets visible this frame: everything frozen so far plus the current
    // tail parse — a newly frozen block's references resolved against the
    // same parse tree its definitions came from.
    const frameTargets: ReferenceTargets = {
      definitions: new Map(this.frozenTargets.definitions),
      footnotes: new Map(this.frozenTargets.footnotes),
    }
    collectReferenceTargets(activeTail.map(block => block.node), frameTargets)
    if (newlyFrozen.length > 0) {
      const frozenContext: MarkdownRenderContext = {
        streaming: true,
        labels: this.labels,
        fileMentions: undefined,
        pathImages: undefined,
        targets: frameTargets,
        footnoteOrder: this.frozenFootnoteOrder,
        footnoteCounts: this.frozenFootnoteCounts,
        ...(this.intelligentUi ? { intelligentUi: true } : {}),
        ...(this.renderInlineText !== undefined ? { renderInlineText: this.renderInlineText } : {}),
        ...(this.entitySurface != null ? { entitySurface: this.entitySurface } : {}),
        ...(this.renderFence !== undefined ? { renderFence: this.renderFence } : {}),
      }
      // Separator newlines are cached alongside the elements so the
      // assembled children match the settled pipeline's block wrapping.
      const batch = [...this.frozenElements]
      for (const block of newlyFrozen) {
        const cached = this.intelligentUi && block.node.type === 'code'
          ? this.tailCodeCache.get(block.key)
          : undefined
        let element: ReactNode
        if (
          cached !== undefined
          && block.node.type === 'code'
          && !cached.unclosed
          && cached.lang === block.node.lang
          && cached.value === block.node.value
        ) {
          element = cached.element
        } else {
          element = renderBlocks([block], frozenContext)[0] ?? null
        }
        this.tailCodeCache.delete(block.key)
        if (element !== null) {
          if (batch.length > 0) batch.push('\n')
          batch.push(element)
        }
      }
      this.frozenElements = batch
      this.frozenCount = frozen.length
    }
    const tailContext: MarkdownRenderContext = {
      streaming: true,
      labels: this.labels,
      fileMentions: undefined,
      pathImages: undefined,
      targets: frameTargets,
      footnoteOrder: [...this.frozenFootnoteOrder],
      footnoteCounts: new Map(this.frozenFootnoteCounts),
      ...(this.intelligentUi ? { intelligentUi: true } : {}),
      ...(unclosedUiBlockKey !== undefined ? { unclosedUiBlockKey } : {}),
      ...(unclosedFenceBlockKey !== undefined ? { unclosedFenceBlockKey } : {}),
      ...(this.renderFence !== undefined ? { renderFence: this.renderFence } : {}),
      ...(this.renderInlineText !== undefined ? { renderInlineText: this.renderInlineText } : {}),
      ...(this.entitySurface != null ? { entitySurface: this.entitySurface } : {}),
    }
    const children = [...this.frozenElements]
    if (this.intelligentUi) {
      const nextCache = new Map<Key, CachedTailCodeElement>()
      for (const block of activeTail) {
        let element: ReactNode
        if (block.node.type === 'code') {
          const isUnclosed = unclosedUiBlockKey === block.key
            || (this.renderFence !== undefined && unclosedFenceBlockKey === block.key)
          const prev = this.tailCodeCache.get(block.key)
          if (
            prev !== undefined
            && prev.lang === block.node.lang
            && prev.value === block.node.value
            && prev.unclosed === isUnclosed
          ) {
            element = prev.element
          } else {
            element = renderBlocks([block], tailContext)[0] ?? null
          }
          nextCache.set(block.key, {
            lang: block.node.lang,
            value: block.node.value,
            unclosed: isUnclosed,
            element,
          })
        } else {
          element = renderBlocks([block], tailContext)[0] ?? null
        }
        if (element !== null) {
          if (children.length > 0) children.push('\n')
          children.push(element)
        }
      }
      this.tailCodeCache = nextCache
    } else {
      for (const element of renderBlocks(activeTail, tailContext)) {
        if (children.length > 0) children.push('\n')
        children.push(element)
      }
    }
    const section = renderFootnoteSection(tailContext)
    if (section !== null) children.push('\n', section)
    this.lastText = text
    this.lastRendered = children
    return this.lastRendered
  }
}

/**
 * Render untrusted assistant-authored Markdown as semantic React elements.
 * @param props - Markdown source text preserved by the session projection;
 * `streaming` parses incrementally across chunks and highlights fences as
 * they grow (each fence re-tokenizes only appended text; TeX stays literal
 * until the finalize swap so incomplete formulae never flash errors);
 * `labels` forwards localized fence and footnote chrome — pass a
 * reference-stable object (memoized per locale revision), because a new
 * identity discards the streaming render cache mid-message. `fileMentions`
 * links inline-code tokens its resolver recognizes as real files, and
 * `pathImages` rewrites image destinations that are local file paths into
 * displayable URLs its resolver vouches for. Those two vocabularies are the
 * single streaming gate — they apply to settled renders only, because a
 * streaming message's vocabulary is not final and frozen cached elements
 * must not bake in handlers that could go stale. A surrounding
 * `MarkdownDelegateProvider` can delegate ordinary HTTP(S) activation while
 * modified clicks retain native behavior. `variant="compact"` uses secondary
 * text sizing, uniform bold headings, and tight block spacing; the default
 * `body` variant uses the full document typography.
 * The provider's `openFile` enables local Markdown links in settled messages,
 * including `#L24` and `#L24-L30` destinations (ranges open at their first line).
 * @returns A GFM document with TeX math rendered through KaTeX; raw HTML and
 * unsafe protocols are disabled. Local links without an opener remain text;
 * absolute HTTP(S) images render directly.
 */
/** Props of {@link MarkdownText}. */
export interface MarkdownTextProps {
  /** Markdown source text. */
  readonly text: string
  /** Parse incrementally while streaming. */
  readonly streaming?: boolean | undefined
  /** Localized Markdown chrome labels. */
  readonly labels: MarkdownLabels
  /** Optional resolved inline-code file mentions. */
  readonly fileMentions?: MarkdownFileMentions | undefined
  /** Optional local-path image URL resolver. */
  readonly pathImages?: MarkdownPathImages | undefined
  /** Typography scale variant (`body` or `compact`). */
  readonly variant?: 'body' | 'compact' | undefined
  /** Opt-in Intelligent UI rendering (Streamdown healer, widgets, artifacts, auto-cards, citation pills). */
  readonly intelligentUi?: boolean | undefined
  /** Optional inline text segment renderer (such as `@mention` avatar chips) applied outside links and code. */
  readonly renderInlineText?: ((text: string) => ReactNode) | undefined
  /** Optional owner presentation of code fences; reference-stable. */
  readonly renderFence?: MarkdownFenceRenderer | undefined
  /** Optional interactive follow-up action handler for rich widget buttons; overrides enclosing delegate when provided. */
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}

export const MarkdownText = memo(function MarkdownText({
  text, streaming = false, labels, fileMentions, pathImages, variant = 'body', intelligentUi = false,
  renderInlineText, onActionPrompt, renderFence,
}: MarkdownTextProps) {
  const entitySurface = useContext(EntitySurfaceContext)
  const outerDelegate = useMarkdownDelegate()
  const streamRef = useRef<StreamingRenderer | null>(null)
  const streamDepsRef = useRef<{
    labels: MarkdownLabels
    renderInlineText: ((text: string) => ReactNode) | undefined
    entitySurface: EntitySurfaceHost | null
    intelligentUi: boolean
    renderFence: MarkdownFenceRenderer | undefined
  }>({ labels, renderInlineText, entitySurface, intelligentUi, renderFence })
  const children = useMemo(() => {
    if (!streaming) {
      streamRef.current = null
      return renderSettled(
        text, labels, fileMentions, pathImages, intelligentUi, renderInlineText, entitySurface, renderFence,
      )
    }
    if (
      streamRef.current === null
      || streamDepsRef.current.labels !== labels
      || streamDepsRef.current.renderInlineText !== renderInlineText
      || streamDepsRef.current.entitySurface !== entitySurface
      || streamDepsRef.current.intelligentUi !== intelligentUi
      || streamDepsRef.current.renderFence !== renderFence
    ) {
      streamRef.current = new StreamingRenderer(labels, renderInlineText, entitySurface, intelligentUi, undefined, renderFence)
      streamDepsRef.current = { labels, renderInlineText, entitySurface, intelligentUi, renderFence }
    }
    return streamRef.current.render(text)
  }, [text, streaming, labels, fileMentions, pathImages, intelligentUi, renderInlineText, entitySurface, renderFence])
  const content = (
    <div
      className={clsx(css.markdown, variant === 'compact' && css.compact)}
      data-markdown-variant={variant === 'compact' ? variant : undefined}
    >
      {children}
    </div>
  )
  if (onActionPrompt === undefined) return content
  return (
    <MarkdownDelegateProvider
      {...outerDelegate}
      onActionPrompt={onActionPrompt}
    >
      {content}
    </MarkdownDelegateProvider>
  )
})

/** Props of {@link IntelligentMarkdown}. */
export interface IntelligentMarkdownProps extends Omit<MarkdownTextProps, 'intelligentUi' | 'labels'> {
  /** Optional localized Markdown and Intelligent UI chrome labels; defaults to English chrome when omitted. */
  readonly labels?: MarkdownLabels | undefined
}

/**
 * Convenience wrapper rendering {@link MarkdownText} with Intelligent UI
 * enabled (Streamdown streaming healer, interactive generative-UI widgets,
 * Mermaid/SVG/HTML artifact previews, research list auto-cards, and compact
 * inline citation pills).
 * @param props - Markdown source, optional streaming flag, optional mention/text renderer, and localized labels.
 * @returns Rendered Intelligent Markdown document.
 */
export const IntelligentMarkdown = memo(function IntelligentMarkdown({
  labels = defaultIntelligentMarkdownLabels,
  ...rest
}: IntelligentMarkdownProps) {
  return <MarkdownText {...rest} labels={labels} intelligentUi />
})
