/** Published discovery and workspace project lists from Roboflow Universe. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { ParsedFeedItem } from '../../types.ts'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
type Parent = DefaultTreeAdapterTypes.ParentNode

const ORIGIN = 'https://universe.roboflow.com'
const WORKSPACE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const PROJECT = /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/?$/
const CATEGORY_OR_ACTION = new RegExp(
  String.raw`^(?:object detection|instance segmentation|semantic segmentation|image classification|clas`
    + String.raw`sification|keypoint detection|multimodal|oriented bounding box|rf-detr|try)$`,
  'i',
)
const RANK = /^#?([1-9]|[12]\d|30)$/

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function text(node: Node): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function label(node: Node): string {
  return text(node).replace(/\s+/g, ' ').trim()
}

function project(node: Element): string | undefined {
  const href = node.tagName === 'a' && node.attrs.find(attr => attr.name === 'href')?.value
  const url = href ? URL.parse(href, ORIGIN) : null
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash
    || !PROJECT.test(url.pathname)) return undefined
  return url.pathname.replace(/\/$/, '')
}

function insideLink(node: Element, scope: Parent): boolean {
  for (let parent = node.parentNode; parent && parent !== scope; parent = 'parentNode' in parent ? parent.parentNode : null) {
    if ('tagName' in parent && (parent.tagName === 'a' || parent.tagName === 'button')) return true
  }
  return false
}

function rankOf(anchor: Element, id: string): number | undefined {
  for (let parent = anchor.parentNode, depth = 0; parent && depth < 7;
    parent = 'parentNode' in parent ? parent.parentNode : null, depth++) {
    const scope = parent
    const nodes = [...elements(scope)]
    const links = nodes.flatMap(node => project(node) ?? [])
    if (links.some(link => link !== id)) return undefined
    const firstLink = nodes.findIndex(node => project(node) === id)
    if (firstLink < 0 || links.length < 2) continue
    const ranks = nodes.slice(0, firstLink).flatMap((node) => {
      if (node.tagName === 'a' || node.tagName === 'button' || node.childNodes.some(child => 'tagName' in child) || insideLink(node, scope)) return []
      const rank = RANK.exec(label(node))?.[1]
      return rank ? [Number(rank)] : []
    })
    if (ranks.length === 1) return ranks[0]
    if (ranks.length > 1) return undefined
  }
}

function parseTrending(body: string): readonly ParsedFeedItem[] {
  const nodes = [...elements(parse(body))]
  const heading = nodes.findIndex(node => node.tagName === 'h1' && label(node) === 'Trending on Roboflow Universe')
  const section = nodes.findIndex((node, index) => index > heading && node.tagName === 'h2'
    && label(node) === 'Top Datasets and Models across Universe today')
  if (heading < 0 || section < 0) throw new Error('Roboflow Universe daily rankings unavailable')
  const rows = new Map<number, ParsedFeedItem>()
  const ids = new Set<string>()
  for (const node of nodes.slice(section + 1)) {
    if (node.tagName === 'footer' || node.tagName === 'h1' || node.tagName === 'h2') break
    const id = project(node)
    if (!id) continue
    const title = label(node)
    if (!title || CATEGORY_OR_ACTION.test(title)) continue
    const rank = rankOf(node, id)
    if (!rank || ids.has(id)) continue
    if (rows.has(rank)) throw new Error('Duplicate Roboflow Universe rank')
    rows.set(rank, { id, title, url: ORIGIN + id, summary: `Roboflow Universe · daily trending #${rank}` })
    ids.add(id)
  }
  const items = [...rows.entries()].sort(([a], [b]) => a - b)
  if (!items.length || items.some(([rank], index) => rank !== index + 1)) throw new Error('Invalid Roboflow Universe rank sequence')
  return items.map(([, item]) => item)
}

function projectList(nodes: readonly Element[], heading: number, summary: string, workspace?: string): readonly ParsedFeedItem[] {
  const rows = new Map<string, ParsedFeedItem>()
  for (const node of nodes.slice(heading + 1)) {
    if (node.tagName === 'footer' || node.tagName === 'h1' || node.tagName === 'h2') break
    const id = project(node)
    if (!id || rows.has(id) || (workspace && id.split('/')[1] !== workspace)) continue
    const title = label(node)
    if (!title || CATEGORY_OR_ACTION.test(title)) continue
    rows.set(id, { id, title, url: ORIGIN + id, summary })
    if (rows.size >= 30) break
  }
  return [...rows.values()]
}

function parseFeatured(body: string): readonly ParsedFeedItem[] {
  const nodes = [...elements(parse(body))]
  const home = nodes.findIndex(node => node.tagName === 'h1' && label(node) === 'Explore the Roboflow Universe')
  const section = nodes.findIndex((node, index) => index > home && node.tagName === 'h2' && label(node) === 'Featured Projects')
  const rows = home >= 0 && section > home ? projectList(nodes, section, 'Roboflow Universe · editorial Featured Projects') : []
  if (!rows.length) throw new Error('Roboflow Universe Featured Projects unavailable')
  return rows
}

/**
 * Resolve a Roboflow public contributor workspace without accepting bookmark or project pages.
 * @param input - Bare workspace slug or its canonical Universe profile URL.
 * @returns Canonical URL for the selected workspace, or undefined if the selector is invalid.
 */
export function resolveRoboflowWorkspace(input: string): URL | undefined {
  if (WORKSPACE.test(input)) return new URL(`/${input}`, ORIGIN)
  const url = URL.parse(input)
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash
    || !WORKSPACE.test(url.pathname.slice(1).replace(/\/$/, ''))) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), ORIGIN)
}

/**
 * Parse the exact Roboflow Universe view reached in the browser.
 * @param body - HTML of the currently displayed Universe page.
 * @param view - Editorial selection, ranked daily projects, or the selected workspace slug.
 * @returns Projects in display order with the selected view identified in each result.
 */
export function parseRoboflowUniversePage(body: string, view: 'featured' | 'trending' | { workspace: string }): readonly ParsedFeedItem[] {
  if (view === 'featured') return parseFeatured(body)
  if (view === 'trending') return parseTrending(body)
  const { workspace } = view
  const nodes = [...elements(parse(body))]
  const owner = nodes.findIndex(node => node.tagName === 'h1')
  const heading = nodes[owner]
  const title = heading !== undefined && label(heading)
  const section = nodes.findIndex(node => node.tagName === 'h2' && label(node) === `Projects by ${title}`)
  const handle = nodes.findIndex(node => label(node) === `@${workspace}`)
  const rows = title && section > owner && handle > owner && handle < section
    ? projectList(nodes, section, `Cantilune subscription · Roboflow Universe @${workspace} public projects`, workspace)
    : []
  if (!rows.length) throw new Error('Roboflow Universe workspace projects unavailable')
  return rows
}
