/**
 * Europe PMC full-text reading: JATS XML to sections, display equations, and figure and table captions.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/jats
 */

import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { LiteratureError } from './errors.ts'
import type { ExtractedFloat, ExtractedPaper, ExtractedSection } from './types.ts'

const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: true, parseTagValue: false, trimValues: false })

/** One element of the order-preserving parse: its tag maps to the children. */
type Element = Readonly<Record<string, unknown>>

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tagOf(element: Element): string | undefined {
  return Object.keys(element).find(key => key !== '#text' && key !== ':@')
}

function childrenOf(element: Element): readonly unknown[] {
  const tag = tagOf(element)
  const value = tag === undefined ? undefined : element[tag]
  return Array.isArray(value) ? value : []
}

function textOf(nodes: readonly unknown[]): string {
  let out = ''
  for (const node of nodes.filter(isElement)) {
    const text = node['#text']
    out += typeof text === 'string' ? text : textOf(childrenOf(node))
  }
  return out.replace(/\s+/gu, ' ').trim()
}

function elements(nodes: readonly unknown[], tag: string): Element[] {
  return nodes.filter(isElement).filter(node => tagOf(node) === tag)
}

function descendants(nodes: readonly unknown[], tag: string): Element[] {
  const found: Element[] = []
  for (const node of nodes.filter(isElement)) {
    if (tagOf(node) === tag) found.push(node)
    found.push(...descendants(childrenOf(node), tag))
  }
  return found
}

function sectionsOf(nodes: readonly unknown[], trail: readonly string[]): ExtractedSection[] {
  const out: ExtractedSection[] = []
  for (const sec of elements(nodes, 'sec')) {
    const children = childrenOf(sec)
    const title = textOf(elements(children, 'title').flatMap(childrenOf)) || 'Untitled'
    const path = [...trail, title]
    const text = elements(children, 'p').map(paragraph => textOf(childrenOf(paragraph))).filter(part => part !== '').join(' ')
    if (text !== '') out.push({ title: path.join(' / '), text })
    out.push(...sectionsOf(children, path))
  }
  return out
}

function floatsOf(nodes: readonly unknown[], tag: 'fig' | 'table-wrap', fallback: string): ExtractedFloat[] {
  return descendants(nodes, tag).map((node, index) => {
    const children = childrenOf(node)
    const label = textOf(elements(children, 'label').flatMap(childrenOf)) || `${fallback} ${index + 1}`
    const caption = textOf(elements(children, 'caption').flatMap(childrenOf))
    return { label, caption }
  }).filter(entry => entry.caption !== '')
}

/**
 * Read a Europe PMC full-text document.
 * @param xml - JATS XML text.
 * @returns the extracted paper; it has no pages.
 * @throws {LiteratureError} `LITERATURE_FETCH_FAILED` when the text is not well-formed XML or holds no article body.
 */
export function parseJats(xml: string): ExtractedPaper {
  let root: readonly unknown[]
  try {
    root = parser.parse(xml) as readonly unknown[]
  } catch (error: unknown) {
    throw new LiteratureError('the full text is not well-formed XML', 'LITERATURE_FETCH_FAILED', { cause: error })
  }
  const body = descendants(root, 'body')[0]
  if (body === undefined) throw new LiteratureError('the full text holds no article body', 'LITERATURE_FETCH_FAILED')
  const abstract = descendants(root, 'abstract')[0]
  const abstractText = abstract === undefined ? '' : textOf(childrenOf(abstract))
  return {
    format: 'jats',
    abstract: abstractText === '' ? undefined : abstractText,
    sections: sectionsOf(childrenOf(body), []),
    equations: descendants(childrenOf(body), 'disp-formula').map(node => textOf(childrenOf(node))).filter(text => text !== ''),
    floats: [...floatsOf(childrenOf(body), 'fig', 'Figure'), ...floatsOf(childrenOf(body), 'table-wrap', 'Table')],
    contentHash: createHash('sha256').update(xml).digest('hex'),
  }
}
