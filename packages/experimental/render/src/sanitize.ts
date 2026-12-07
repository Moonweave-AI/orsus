/**
 * Allowlist sanitizers for SVG and HTML that humans or browsers will open.
 * Both parse with an HTML5 parser, drop every element outside an allowlist, drop active or
 * network-reaching attributes, and serialize the filtered tree, so no regular expression decides what is markup.
 * @module @moonweaveai/cantilune-experimental-render/sanitize
 */

import { defaultTreeAdapter, html, parseFragment, serialize } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { RenderError } from './errors.ts'
import type { SanitizationReport } from './types.ts'

type Element = DefaultTreeAdapterTypes.Element
type ParentNode = DefaultTreeAdapterTypes.ParentNode

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** Sanitized text and what was removed to produce it. */
export interface SanitizedMarkup {
  /** Sanitized document text. */
  readonly text: string
  /** Counts of removed elements and attributes. */
  readonly report: SanitizationReport
}

const SVG_ELEMENTS: ReadonlySet<string> = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline',
  'polygon', 'text', 'tspan', 'textPath', 'image', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask',
  'pattern', 'marker', 'filter', 'feBlend', 'feColorMatrix', 'feComposite', 'feFlood', 'feGaussianBlur',
  'feMerge', 'feMergeNode', 'feOffset', 'feDropShadow', 'feMorphology', 'feTurbulence', 'style',
])

const HTML_ELEMENTS: ReadonlySet<string> = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'button', 'caption', 'cite',
  'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
  'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'label', 'li',
  'main', 'mark', 'nav', 'ol', 'optgroup', 'option', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section',
  'select', 'small', 'span', 'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td', 'textarea',
  'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'u', 'ul', 'var', 'wbr',
])

const ATTRIBUTE_NAME = /^[A-Za-z_:][-A-Za-z0-9_:.]*$/u
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/iu
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'xlink:href', 'src', 'poster', 'action', 'formaction', 'background', 'cite', 'data'])
const FORM_ATTRIBUTES: ReadonlySet<string> = new Set(['form', 'formaction', 'formtarget', 'action', 'target'])

/** Whether CSS text reaches the network, scripts, or another document. */
function cssIsUnsafe(css: string): boolean {
  const lowered = css.toLowerCase()
  if (/@import|expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|\\/u.test(lowered)) return true
  for (const match of lowered.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gu)) {
    const target = (match[2] as string).trim()
    if (!target.startsWith('#') && !IMAGE_DATA_URL.test(target)) return true
  }
  return false
}

/** Whether a URL-valued attribute may stay: in-document fragments, embedded images, and plain links. */
function urlAllowed(tag: string, name: string, value: string, allowLinks: boolean): boolean {
  const trimmed = value.trim()
  if (trimmed.startsWith('#')) return true
  if (IMAGE_DATA_URL.test(trimmed)) return tag === 'image' || tag === 'img'
  if (!allowLinks) return false
  if (name === 'src') return tag === 'img' && /^https?:\/\//iu.test(trimmed)
  if (name === 'href') return tag === 'a' && /^(?:https?:\/\/|mailto:)/iu.test(trimmed)
  return false
}

function attributeName(attribute: { name: string; prefix?: string | undefined }): string {
  return attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name
}

function keepAttribute(element: Element, attribute: Element['attrs'][number], mode: 'svg' | 'html'): boolean {
  const name = attributeName(attribute).toLowerCase()
  const { value } = attribute
  if (!ATTRIBUTE_NAME.test(name) || name.startsWith('on')) return false
  if (/javascript:|vbscript:/iu.test(value)) return false
  if (name === 'style') return !cssIsUnsafe(value)
  if (mode === 'html' && FORM_ATTRIBUTES.has(name)) return false
  if (URL_ATTRIBUTES.has(name)) return urlAllowed(element.tagName, name, value, mode === 'html')
  if (/url\(/iu.test(value)) return !cssIsUnsafe(value)
  return true
}

interface Counters { elements: number; attributes: number }

function walk(parent: ParentNode, mode: 'svg' | 'html', counters: Counters): void {
  const kept: typeof parent.childNodes = []
  for (const child of parent.childNodes) {
    if (defaultTreeAdapter.isTextNode(child)) {
      kept.push(child)
      continue
    }
    if (!defaultTreeAdapter.isElementNode(child)) continue
    const inSvg = child.namespaceURI === html.NS.SVG
    const allowed = inSvg
      ? SVG_ELEMENTS.has(child.tagName)
      : mode === 'html' && child.namespaceURI === html.NS.HTML && HTML_ELEMENTS.has(child.tagName)
    const styleText = defaultTreeAdapter.getChildNodes(child).filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value).join('')
    if (!allowed || (child.tagName === 'style' && cssIsUnsafe(styleText))) {
      counters.elements += 1
      continue
    }
    const before = child.attrs.length
    child.attrs = child.attrs.filter(attribute => keepAttribute(child, attribute, mode))
    counters.attributes += before - child.attrs.length
    walk(child, mode, counters)
    kept.push(child)
  }
  parent.childNodes = kept
}

/**
 * Sanitize SVG text for display to humans or rasterization.
 * Keeps drawing elements and presentation attributes; drops scripts, `foreignObject`, animation, external references, and event handlers.
 * @param svg - SVG document text.
 * @returns the sanitized SVG with an `xmlns` on the root and the removal counts.
 * @throws RenderError `RENDER_INPUT_INVALID` when the text contains no `<svg>` element.
 */
export function sanitizeSvg(svg: string): SanitizedMarkup {
  const fragment = parseFragment(svg)
  const counters: Counters = { elements: 0, attributes: 0 }
  const root = fragment.childNodes.find(
    (node): node is Element => defaultTreeAdapter.isElementNode(node) && node.tagName === 'svg' && node.namespaceURI === html.NS.SVG,
  )
  if (root === undefined) throw new RenderError('the SVG source contains no <svg> element', 'RENDER_INPUT_INVALID')
  const siblings = fragment.childNodes.filter(node => node !== root && defaultTreeAdapter.isElementNode(node)).length
  counters.elements += siblings
  const holder = defaultTreeAdapter.createDocumentFragment()
  holder.childNodes = [root]
  root.parentNode = holder
  const before = root.attrs.length
  root.attrs = root.attrs.filter(attribute => keepAttribute(root, attribute, 'svg'))
  counters.attributes += before - root.attrs.length
  walk(root, 'svg', counters)
  if (!root.attrs.some(attribute => attribute.name === 'xmlns' && !attribute.prefix)) {
    root.attrs.unshift({ name: 'xmlns', value: SVG_NAMESPACE })
  }
  return { text: serialize(holder), report: { removedElements: counters.elements, removedAttributes: counters.attributes } }
}

/**
 * Sanitize an HTML document for rendering in the environment browser.
 * Keeps layout, text, forms, tables, inline SVG, and `<style>`; drops scripts, frames, plugins, `<link>`, `<meta>`, `<base>`,
 * event handlers, and script or remote-code URLs.
 * @param html - HTML document or fragment text.
 * @returns a complete HTML document with a UTF-8 declaration and the removal counts.
 */
export function sanitizeHtml(html: string): SanitizedMarkup {
  const fragment = parseFragment(html)
  const counters: Counters = { elements: 0, attributes: 0 }
  walk(fragment, 'html', counters)
  const body = serialize(fragment)
  return {
    text: `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>\n`,
    report: { removedElements: counters.elements, removedAttributes: counters.attributes },
  }
}
