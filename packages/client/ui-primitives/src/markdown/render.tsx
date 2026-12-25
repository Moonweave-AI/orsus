/**
 * Direct mdast→React markdown renderer. Replaces the react-markdown /
 * remark-rehype pipeline with one switch over parsed nodes so streaming can
 * cache frozen blocks as React elements; the rendered DOM is pinned
 * byte-for-byte by `tests/fixtures/markdown-dom` and must not drift.
 *
 * External link and image destinations pass a protocol allowlist; settled
 * local file links use an explicit owner callback. Images additionally require
 * absolute HTTP(S), raw HTML renders as literal text (no HTML enters the
 * DOM), and KaTeX runs without trusted commands. Fragment-anchor URLs fail
 * the allowlist, so footnote references and back-references render as plain
 * text rather than in-page links.
 *
 * Merge-extensible node unions fall through the documented default (render
 * nothing) rather than ending in assertNever: grammars registered elsewhere
 * may add node types this renderer has no mapping for.
 */

import { Fragment, createElement, useCallback, useState } from 'react'
import type { Key, ReactNode } from 'react'
import clsx from 'clsx'
import { parseEntityUri, scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import type * as Md from 'mdast'
import type {} from 'mdast-util-math'
import { normalizeUri } from 'micromark-util-sanitize-uri'
import type { CodeToolbarLabels } from '../CodeToolbar.tsx'
import { chipRef, EntityChip, EntityEmbedCard, type EntitySurfaceHost } from '../EntitySurfaceContext.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import { parseFileLink } from './file-link.ts'
import { renderTexToReact } from './katex.tsx'
import { LinkIconMedium, classifyLinkPath } from '../LinkIcon.tsx'
import { useMarkdownDelegate, type MarkdownActionPromptHandler, type MarkdownUrlFilter } from './MarkdownDelegate.tsx'
import { HoverCard } from '../HoverCard.tsx'
import { ImageLightbox } from '../ImageLightbox.tsx'
import { ImagePreview } from '../ImagePreview.tsx'
import type { PositionedBlock } from './incremental.ts'
import {
  InlineCitationPill,
  IntelligentArtifactBlock,
  IntelligentWidgetBlock,
  ResearchListCards,
  tryParseResearchList,
} from './IntelligentWidgets.tsx'
import { resolveIntelligentUiLabels, type IntelligentUiLabels } from './locales.ts'
import { INTELLIGENT_UI_FENCE_LANGS } from './streamdown.ts'
import css from './MarkdownText.module.css'

/** Copy-button labels forwarded to fence CodeBlocks (this package is cordis-free, so copy arrives via props). */
export interface MarkdownCodeLabels {
  /** Copy-button idle label. */
  copyLabel: string
  /** Copy-button label during the post-copy confirmation window. */
  copiedLabel: string
  /** Shared card controls; omitted for custom toolbar layouts. */
  toolbarLabels?: CodeToolbarLabels | undefined
}

/** Localized chrome for a Markdown document. */
export interface MarkdownLabels {
  code: MarkdownCodeLabels
  footnotes: string
  /** Optional localized copy for Intelligent UI widgets, artifacts, and citations. */
  intelligent?: Partial<IntelligentUiLabels> | undefined
}

function sanitizeUrl(url: string): string {
  if (url.startsWith('#')) return url
  try {
    const parsed = new URL(url)
    if (parsed.username !== '' || parsed.password !== '') return ''
    switch (parsed.protocol) {
      case 'http:':
      case 'https:':
      case 'mailto:':
        return url
      default:
        return ''
    }
  } catch {
    // Relative and otherwise unparsable destinations are disallowed alongside
    // disallowed protocols; new URL() has no other failure mode for strings.
    return ''
  }
}

function remoteImageUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.username !== '' || parsed.password !== '') return undefined
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : undefined
  } catch {
    // Same single failure mode as above: not an absolute URL.
    return undefined
  }
}

/** Rewritten images may use Web media protocols or the Desktop application's file route. */
function vocabularyImageUrl(url: string): string | undefined {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:' || protocol === 'blob:' || protocol === 'data:'
      || url.startsWith('orsus-app://app/api/file?')
      ? url
      : undefined
  } catch {
    // A vocabulary result must be an absolute URL; anything else stays a miss.
    return undefined
  }
}

/**
 * The displayable source for one image destination: absolute HTTP(S) as
 * authored, otherwise the context's local-path vocabulary when it vouches for
 * the destination. Either miss leaves the authored fallback (alt text) to the
 * caller.
 * @param url - The authored markdown destination.
 * @param pathImages - Rewriting vocabulary, when the render pass has one.
 * @returns The displayable image URL, or undefined.
 */
function imageSource(url: string, pathImages: MarkdownPathImages | undefined): string | undefined {
  const remote = remoteImageUrl(sanitizeUrl(normalizeUri(url)))
  if (remote !== undefined) return remote
  const rewritten = pathImages?.resolve(url)
  return rewritten === undefined ? undefined : vocabularyImageUrl(rewritten)
}

/** Link/image reference targets collected from a document (first definition per identifier wins, as in CommonMark). */
export interface ReferenceTargets {
  /** Link/image definitions keyed by upper-cased identifier. */
  definitions: Map<string, Md.Definition>
  /** Footnote definitions keyed by upper-cased identifier. */
  footnotes: Map<string, Md.FootnoteDefinition>
}

/**
 * Create an empty {@link ReferenceTargets}.
 * @returns Fresh empty maps.
 */
export function createReferenceTargets(): ReferenceTargets {
  return { definitions: new Map(), footnotes: new Map() }
}

/**
 * Record every definition and footnote definition under `nodes` into
 * `targets`, depth-first, keeping the first definition per identifier.
 * @param nodes - Subtrees to walk (top-level blocks or any nested children).
 * @param targets - Accumulator, typically shared across incremental segments.
 */
export function collectReferenceTargets(
  nodes: readonly Md.RootContent[],
  targets: ReferenceTargets,
): void {
  for (const node of nodes) {
    if (node.type === 'definition') {
      const id = node.identifier.toUpperCase()
      if (!targets.definitions.has(id)) targets.definitions.set(id, node)
    } else if (node.type === 'footnoteDefinition') {
      const id = node.identifier.toUpperCase()
      if (!targets.footnotes.has(id)) targets.footnotes.set(id, node)
    }
    if ('children' in node) collectReferenceTargets(node.children, targets)
  }
}

/**
 * Local-path image vocabulary for image destinations: the owner maps an
 * authored destination that fails the remote-URL allowlist (an absolute local
 * file path, for example) to a displayable URL it can vouch for. Absent
 * wherever no such vocabulary exists, authored local destinations keep their
 * documented fallback (the image's alt text). Rewritten destinations must be
 * absolute; the renderer re-checks their protocol before emitting them.
 */
export interface MarkdownPathImages {
  /**
   * Resolve one authored image destination.
   * @param value - The destination exactly as the markdown author wrote it.
   * @returns A displayable absolute URL, or undefined when the destination
   * names no displayable image — it then stays inert alt text.
   */
  resolve(value: string): string | undefined
}

/**
 * File-mention affordance for inline code: the owner resolves an authored
 * token to the file it names, using its own vocabulary of real files — the
 * renderer never guesses at what looks like a path.
 */
export interface MarkdownFileMentions {
  /**
   * Resolve one inline-code token.
   * @param value - The authored token, exactly as written.
   * @returns The opener with its accessible label and full-path title, or
   * undefined when the token names no known file — it then stays inert code.
   */
  resolve(value: string): { open: () => void; label: string; title: string } | undefined
}

/** One fenced code block offered to the owner for its own presentation. */
export interface MarkdownFence {
  /** Fence language as written, up to the first non-word character. */
  readonly lang: string
  /** Source inside the fence so far. */
  readonly code: string
  /** The message is still being written. */
  readonly streaming: boolean
  /** The fence has its closing line, or the message is complete. */
  readonly closed: boolean
}

/**
 * Present a fence in place of the code block. Pass a reference-stable function: a new identity discards the streaming
 * render cache.
 * @param fence - the fence and its progress.
 * @returns the presentation, or undefined to keep the stock rendering.
 */
export type MarkdownFenceRenderer = (fence: MarkdownFence) => ReactNode | undefined

/**
 * One render pass's state: immutable options and targets plus the footnote
 * numbering accumulated in document order while references render.
 */
export interface MarkdownRenderContext {
  /** Streaming arm: fences highlight incrementally as they grow; TeX (including ```math fences) stays literal until the settled pass. */
  readonly streaming: boolean
  /** Localized fence copy-button labels. */
  readonly labels: MarkdownLabels
  /** Inside a blockquote's children: tables there always fill the quote's width. */
  readonly inBlockquote?: boolean
  /** Inline-code file mentions; absent wherever no opener vocabulary exists. */
  readonly fileMentions: MarkdownFileMentions | undefined
  /** Local-path image vocabulary; absent wherever no rewriting owner exists. */
  readonly pathImages: MarkdownPathImages | undefined
  /** Inside an anchor's children: interactive mentions must not nest there. */
  readonly inLink?: boolean
  /** Reference targets visible to this pass. */
  readonly targets: ReferenceTargets
  /** Footnote identifiers in first-reference order; a footnote's number is its 1-based index here. */
  readonly footnoteOrder: string[]
  /** References rendered per identifier; drives the section's back-reference count. */
  readonly footnoteCounts: Map<string, number>
  /** Opt-in Intelligent UI rendering (generative widgets, artifact previews, research auto-cards, citation pills). */
  readonly intelligentUi?: boolean | undefined
  /** Render key of a trailing unclosed UI widget fence while streaming. */
  readonly unclosedUiBlockKey?: Key | undefined
  /** Owner presentation of fences; consulted before every other fence rendering. */
  readonly renderFence?: MarkdownFenceRenderer | undefined
  /** Render key of a trailing fence without its closing line while streaming. */
  readonly unclosedFenceBlockKey?: Key | undefined
  /** Optional inline text segment renderer (e.g. `@mention` avatar chips) applied outside links and code. */
  readonly renderInlineText?: ((text: string) => ReactNode) | undefined
  /** Active shell EntitySurfaceHost; when undefined/null, stock Markdown DOM stays byte-for-byte unchanged. */
  readonly entitySurface?: EntitySurfaceHost | null | undefined
  /** Optional follow-up action handler forwarded into declarative Intelligent UI widgets. */
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}

/**
 * Render top-level blocks. Nodes that render nothing (definitions, unmapped
 * types) are dropped rather than kept as null placeholders, matching the
 * replaced pipeline's child lists so separator newlines land identically.
 * @param blocks - Blocks with their stream-stable render keys.
 * @param context - The pass state; footnote numbering mutates in document order.
 * @returns One React node per rendered block.
 */
export function renderBlocks(
  blocks: readonly PositionedBlock[],
  context: MarkdownRenderContext,
): ReactNode[] {
  return blocks
    .map(block => renderNode(block.node, block.key, context))
    .filter(element => element !== null)
}

/**
 * Interleave the newline text nodes the replaced pipeline emitted between
 * block-level children. They are invisible between elements but coalesce
 * into adjacent literal raw-HTML text, where the DOM parity fixtures pin
 * them.
 * @param elements - Rendered block children with empty renders already dropped.
 * @param edges - Also emit the leading and trailing newline (hast's loose wrap).
 * @returns The interleaved children.
 */
export function wrapBlockChildren(elements: readonly ReactNode[], edges: boolean): ReactNode[] {
  const wrapped: ReactNode[] = []
  for (const element of elements) {
    if (edges || wrapped.length > 0) wrapped.push('\n')
    wrapped.push(element)
  }
  if (edges && elements.length > 0) wrapped.push('\n')
  return wrapped
}

/**
 * A block child rendered for a parent that must tell paragraphs apart from
 * other blocks (list items unwrap them when tight; footnote bodies receive
 * their back-references inside the trailing paragraph).
 */
type BlockEntry = { paragraph: ReactNode[] } | { element: ReactNode }

/** Render container children into {@link BlockEntry} values, dropping empty renders. */
function renderBlockEntries(
  blocks: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): BlockEntry[] {
  const entries: BlockEntry[] = []
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'paragraph') {
      entries.push({ paragraph: renderChildren(block.children, context) })
    } else {
      const element = renderNode(block, index, context)
      if (element !== null) entries.push({ element })
    }
  }
  return entries
}

function plainLinkLabel(children: readonly Md.PhrasingContent[]): string | undefined {
  let out = ''
  for (const child of children) {
    if (child.type === 'text' || child.type === 'inlineCode') out += child.value
    else if (child.type === 'strong' || child.type === 'emphasis') {
      const inner = plainLinkLabel(child.children)
      if (inner === undefined) return undefined
      out += inner
    } else {
      return undefined
    }
  }
  const trimmed = out.trim()
  return trimmed === '' ? undefined : trimmed
}

function isSafeHttpDestination(url: string): string | undefined {
  const safe = sanitizeUrl(normalizeUri(url))
  if (safe === '' || safe.startsWith('#') || safe.startsWith('mailto:')) return undefined
  return safe
}

function isCompactCitationLink(node: Md.Link): { href: string; label: string } | undefined {
  const href = isSafeHttpDestination(node.url)
  if (href === undefined) return undefined
  const label = plainLinkLabel(node.children)
  if (label === undefined || label.length > 48) return undefined
  if (/^\[?\d{1,3}\]?$/.test(label)) {
    return { href, label: label.replace(/^\[|\]$/g, '') }
  }
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(label)) {
    return { href, label: label.replace(/^www\./i, '') }
  }
  return undefined
}

function isWrappedCitationCandidate(node: Md.RootContent): { href: string; label: string } | undefined {
  if (node.type !== 'link') return undefined
  const href = isSafeHttpDestination(node.url)
  if (href === undefined) return undefined
  const label = plainLinkLabel(node.children)
  if (label === undefined || label.length > 40) return undefined
  return { href, label }
}

function renderChildren(
  nodes: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): ReactNode[] {
  if (context.intelligentUi !== true || context.inLink === true) {
    return nodes.map((node, index) => renderNode(node, index, context))
  }
  const intelligentLabels = resolveIntelligentUiLabels(context.labels.intelligent, context.labels.code.copyLabel)
  const out: ReactNode[] = []
  let i = 0
  while (i < nodes.length) {
    const prev = nodes[i - 1]
    const cur = nodes[i]
    if (cur === undefined) break
    const next = nodes[i + 1]
    const wrapped = isWrappedCitationCandidate(cur)
    if (
      wrapped !== undefined
      && prev !== undefined && prev.type === 'text'
      && next !== undefined && next.type === 'text'
      && ((prev.value.endsWith('(') && next.value.startsWith(')'))
        || (prev.value.endsWith('（') && next.value.startsWith('）'))
        || (prev.value.endsWith('[') && next.value.startsWith(']')))
    ) {
      // Replace the previously pushed trailing opener text node with its trimmed text.
      const prevTrimmed = prev.value.slice(0, -1)
      out[out.length - 1] = prevTrimmed === ''
        ? null
        : context.renderInlineText !== undefined ? context.renderInlineText(prevTrimmed) : prevTrimmed
      out.push(
        <InlineCitationPill
          key={`cite-${i}`}
          href={wrapped.href}
          label={wrapped.label}
          ariaPrefix={intelligentLabels.citationAria}
        />,
      )
      const nextTrimmed = next.value.slice(1)
      if (nextTrimmed !== '') {
        out.push(
          <Fragment key={`after-cite-${i + 1}`}>
            {context.renderInlineText !== undefined ? context.renderInlineText(nextTrimmed) : nextTrimmed}
          </Fragment>,
        )
      }
      i += 2
      continue
    }
    out.push(renderNode(cur, i, context))
    i += 1
  }
  return out
}

function renderTextWithEntities(
  value: string,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const matches = (value.includes('orsus://') || value.includes('cantilune://') || value.includes('dsh://') || value.includes('[[') || /\b(?:CAN-\d+|doc:|db:|goal:|proj:|run:|session:|person:|agent:|file:)/u.test(value))
    ? scanEntityRefs(value)
    : []
  if (matches.length === 0) {
    if (context.renderInlineText !== undefined) {
      return <Fragment key={key}>{context.renderInlineText(value)}</Fragment>
    }
    return value
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (let idx = 0; idx < matches.length; idx += 1) {
    const match = matches[idx]
    if (match === undefined) continue
    if (match.start > cursor) {
      const slice = value.slice(cursor, match.start)
      parts.push(
        context.renderInlineText !== undefined
          ? <Fragment key={`t-${idx}`}>{context.renderInlineText(slice)}</Fragment>
          : slice,
      )
    }
    parts.push(
      <EntityChip
        key={`e-${idx}-${match.ref.kind}-${match.ref.id}`}
        {...chipRef(match.ref)}
      />,
    )
    cursor = match.end
  }
  if (cursor < value.length) {
    const tail = value.slice(cursor)
    parts.push(
      context.renderInlineText !== undefined
        ? <Fragment key="t-end">{context.renderInlineText(tail)}</Fragment>
        : tail,
    )
  }
  return <Fragment key={key}>{parts}</Fragment>
}

function standaloneEntityEmbed(node: Md.Paragraph): {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string | undefined
  readonly anchor?: string | undefined
  readonly label?: string | undefined
} | undefined {
  if (node.children.length !== 1) return undefined
  const only = node.children[0]
  if (only === undefined) return undefined
  if (only.type === 'link' && (only.url.startsWith('orsus://') || only.url.startsWith('cantilune://') || only.url.startsWith('dsh://'))) {
    const parsed = parseEntityUri(only.url)
    if (parsed === undefined) return undefined
    const labelText = only.children
      .filter((child): child is Md.Text => child.type === 'text')
      .map(child => child.value)
      .join('')
      .trim()
    return {
      kind: parsed.kind,
      id: parsed.id,
      spaceId: parsed.spaceId,
      anchor: parsed.anchor,
      ...(labelText === '' || labelText === only.url ? {} : { label: labelText }),
    }
  }
  if (only.type === 'text') {
    const trimmed = only.value.trim()
    if (!trimmed.startsWith('orsus://') && !trimmed.startsWith('cantilune://') && !trimmed.startsWith('dsh://') && !trimmed.startsWith('[[') && !trimmed.startsWith('![[')) return undefined
    const matches = scanEntityRefs(trimmed, { includeShorthand: false })
    if (matches.length === 1 && matches[0] !== undefined && matches[0].start === 0 && matches[0].end === trimmed.length) {
      const ref = matches[0].ref
      return {
        kind: ref.kind,
        id: ref.id,
        spaceId: ref.spaceId,
        anchor: ref.anchor,
        label: ref.label,
      }
    }
  }
  return undefined
}

function renderNode(node: Md.RootContent, key: Key, context: MarkdownRenderContext): ReactNode {
  switch (node.type) {
    case 'text':
      if (context.entitySurface != null && context.inLink !== true) {
        return renderTextWithEntities(node.value, key, context)
      }
      if (context.renderInlineText !== undefined && context.inLink !== true) {
        return <Fragment key={key}>{context.renderInlineText(node.value)}</Fragment>
      }
      return node.value
    case 'paragraph': {
      if (context.entitySurface != null && context.inBlockquote !== true) {
        const embed = standaloneEntityEmbed(node)
        if (embed !== undefined) {
          return (
            <EntityEmbedCard
              key={key}
              kind={embed.kind}
              id={embed.id}
              spaceId={embed.spaceId}
              anchor={embed.anchor}
              label={embed.label}
            />
          )
        }
      }
      return <p key={key}>{renderChildren(node.children, context)}</p>
    }
    case 'heading':
      return createElement(`h${node.depth}`, { key }, ...renderChildren(node.children, context))
    case 'blockquote':
      return (
        <blockquote key={key}>
          {wrapBlockChildren(
            renderChildren(node.children, { ...context, inBlockquote: true }).filter(child => child !== null),
            true,
          )}
        </blockquote>
      )
    case 'thematicBreak':
      return <hr key={key} />
    case 'break':
      // The replaced pipeline emitted a newline text node after each <br>.
      return <Fragment key={key}><br />{'\n'}</Fragment>
    case 'strong':
      return <strong key={key}>{renderChildren(node.children, context)}</strong>
    case 'emphasis':
      return <em key={key}>{renderChildren(node.children, context)}</em>
    case 'delete':
      return <del key={key}>{renderChildren(node.children, context)}</del>
    case 'inlineCode': {
      // Parity with mdast-util-to-hast: inline code renders line endings as spaces.
      const value = node.value.replace(/\r?\n|\r/g, ' ')
      // An inline-code token that is entirely an absolute HTTP(S) URL keeps
      // its code chrome and gains the same safe external anchor as a link;
      // commands, partial URLs, and other schemes stay inert. The value is
      // authored text, not a parsed destination, so no normalizeUri: port,
      // path, and query render unchanged.
      const href = inlineCodeHttpUrl(value)
      if (href !== undefined) return <code key={key}>{renderSafeLink(href, [value], 'link')}</code>
      // A token the owner's file-mention vocabulary recognizes opens that
      // file; the resolver, not this renderer, decides what names a file.
      // Inside an anchor the token stays inert — a button cannot nest there.
      const mention = context.inLink === true ? undefined : context.fileMentions?.resolve(value)
      if (mention !== undefined) {
        return (
          <code key={key}>
            <button
              type="button"
              className={css.fileMention}
              title={mention.title}
              aria-label={mention.label}
              onClick={mention.open}
            >
              <LinkIconMedium kind={classifyLinkPath(value)} className={css.linkIcon} />
              {value}
            </button>
          </code>
        )
      }
      return <code key={key}>{value}</code>
    }
    case 'html':
      // No HTML parser enters the pipeline: raw HTML stays literal text.
      return node.value
    case 'code':
      return renderCode(node, key, context)
    case 'math':
      return <Fragment key={key}>{renderTexToReact(node.value, true)}</Fragment>
    case 'inlineMath':
      return <Fragment key={key}>{renderTexToReact(node.value, false)}</Fragment>
    case 'list':
      return renderList(node, key, context)
    case 'listItem':
      // Reachable only in hand-built trees: the grammar emits items inside lists.
      return renderListItem(node, listItemLoose(node), key, context)
    case 'table':
      return renderTable(node, key, context)
    case 'link': {
      if (context.entitySurface != null && (node.url.startsWith('orsus://') || node.url.startsWith('cantilune://') || node.url.startsWith('dsh://'))) {
        const parsed = parseEntityUri(node.url)
        if (parsed !== undefined) {
          const labelText = node.children
            .filter((child): child is Md.Text => child.type === 'text')
            .map(child => child.value)
            .join('')
            .trim()
          return (
            <EntityChip
              key={key}
              kind={parsed.kind}
              id={parsed.id}
              spaceId={parsed.spaceId}
              anchor={parsed.anchor}
              label={labelText === '' || labelText === node.url ? undefined : labelText}
            />
          )
        }
      }
      if (context.intelligentUi === true) {
        const citation = isCompactCitationLink(node)
        if (citation !== undefined) {
          const intelligentLabels = resolveIntelligentUiLabels(context.labels.intelligent, context.labels.code.copyLabel)
          return (
            <InlineCitationPill
              key={key}
              href={citation.href}
              label={citation.label}
              ariaPrefix={intelligentLabels.citationAria}
            />
          )
        }
      }
      return renderAnchor(
        node.url, renderChildren(node.children, { ...context, inLink: true }), key,
        !anchorWrapsOnlyImages(node.children), context.streaming,
      )
    }
    case 'linkReference':
      return renderLinkReference(node, key, context)
    case 'image':
      return renderImage(node.url, node.alt ?? '', key, context)
    case 'imageReference':
      return renderImageReference(node, key, context)
    case 'footnoteReference':
      return renderFootnoteReference(node, key, context)
    case 'definition':
    case 'footnoteDefinition':
      // Targets render elsewhere: definitions resolve references in place;
      // footnote bodies render in the trailing section.
      return null
    default:
      // Documented default for the merge-extensible union: node types without
      // a mapping (tableRow/tableCell outside a table, frontmatter, future
      // grammar contributions) render nothing.
      return null
  }
}

function renderCode(node: Md.Code, key: Key, context: MarkdownRenderContext): ReactNode {
  const language = node.lang ?? undefined
  // The replaced pipeline recovered the grammar id from the hast class with
  // /language-([\w-]+)/, which truncates at the first non-word character.
  const lang = language === undefined ? undefined : /^[\w-]+/.exec(language)?.[0]
  if (context.renderFence !== undefined && lang !== undefined) {
    const presented = context.renderFence({
      lang,
      code: node.value,
      streaming: context.streaming,
      closed: !context.streaming || context.unclosedFenceBlockKey !== key,
    })
    if (presented !== undefined) return <Fragment key={key}>{presented}</Fragment>
  }
  if (context.intelligentUi === true && lang !== undefined) {
    const normalizedLang = lang.toLowerCase()
    const intelligentLabels = resolveIntelligentUiLabels(context.labels.intelligent, context.labels.code.copyLabel)
    if (INTELLIGENT_UI_FENCE_LANGS.has(normalizedLang)) {
      return (
        <IntelligentWidgetBlock
          key={key}
          code={node.value}
          streaming={context.streaming}
          unclosed={context.streaming && context.unclosedUiBlockKey === key}
          labels={intelligentLabels}
          copyLabel={context.labels.code.copyLabel}
          copiedLabel={context.labels.code.copiedLabel}
          toolbarLabels={context.labels.code.toolbarLabels}
          onActionPrompt={context.onActionPrompt}
        />
      )
    }
    if (
      node.value !== ''
      && (normalizedLang === 'mermaid' || normalizedLang === 'svg' || normalizedLang === 'html' || normalizedLang === 'html-preview')
    ) {
      const artifactKind = normalizedLang === 'html-preview' ? 'html' : normalizedLang
      return (
        <IntelligentArtifactBlock
          key={key}
          kind={artifactKind}
          code={node.value}
          streaming={context.streaming}
          labels={intelligentLabels}
          copyLabel={context.labels.code.copyLabel}
          copiedLabel={context.labels.code.copiedLabel}
          toolbarLabels={context.labels.code.toolbarLabels}
        />
      )
    }
  }
  if (node.value === '') {
    // Parity: the replaced pipeline kept the stock <pre> for an empty fence.
    return (
      <pre key={key}>
        <code className={language === undefined ? undefined : `language-${language}`} />
      </pre>
    )
  }
  if (!context.streaming && lang === 'math') {
    // ```math fences render as display TeX once settled (rehype-katex parity);
    // its text extraction saw the code block's trailing newline.
    return <Fragment key={key}>{renderTexToReact(`${node.value}\n`, true)}</Fragment>
  }
  return (
    <CodeBlock
      key={key}
      // The replaced hast pipeline appended one synthetic newline that
      // CodeBlock's display trim removes; feeding the bare value would make
      // that trim eat a REAL trailing blank line inside the fence instead.
      code={`${node.value}\n`}
      lang={lang}
      // Streaming keys are source offsets, stable while the fence grows, so
      // the CodeBlock instance (and its incremental highlight session)
      // survives every chunk. A fence whose info string is still mid-chunk
      // has no content yet and took the empty-fence arm above, so `lang`
      // here is final: it can never re-resolve to a different grammar.
      streaming={context.streaming}
      copyLabel={context.labels.code.copyLabel}
      copiedLabel={context.labels.code.copiedLabel}
      toolbarLabels={context.labels.code.toolbarLabels}
    />
  )
}

/** A list is loose when it or any of its items is spread; every item then keeps its paragraphs. */
function listLoose(list: Md.List): boolean {
  return (list.spread ?? false) || list.children.some(listItemLoose)
}

function listItemLoose(item: Md.ListItem): boolean {
  return item.spread ?? item.children.length > 1
}

function renderList(node: Md.List, key: Key, context: MarkdownRenderContext): ReactNode {
  if (context.intelligentUi === true) {
    const researchItems = tryParseResearchList(node)
    if (researchItems !== undefined) {
      const intelligentLabels = resolveIntelligentUiLabels(context.labels.intelligent, context.labels.code.copyLabel)
      return <ResearchListCards key={key} items={researchItems} labels={intelligentLabels} />
    }
  }
  const loose = listLoose(node)
  const properties: { start?: number; className?: string } = {}
  if (typeof node.start === 'number' && node.start !== 1) properties.start = node.start
  if (node.children.some(item => typeof item.checked === 'boolean')) {
    properties.className = 'contains-task-list'
  }
  return createElement(
    node.ordered === true ? 'ol' : 'ul',
    { key, ...properties },
    ...node.children.map((item, index) => renderListItem(item, loose, index, context)),
  )
}

function renderListItem(
  item: Md.ListItem,
  loose: boolean,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const entries = renderBlockEntries(item.children, context)
  const task = typeof item.checked === 'boolean'
  if (task) {
    const checkbox = <input key="task-checkbox" type="checkbox" checked={item.checked === true} disabled />
    const head = entries[0]
    if (head !== undefined && 'paragraph' in head) {
      head.paragraph = head.paragraph.length > 0 ? [checkbox, ' ', ...head.paragraph] : [checkbox]
    } else {
      entries.unshift({ paragraph: [checkbox] })
    }
  }
  // Newline placement and tight-paragraph unwrapping mirror
  // mdast-util-to-hast's list-item handler: a newline before every child
  // except a tight leading paragraph, and after a trailing non-paragraph
  // (or any trailing child when loose).
  const parts: ReactNode[] = []
  for (const [index, entry] of entries.entries()) {
    const isParagraph = 'paragraph' in entry
    if (loose || index !== 0 || !isParagraph) parts.push('\n')
    if (!isParagraph) parts.push(entry.element)
    else if (loose) parts.push(<p key={`p-${index}`}>{entry.paragraph}</p>)
    else parts.push(<Fragment key={`p-${index}`}>{entry.paragraph}</Fragment>)
  }
  const tail = entries[entries.length - 1]
  if (tail !== undefined && (loose || !('paragraph' in tail))) parts.push('\n')
  return (
    <li key={key} className={task ? 'task-list-item' : undefined}>
      {parts}
    </li>
  )
}

function renderTable(node: Md.Table, key: Key, context: MarkdownRenderContext): ReactNode {
  const align = node.align ?? null
  const [headRow, ...bodyRows] = node.children
  const columns = align === null ? headRow?.children.length ?? 0 : align.length
  // Four or more columns read as a comparison matrix: the block keeps the
  // table at natural width and exposes the stable `md-table-wide` hook so a
  // hosting layout (the chat transcript) can widen it past the message
  // column. Narrower tables — and any table inside a blockquote — fill the
  // column and wrap instead (deepsuite chat TableWrapper parity).
  const wide = columns >= 4 && context.inBlockquote !== true
  return (
    // Wide tables rest with overflow-x hidden (the hover-revealed bar in
    // MarkdownText.module.css), which drops Chromium's implicit scroller
    // focusability — the explicit tabindex keeps them keyboard-reachable,
    // and :focus-visible restores scrolling.
    <div
      key={key}
      className={clsx(css.tableScroll, wide ? 'md-table-wide' : css.tableFill)}
      tabIndex={wide ? 0 : undefined}
    >
      <table>
        {headRow !== undefined && <thead>{renderTableRow(headRow, 'th', align, 0, context)}</thead>}
        {bodyRows.length > 0 && (
          <tbody>
            {bodyRows.map((row, index) => renderTableRow(row, 'td', align, index + 1, context))}
          </tbody>
        )}
      </table>
    </div>
  )
}

function renderTableRow(
  row: Md.TableRow,
  cellTag: 'th' | 'td',
  align: readonly Md.AlignType[] | null,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  // With column alignment present, every row renders exactly one cell per
  // column, padding or truncating the row (mdast-util-to-hast parity).
  const length = align === null ? row.children.length : align.length
  const cells: ReactNode[] = []
  for (let index = 0; index < length; index++) {
    const cell = row.children[index]
    const alignValue = align?.[index]
    cells.push(createElement(
      cellTag,
      // hast-util-to-jsx-runtime's default tableCellAlignToStyle turned the
      // deprecated align attribute into an inline style; keep that DOM.
      { key: index, style: alignValue == null ? undefined : { textAlign: alignValue } },
      ...(cell === undefined ? [] : renderChildren(cell.children, context)),
    ))
  }
  return <tr key={key}>{cells}</tr>
}

/**
 * True when an anchor's markdown children are all images, so the anchor is a
 * clickable picture (badge, thumbnail): the leading URL glyph would dangle
 * beside the image instead of leading link text, so those anchors skip it.
 */
function anchorWrapsOnlyImages(children: Md.PhrasingContent[]): boolean {
  return children.length > 0 && children.every(child => child.type === 'image' || child.type === 'imageReference')
}

/** Anchor over an already-authored href: allowlisted or unwrapped, with optional owner navigation for HTTP(S). */
function renderSafeLink(href: string, children: ReactNode[], key: Key, glyph = true): ReactNode {
  const safeHref = sanitizeUrl(href)
  if (safeHref === '') return <Fragment key={key}>{children}</Fragment>
  return <MarkdownAnchor key={key} href={safeHref} glyph={glyph}>{children}</MarkdownAnchor>
}

function applyMarkdownUrlFilter(href: string, filterUrl: MarkdownUrlFilter | undefined): string | undefined {
  if (filterUrl === undefined) return href
  const decision = filterUrl(href)
  if (decision === false || decision === undefined) return undefined
  if (decision === true) return href
  const sanitized = sanitizeUrl(decision)
  return sanitized === '' ? undefined : sanitized
}

function MarkdownAnchor({ href, glyph, children }: {
  readonly href: string
  readonly glyph: boolean
  readonly children: ReactNode[]
}): ReactNode {
  const { openExternalLink, openInternalLink, filterUrl } = useMarkdownDelegate()
  const allowedHref = applyMarkdownUrlFilter(href, filterUrl)
  if (allowedHref === undefined) return <>{children}</>
  const internal = allowedHref.startsWith('#')
  const external = !internal && ['http:', 'https:'].includes(new URL(allowedHref).protocol)
  const open = external ? openExternalLink : undefined
  return (
    <a
      href={allowedHref}
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      onClick={open === undefined && !(internal && openInternalLink !== undefined) ? undefined : (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (internal) {
          if (openInternalLink?.(allowedHref) === true) event.preventDefault()
        } else {
          event.preventDefault()
          open?.(allowedHref)
        }
      }}
    >
      {glyph && <LinkIconMedium kind="url" href={allowedHref} className={css.linkIcon} />}
      {children}
    </a>
  )
}

/** Local destinations use the scoped file delegate after settlement. */
function renderAnchor(url: string, children: ReactNode[], key: Key, glyph = true, streaming = false): ReactNode {
  const file = streaming ? undefined : parseFileLink(url)
  if (file !== undefined) {
    return <MarkdownFileLink key={key} file={file} glyph={glyph}>{children}</MarkdownFileLink>
  }
  return renderSafeLink(normalizeUri(url), children, key, glyph)
}

function MarkdownFileLink({ file, glyph, children }: {
  readonly file: { path: string; line?: number }
  readonly glyph: boolean
  readonly children: ReactNode[]
}): ReactNode {
  const { openFile, fileImages } = useMarkdownDelegate()
  if (openFile === undefined) return <>{children}</>
  // Pure-image anchors already contain their preview and keep one navigation target.
  const preview = glyph && classifyLinkPath(file.path) === 'image' ? fileImages : undefined
  const src = preview?.resolve(file.path)
  const anchor = (
    <button
      type="button"
      className={clsx(css.fileMention, css.fileLink)}
      title={src === undefined ? file.path : undefined}
      onClick={() => { openFile(file.path, file.line === undefined ? undefined : { line: file.line }) }}
    >
      {glyph && <LinkIconMedium kind={classifyLinkPath(file.path)} className={css.linkIcon} />}
      {children}
    </button>
  )
  if (src === undefined || preview === undefined) return anchor
  return <HoverCard inline anchor={anchor}
    content={<>
      <ImagePreview src={src} alt={file.path} loadingLabel={preview.labels.loading} failedLabel={preview.labels.failed} />
      <span className={css.previewName}>{file.path.split(/[\\/]/u).pop()}</span>
    </>} />
}

/**
 * The complete inline-code value when it is exactly an absolute HTTP(S) URL
 * (no surrounding whitespace); anything else stays inert code.
 */
function inlineCodeHttpUrl(value: string): string | undefined {
  if (value.trim() !== value) return undefined
  try {
    const parsed = new URL(value)
    if (parsed.username !== '' || parsed.password !== '') return undefined
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : undefined
  } catch {
    // Not an absolute URL at all — the only way new URL() rejects a string.
    return undefined
  }
}

function renderImage(url: string, alt: string, key: Key, context: MarkdownRenderContext): ReactNode {
  return <MarkdownImage key={`${key}:${url}`} destination={url} alt={alt}
    pathImages={context.pathImages} streaming={context.streaming} inLink={context.inLink === true} />
}

function MarkdownImage({ destination, alt, pathImages, streaming, inLink }: {
  destination: string
  alt: string
  pathImages: MarkdownPathImages | undefined
  streaming: boolean
  inLink: boolean
}): ReactNode {
  const { fileImages, holdRemoteImages } = useMarkdownDelegate()
  const [shown, setShown] = useState(false)
  const file = streaming ? undefined : parseFileLink(destination)
  const src = (file === undefined ? undefined : fileImages?.resolve(file.path)) ?? imageSource(destination, pathImages)
  if (src === undefined) return <span className={css.imageAlt}>{alt}</span>
  if (!shown && holdRemoteImages !== undefined && remoteImageUrl(src) !== undefined) {
    // The activation must not also follow a link wrapped around the image.
    return <button type="button" className={css.heldImage} onClick={(event) => {
      event.preventDefault()
      event.stopPropagation()
      setShown(true)
    }}>{holdRemoteImages(new URL(src).host, alt)}</button>
  }
  return <LoadedMarkdownImage key={src} src={src} alt={alt} destination={destination} preview={inLink ? undefined : fileImages} />
}

function LoadedMarkdownImage({ src, alt, destination, preview }: {
  src: string
  alt: string
  destination: string
  preview: ReturnType<typeof useMarkdownDelegate>['fileImages']
}): ReactNode {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  if (failed) return <span className={css.imageAlt}>{preview === undefined ? '' : `${preview.labels.failed} · `}{alt || destination}</span>
  const img = <img className={css.image} src={src} alt={alt}
    onError={() => { setFailed(true) }} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
  if (preview === undefined) return img
  return <>
    <button type="button" className={css.imageButton} title={preview.labels.open}
      aria-label={alt ? `${preview.labels.open}: ${alt}` : preview.labels.open}
      onClick={() => { setOpen(true) }}>{img}</button>
    {open && <ImageLightbox src={src} alt={alt} labels={preview.labels} onClose={close} />}
  </>
}

/** The bracketed source text a reference reverts to when its definition is missing. */
function referenceSuffix(node: Md.LinkReference | Md.ImageReference): string {
  if (node.referenceType === 'collapsed') return '][]'
  if (node.referenceType === 'full') return `][${node.label ?? node.identifier}]`
  return ']'
}

function renderLinkReference(
  node: Md.LinkReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) {
    // The grammar only emits references whose definitions exist somewhere in
    // the same parse, but incremental segments and hand-built trees may still
    // present unresolved ones: revert to the bracketed source text — which is
    // not an anchor, so mentions inside it stay live.
    return <Fragment key={key}>{'['}{renderChildren(node.children, context)}{referenceSuffix(node)}</Fragment>
  }
  const rendered = renderChildren(node.children, { ...context, inLink: true })
  return renderAnchor(definition.url, rendered, key, !anchorWrapsOnlyImages(node.children), context.streaming)
}

function renderImageReference(
  node: Md.ImageReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) return `![${node.alt ?? ''}${referenceSuffix(node)}`
  return renderImage(definition.url, node.alt ?? '', key, context)
}

function renderFootnoteReference(
  node: Md.FootnoteReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const id = node.identifier.toUpperCase()
  const seen = context.footnoteCounts.get(id)
  if (seen === undefined) context.footnoteOrder.push(id)
  context.footnoteCounts.set(id, (seen ?? 0) + 1)
  // The in-page anchor fails the protocol allowlist, so only the numbered
  // superscript renders (matching the replaced pipeline's unwrapped link).
  return <sup key={key}>{String(context.footnoteOrder.indexOf(id) + 1)}</sup>
}

/**
 * Render the trailing footnote section for every footnote referenced during
 * the pass, in first-reference order, with one plain-text back-reference
 * marker per rendered reference.
 * @param context - The pass state after all blocks rendered.
 * @returns The section, or null when no referenced footnote has a definition.
 */
export function renderFootnoteSection(context: MarkdownRenderContext): ReactNode | null {
  const items: ReactNode[] = []
  for (const id of context.footnoteOrder) {
    const definition = context.targets.footnotes.get(id)
    if (definition === undefined) continue
    const count = context.footnoteCounts.get(id) ?? 0
    const backrefs: ReactNode[] = []
    for (let reference = 1; reference <= count; reference++) {
      if (backrefs.length > 0) backrefs.push(' ')
      backrefs.push('↩')
      if (reference > 1) backrefs.push(<sup key={`re-${reference}`}>{String(reference)}</sup>)
    }
    const entries = renderBlockEntries(definition.children, context)
    const tail = entries[entries.length - 1]
    const body: ReactNode[] = entries.map((entry, index) => (
      'paragraph' in entry
        ? (
          <p key={`p-${index}`}>
            {entry.paragraph}
            {entry === tail && <>{' '}{backrefs}</>}
          </p>
        )
        : entry.element
    ))
    // Without a trailing paragraph the back-references join the block list
    // itself (and pick up the wrap newlines), as in the replaced pipeline.
    if (tail === undefined || !('paragraph' in tail)) body.push(...backrefs)
    items.push(
      <li key={id} id={`user-content-fn-${normalizeUri(id.toLowerCase())}`}>
        {wrapBlockChildren(body, true)}
      </li>,
    )
  }
  if (items.length === 0) return null
  return (
    <section key="footnotes" data-footnotes className="footnotes">
      <h2 id="footnote-label" className="sr-only">{context.labels.footnotes}</h2>
      <ol>{items}</ol>
    </section>
  )
}
