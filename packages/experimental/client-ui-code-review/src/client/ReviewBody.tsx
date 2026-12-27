/** Forge prose and collapsible release notes. Only the browser's inert template sees source markup. */
import { useMemo, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { MarkdownDelegateProvider, MarkdownText, useMarkdownDelegate, type MarkdownLabels } from '@moonweaveai/orsus-client-ui-primitives'
import type { Translate } from './shared.tsx'
import css from './ReviewBody.module.css'

type Part = string | { title: string; expanded: boolean; body: Part[] }

function external(value: string): boolean {
  const url = URL.parse(value)
  return url !== null && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
}

const protectedInline = /(?<!`)(`+)(?!`).+?\1(?!`)|\$\$[^$]+\$\$|\$[^$]+\$|<https?:\/\/[^<>\s]+>/
const badge = /!\[(P[0-3])(?: badge)?\]\(https?\\?:\/\/img\.shields\.io\/badge\/P[0-3][-/][^\s()]+\)/
const inline = new RegExp(`${protectedInline.source}|${badge.source}`, 'gi')

// Markdown code and math must survive both the escaped-tag pass and the HTML tokenizer.
function prepare(text: string, html: boolean): string {
  const literal = (value: string) => html ? value.replaceAll('&', '&amp;').replaceAll('<', '&#60;') : value
  let fence = ''
  return text.split('\n').map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,}|\$\$)(.*)$/.exec(line)
    if (fence || (marker && (marker[1] !== '$$' || !marker[2]?.trim()))) {
      if (!fence) fence = marker?.[1] ?? ''
      else if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = ''
      return literal(line)
    }
    return line.replace(inline,
      (match: string, _ticks: string | undefined, priority: string | undefined) =>
        priority ? `\`${priority.toUpperCase()}\`` : literal(match))
  }).join('\n')
}

const tags = /(?:\\?<|&lt;)(\/?)([a-z][\w-]*)(?=[\s/>\\]|&gt;)((?:(?!&lt;)[^<>])*?)(?:\\?>|&gt;)/gi
const supported = new Set([
  'details', 'summary', 'p', 'div', 'blockquote', 'ul', 'ol', 'li', 'br', 'hr', 'a', 'em', 'strong', 'i', 'b', 's', 'del', 'pre', 'code',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'audio', 'video',
  'img', 'picture', 'form', 'noscript',
])

// Decode exactly one layer, confined to complete disclosures with a summary.
function markup(source: string): string {
  const tokens = source.matchAll(tags)
  const closed = new Set<string>()
  const stack: { start: number; summary: boolean; title: boolean }[] = []
  const ranges: { start: number; end: number }[] = []
  for (const token of tokens) {
    const tag = token[2]?.toLowerCase()
    if (token[1] && tag) closed.add(tag)
    if (tag === 'details') {
      if (!token[1]) stack.push({ start: token.index, summary: false, title: false })
      else {
        const section = stack.pop()
        if (section?.title) ranges.push({ start: section.start, end: token.index })
      }
    } else if (tag === 'summary') {
      const section = stack.at(-1)
      if (section && !token[1]) section.summary = true
      else if (section?.summary) section.title = true
    }
  }
  ranges.sort((a, b) => a.start - b.start)
  let range = 0
  return source.replace(tags, (raw: string, closing: string, tag: string, attrs: string, index: number) => {
    while ((ranges[range]?.end ?? Infinity) < index) range++
    const escaped = !raw.startsWith('<') || raw.endsWith('&gt;') || raw.endsWith('\\>')
    const unpaired = /^(a|b|s|i|p|code|em|strong|details|summary)$/i.test(tag) && !closed.has(tag.toLowerCase())
    if (unpaired || !supported.has(tag.toLowerCase()) || (escaped && index < (ranges[range]?.start ?? Infinity))) {
      return raw.replace('<', '&#60;')
    }
    const attributes = escaped ? attrs.replaceAll('&quot;', '"') : attrs
    return `<${closing}${tag}${attributes}>`
  })
}

function code(value: string, block: boolean): string {
  let length = block ? 3 : 1
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  const ticks = '`'.repeat(length)
  return block ? `\n\n${ticks}\n${value}\n${ticks}\n\n` : `${ticks} ${value} ${ticks}`
}

// Emit only Markdown syntax. Source elements, attributes and event handlers never enter the live tree.
function markdown(node: ChildNode, depth: number): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (node.nodeType !== Node.ELEMENT_NODE || depth > 48) return ''
  const element = node as Element
  const tag = element.localName
  if (tag === 'br') return '  \n'
  if (tag === 'hr') return '\n\n---\n\n'
  if (tag === 'code' || tag === 'pre') return code(element.textContent, tag === 'pre')
  const content = Array.from(element.childNodes, child => markdown(child, depth + 1)).join('')
  const body = content.trim()
  switch (tag) {
    case 'a': {
      const href = element.getAttribute('href')?.replace(/^https?\\:/i, scheme => scheme.replace('\\', ''))
      if (!href || !external(href)) return content
      const label = body.replace(/[[\]]/g, '\\$&')
      return `[${label}](<${new URL(href).href.replaceAll('&', '&amp;')}>)`
    }
    case 'em': case 'i': return `*${body}*`
    case 'strong': case 'b': return `**${body}**`
    case 's': case 'del': return `~~${body}~~`
    case 'blockquote': return `\n\n> ${body.replaceAll('\n', '\n> ')}\n\n`
    case 'li': {
      const marker = element.parentElement?.localName === 'ol' ? '1. ' : '- '
      return `\n${marker}${body.replaceAll('\n', '\n' + ' '.repeat(marker.length))}\n`
    }
    case 'ul': case 'ol': case 'p': case 'div': return `\n\n${body}\n\n`
    default: return /^h[1-6]$/.test(tag) ? `\n\n${'#'.repeat(Number(tag[1]))} ${body}\n\n` : content
  }
}

function sections(parent: Node, depth = 0): Part[] {
  const parts: Part[] = []
  let text = ''
  const flush = () => {
    if (text.trim()) parts.push(text.trimEnd().replace(/^\s*\n/, ''))
    text = ''
  }
  for (const child of parent.childNodes) {
    if (depth > 0 && child.nodeName === 'SUMMARY') continue
    if (depth < 24 && child.nodeName === 'DIV') {
      flush()
      parts.push(...sections(child, depth + 1))
    } else if (depth < 24 && child.nodeName === 'DETAILS') {
      const details = child as Element
      const title = details.querySelector(':scope > summary')?.textContent.trim()
      flush()
      const body = sections(details, depth + 1)
      if (title) parts.push({ title, expanded: details.hasAttribute('open'), body })
      else parts.push(...body)
    } else text += markdown(child, depth)
  }
  flush()
  return parts
}

function parse(text: string): Part[] {
  const html = /(?:<|&lt;)(?:!|[a-z][\w-]*(?:[\s/>\\]|&gt;))/i.test(text)
  if (!html) return [/img\.shields\.io/i.test(text) ? prepare(text, false) : text]
  const template = document.implementation.createHTMLDocument('').createElement('template')
  template.innerHTML = markup(prepare(text, true))
  for (const node of template.content.querySelectorAll('script,style,iframe,object,embed,svg,math,template,audio,video,img,picture,form,noscript')) {
    node.remove()
  }
  return sections(template.content)
}

function renderParts(parts: Part[], labels: MarkdownLabels): ReactNode {
  return parts.map((part, index) => typeof part === 'string'
    ? <MarkdownText key={index} text={part} variant="compact" labels={labels} />
    : <details key={index} open={part.expanded}>
      <summary><ChevronRight aria-hidden="true" size={14} strokeWidth={1.5} />{part.title}</summary>
      <div className={css.notes}>{renderParts(part.body, labels)}</div>
    </details>)
}

/**
 * Render external text without forwarding internal navigation or file access.
 * @param props - Review text and page translator.
 * @returns Markdown and keyboard-operable disclosure sections.
 */
export function ReviewBody({ text, t }: { text: string; t: Translate }): ReactNode {
  const outer = useMarkdownDelegate()
  const parts = useMemo(() => parse(text), [text])
  return (
    <MarkdownDelegateProvider openExternalLink={outer.openExternalLink}
      filterUrl={(href) => {
        if (!external(href)) return false
        const allowed = outer.filterUrl ? outer.filterUrl(href) : true
        return typeof allowed === 'string' ? external(allowed) && allowed : allowed
      }}
      holdRemoteImages={host => t('image.show', { host })}>
      <div className={css.body} key={text}>
        {renderParts(parts, {
          code: { copyLabel: t('code.copy'), copiedLabel: t('code.copied') },
          footnotes: t('code.footnotes'),
        })}
      </div>
    </MarkdownDelegateProvider>
  )
}
