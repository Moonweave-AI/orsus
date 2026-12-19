/**
 * Stable short-ID A11y tree compression and event-driven structural diffing for post-action verification.
 * @module @moonweaveai/orsus-cua/tree-diff
 */

import { createHash } from 'node:crypto'

/** Screen-space rectangle attached to an observed accessibility element. */
export interface UiBounds {
  /** Left coordinate in window or screen points. */
  readonly x: number
  /** Top coordinate in window or screen points. */
  readonly y: number
  /** Positive horizontal extent. */
  readonly width: number
  /** Positive vertical extent. */
  readonly height: number
}

/** Platform-neutral accessibility node accepted before compression and short-ID assignment. */
export interface RawUiNode {
  /** Original snapshot index assigned by the OS accessibility driver, when present. */
  readonly index?: number | undefined
  /** Nesting depth for flat pre-order node lists; ignored when `children` are provided. */
  readonly depth?: number | undefined
  /** Raw OS or ARIA role name (for example `AXButton`, `push button`, `ControlType.Edit`). */
  readonly role: string
  /** Optional platform subrole (for example macOS `AXSecureTextField` on an `AXTextField`). */
  readonly subrole?: string | undefined
  /** Accessible label or title. */
  readonly name?: string | undefined
  /** Optional text content reported by the accessibility node. */
  readonly text?: string | null | undefined
  /** Optional control value reported by the accessibility node. */
  readonly value?: string | null | undefined
  /** Optional platform automation identifier (`AXIdentifier`, `AutomationId`, `data-testid`). */
  readonly identifier?: string | undefined
  /** State flags such as `enabled`, `focused`, `checked`, `showing`, or `selected`. */
  readonly states?: readonly string[] | undefined
  /** Supported accessibility action names such as `AXPress`, `click`, or `Invoke`. */
  readonly actions?: readonly string[] | undefined
  /** Optional screen or window rectangle as an object or 4-tuple `[x, y, width, height]`. */
  readonly bounds?: UiBounds | readonly [number, number, number, number] | null | undefined
  /** Nested child nodes for hierarchical trees. */
  readonly children?: readonly RawUiNode[] | undefined
}

/** Compact semantic UI node with a deterministic stable short ID. */
export interface CompressedUiNode {
  /** Stable short identifier derived from role prefix and semantic path hash (for example `btn_a1b2`). */
  readonly shortId: string
  /** Canonical normalized role (`button`, `input`, `link`, `tab`, `checkbox`, `menu`, `list`, `window`, `text`, `element`). */
  readonly role: string
  /** Original OS or ARIA role string preserved for diagnostics. */
  readonly rawRole: string
  /** Optional platform subrole (for example macOS `AXSecureTextField`). */
  readonly subrole?: string | undefined
  /** Accessible name or label. */
  readonly name: string
  /** Optional platform automation identifier (`AXIdentifier`, `AutomationId`, `data-testid`). */
  readonly identifier?: string | undefined
  /** Current control value or text content when non-empty. */
  readonly value?: string | undefined
  /** Sorted accessibility state tokens. */
  readonly states: readonly string[]
  /** Supported accessibility action names. */
  readonly actions: readonly string[]
  /** Normalized bounding rectangle when available and positive. */
  readonly bounds?: UiBounds | undefined
  /** Original driver element index for deterministic dispatch. */
  readonly elementIndex?: number | undefined
  /** Compressed logical depth. */
  readonly depth: number
  /** Hierarchical semantic anchor path used for stable hashing and skill compilation. */
  readonly semanticPath: string
  /** Whether the node supports direct user interaction. */
  readonly interactive: boolean
}

/** Single-node structural change detected between two compressed UI snapshots. */
export interface UiTreeNodeChange {
  /** Stable short ID of the changed node. */
  readonly shortId: string
  /** Canonical role of the node. */
  readonly role: string
  /** Current accessible name of the node. */
  readonly name: string
  /** Specific fields that changed between snapshots. */
  readonly fields: readonly ('name' | 'value' | 'states' | 'bounds' | 'actions')[]
  /** Previous value when `value` changed. */
  readonly beforeValue?: string | undefined
  /** Current value when `value` changed. */
  readonly afterValue?: string | undefined
}

/** Compact incremental diff computed between pre-action and post-action UI trees. */
export interface UiTreeDiff {
  /** Nodes present after the action that were absent before it. */
  readonly added: readonly CompressedUiNode[]
  /** Nodes removed after the action. */
  readonly removed: readonly CompressedUiNode[]
  /** Nodes retained by short ID whose name, value, states, actions, or bounds changed. */
  readonly changed: readonly UiTreeNodeChange[]
  /** Canonical content hash of the post-action compressed tree. */
  readonly stateHash: string
  /** Canonical content hash of the pre-action compressed tree. */
  readonly previousHash: string
  /** Whether any observable UI state difference occurred. */
  readonly stateChanged: boolean
  /** Concise single-line summary suitable for tool results and model feedback. */
  readonly diffSummary: string
}

/** Post-action verification payload aligned with the verified branch of `ActionResult`. */
export interface VerifiedActionOutcome {
  /** Action reached the underlying driver. */
  readonly dispatched: true
  /** Post-action tree verification completed. */
  readonly verified: true
  /** Whether the post-action UI tree differed from the pre-action tree. */
  readonly stateChanged: boolean
  /** Human- and model-readable structural diff summary. */
  readonly diffSummary: string
  /** Canonical post-action state hash. */
  readonly stateHash: string
  /** Complete structural diff object for programmatic consumers. */
  readonly diff: UiTreeDiff
}

/** Compression behavior options for {@link assignStableShortIds}. */
export interface CompressTreeOptions {
  /** Drop non-interactive unlabeled structural containers; defaults to `true`. */
  readonly pruneStructural?: boolean | undefined
  /** Retain only interactive controls; defaults to `false`. */
  readonly interactiveOnly?: boolean | undefined
}

const ROLE_PREFIX: Readonly<Record<string, string>> = {
  button: 'btn',
  input: 'inp',
  link: 'lnk',
  tab: 'tab',
  checkbox: 'chk',
  menu: 'mnu',
  list: 'lst',
  window: 'win',
  text: 'txt',
  image: 'img',
  element: 'elm',
}

const INTERACTIVE_ROLES = new Set(['button', 'input', 'link', 'tab', 'checkbox', 'menu', 'list'])
const STRUCTURAL_ROLES = [
  'group', 'panel', 'filler', 'generic', 'section', 'div', 'container',
  'scrollarea', 'scroll\\s*pane', 'splitgroup', 'toolbar', 'frame',
  'document', 'webarea', 'root', 'unknown',
]
const STRUCTURAL_ROLE_PATTERN = new RegExp(`^(?:ax)?(?:${STRUCTURAL_ROLES.join('|')})$`, 'iu')

/**
 * Normalize a platform accessibility role (macOS AX, Windows UIA, Linux AT-SPI2, ARIA) to a canonical role token.
 * @param rawRole - raw platform role string.
 * @returns canonical role token.
 */
export function normalizeUiRole(rawRole: string): string {
  const clean = rawRole
    .trim()
    .toLowerCase()
    .replace(/^controltype\./u, '')
    .replace(/^ax/u, '')
    .replace(/[_-]+/gu, ' ')
  if (/(?:push\s*button|button|splitbutton|popup\s*button|toggle\s*button)/u.test(clean)) return 'button'
  if (/(?:text\s*field|text\s*area|edit|entry|search\s*field|combo\s*box|spin\s*button|password|input|searchbox|textbox)/u.test(clean)) {
    return 'input'
  }
  if (/(?:link|hyperlink)/u.test(clean)) return 'link'
  if (/(?:page\s*tab|tab\s*item|tab)/u.test(clean)) return 'tab'
  if (/(?:check\s*box|radio\s*button|switch|toggle)/u.test(clean)) return 'checkbox'
  if (/(?:menu\s*item|menu\s*bar|menu)/u.test(clean)) return 'menu'
  if (/(?:list\s*item|tree\s*item|option|row|cell|list)/u.test(clean)) return 'list'
  if (/(?:window|dialog|sheet|application|alert)/u.test(clean)) return 'window'
  if (/(?:static\s*text|heading|label|paragraph|text)/u.test(clean)) return 'text'
  if (/(?:image|icon|graphic|canvas)/u.test(clean)) return 'image'
  return 'element'
}

function isBoundsTuple(
  bounds: UiBounds | readonly [number, number, number, number],
): bounds is readonly [number, number, number, number] {
  return Array.isArray(bounds)
}

function normalizeBounds(bounds: RawUiNode['bounds']): UiBounds | undefined {
  if (bounds === null || bounds === undefined) return undefined
  if (isBoundsTuple(bounds)) {
    const [x, y, width, height] = bounds
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
    if (width <= 0 || height <= 0) return undefined
    return { x, y, width, height }
  }
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    return undefined
  }
  if (bounds.width <= 0 || bounds.height <= 0) return undefined
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
}

interface FlatRawNode {
  readonly node: RawUiNode
  readonly depth: number
}

function flattenRawNodes(nodes: readonly RawUiNode[]): FlatRawNode[] {
  const result: FlatRawNode[] = []
  const visit = (node: RawUiNode, inheritedDepth: number): void => {
    const depth = node.depth ?? inheritedDepth
    result.push({ node, depth })
    if (node.children !== undefined) {
      for (const child of node.children) visit(child, depth + 1)
    }
  }
  for (const node of nodes) visit(node, node.depth ?? 0)
  return result
}

function isInteractiveNode(role: string, actions: readonly string[], states: readonly string[]): boolean {
  if (INTERACTIVE_ROLES.has(role)) return true
  if (actions.length > 0) return true
  return states.some(state => state === 'editable' || state === 'focusable' || state === 'selectable')
}

function shouldPruneNode(
  rawRole: string,
  role: string,
  name: string,
  value: string | undefined,
  interactive: boolean,
  options: CompressTreeOptions,
): boolean {
  if (options.interactiveOnly === true && !interactive) return true
  if (options.pruneStructural === false) return false
  if (interactive) return false
  if (role === 'window') return name.length === 0
  if (STRUCTURAL_ROLE_PATTERN.test(rawRole.trim()) && name.length === 0 && value === undefined) return true
  return name.length === 0 && value === undefined
}

function shortHash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 4)
}

/**
 * Compress a verbose OS accessibility tree into semantic nodes with deterministic stable short IDs
 * (for example `btn_a1b2`, `inp_c3d4`, `lnk_e5f6`, `tab_g7h8`).
 * @param nodes - flat pre-order or nested accessibility nodes from any OS driver.
 * @param options - optional pruning controls.
 * @returns compressed semantic nodes with unique stable short IDs.
 */
export function assignStableShortIds(
  nodes: readonly RawUiNode[],
  options: CompressTreeOptions = {},
): CompressedUiNode[] {
  const flat = flattenRawNodes(nodes)
  const ancestorStack: Array<{ readonly depth: number; readonly segment: string }> = []
  const seenIds = new Map<string, number>()
  const compressed: CompressedUiNode[] = []

  for (const { node, depth } of flat) {
    while (ancestorStack.length > 0) {
      const top = ancestorStack[ancestorStack.length - 1]
      if (top !== undefined && top.depth >= depth) ancestorStack.pop()
      else break
    }
    const role = normalizeUiRole(node.role)
    const name = (node.name ?? '').trim()
    const rawValue = node.value ?? node.text ?? undefined
    const value = rawValue !== undefined && rawValue !== '' ? rawValue : undefined
    const states = [...new Set((node.states ?? []).map(state => state.trim().toLowerCase()).filter(Boolean))].sort()
    const actions = [...new Set((node.actions ?? []).map(action => action.trim()).filter(Boolean))].sort()
    const interactive = isInteractiveNode(role, actions, states)
    const labelAnchor = node.identifier?.trim() || name || (role === 'text' ? (value?.slice(0, 32) ?? '') : '')
    const identifier = node.identifier?.trim() || undefined
    const subrole = node.subrole?.trim() || undefined
    const segment = labelAnchor.length > 0 ? `${role}:${labelAnchor}` : role
    const semanticPath = [...ancestorStack.map(entry => entry.segment), segment].join('/')
    ancestorStack.push({ depth, segment })

    if (shouldPruneNode(node.role, role, name, value, interactive, options)) continue

    const prefix = ROLE_PREFIX[role] ?? 'elm'
    const baseId = `${prefix}_${shortHash(`${role}|${semanticPath}`)}`
    const count = (seenIds.get(baseId) ?? 0) + 1
    seenIds.set(baseId, count)
    const shortId = count === 1 ? baseId : `${baseId}_${count}`
    const bounds = normalizeBounds(node.bounds)

    compressed.push({
      shortId,
      role,
      rawRole: node.role,
      ...(subrole === undefined ? {} : { subrole }),
      name,
      ...(identifier === undefined ? {} : { identifier }),
      ...(value === undefined ? {} : { value }),
      states,
      actions,
      ...(bounds === undefined ? {} : { bounds }),
      ...(node.index === undefined ? {} : { elementIndex: node.index }),
      depth,
      semanticPath,
      interactive,
    })
  }

  return compressed
}

/**
 * Compute a deterministic canonical content hash for a compressed UI tree.
 * @param nodes - compressed UI nodes.
 * @returns 16-character lowercase SHA-256 hex digest.
 */
export function computeTreeStateHash(nodes: readonly CompressedUiNode[]): string {
  const canonical = nodes.map(node => ({
    id: node.shortId,
    role: node.role,
    name: node.name,
    value: node.value ?? null,
    states: node.states,
    actions: node.actions,
    bounds: node.bounds === undefined
      ? null
      : [Math.round(node.bounds.x), Math.round(node.bounds.y), Math.round(node.bounds.width), Math.round(node.bounds.height)],
  }))
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16)
}

function boundsChanged(before: UiBounds | undefined, after: UiBounds | undefined): boolean {
  if (before === undefined && after === undefined) return false
  if (before === undefined || after === undefined) return true
  return Math.round(before.x) !== Math.round(after.x)
    || Math.round(before.y) !== Math.round(after.y)
    || Math.round(before.width) !== Math.round(after.width)
    || Math.round(before.height) !== Math.round(after.height)
}

function arrayEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function formatDiffSummary(
  added: readonly CompressedUiNode[],
  removed: readonly CompressedUiNode[],
  changed: readonly UiTreeNodeChange[],
): string {
  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return 'No observable UI state change'
  }
  const parts: string[] = []
  if (added.length > 0) {
    const sample = added.slice(0, 3).map(node => `[${node.shortId}] ${node.name || node.role}`).join(', ')
    parts.push(`+${added.length} (${sample}${added.length > 3 ? ', ...' : ''})`)
  }
  if (removed.length > 0) {
    const sample = removed.slice(0, 3).map(node => `[${node.shortId}] ${node.name || node.role}`).join(', ')
    parts.push(`-${removed.length} (${sample}${removed.length > 3 ? ', ...' : ''})`)
  }
  if (changed.length > 0) {
    const sample = changed.slice(0, 3).map(item => `[${item.shortId}] ${item.fields.join(',')}`).join(', ')
    parts.push(`~${changed.length} (${sample}${changed.length > 3 ? ', ...' : ''})`)
  }
  return parts.join('; ')
}

/**
 * Compute an incremental structural diff between pre-action and post-action compressed UI trees.
 * @param before - compressed UI tree captured before an action.
 * @param after - compressed UI tree captured after an action.
 * @returns incremental diff containing added, removed, changed nodes, hashes, and summary.
 */
export function diffUiTrees(
  before: readonly CompressedUiNode[],
  after: readonly CompressedUiNode[],
): UiTreeDiff {
  const previousHash = computeTreeStateHash(before)
  const stateHash = computeTreeStateHash(after)
  const beforeMap = new Map(before.map(node => [node.shortId, node]))
  const afterMap = new Map(after.map(node => [node.shortId, node]))

  const added: CompressedUiNode[] = []
  const removed: CompressedUiNode[] = []
  const changed: UiTreeNodeChange[] = []

  for (const node of after) {
    const prev = beforeMap.get(node.shortId)
    if (prev === undefined) {
      added.push(node)
      continue
    }
    const fields: Array<'name' | 'value' | 'states' | 'bounds' | 'actions'> = []
    if (prev.name !== node.name) fields.push('name')
    if (prev.value !== node.value) fields.push('value')
    if (!arrayEqual(prev.states, node.states)) fields.push('states')
    if (!arrayEqual(prev.actions, node.actions)) fields.push('actions')
    if (boundsChanged(prev.bounds, node.bounds)) fields.push('bounds')
    if (fields.length > 0) {
      changed.push({
        shortId: node.shortId,
        role: node.role,
        name: node.name,
        fields,
        ...(fields.includes('value') ? { beforeValue: prev.value, afterValue: node.value } : {}),
      })
    }
  }

  for (const node of before) {
    if (!afterMap.has(node.shortId)) removed.push(node)
  }

  const stateChanged = previousHash !== stateHash || added.length > 0 || removed.length > 0 || changed.length > 0
  return {
    added,
    removed,
    changed,
    stateHash,
    previousHash,
    stateChanged,
    diffSummary: formatDiffSummary(added, removed, changed),
  }
}

/**
 * Build a verified post-action outcome from pre-action and post-action compressed UI trees.
 * @param before - compressed UI tree before the action.
 * @param after - compressed UI tree after the action.
 * @returns verified action result payload carrying `verified: true`, `stateChanged`, `diffSummary`, and `stateHash`.
 */
export function verifyPostActionDiff(
  before: readonly CompressedUiNode[],
  after: readonly CompressedUiNode[],
): VerifiedActionOutcome {
  const diff = diffUiTrees(before, after)
  return {
    dispatched: true,
    verified: true,
    stateChanged: diff.stateChanged,
    diffSummary: diff.diffSummary,
    stateHash: diff.stateHash,
    diff,
  }
}

const AX_LINE_PATTERN = new RegExp(
  [
    '^(\\s*)(?:-\\s+)?\\[(\\d+)\\]\\s+([^\\s"]+(?:\\s+[^\\s"]+)*?)',
    '(?:\\s+"((?:\\\\.|[^"\\\\])*)")?',
    '(?:\\s*=\\s*"((?:\\\\.|[^"\\\\])*)")?',
    '(?:\\s+id:(?:"((?:\\\\.|[^"\\\\])*)"|([^\\s{}@]+)))?',
    '(?:\\s+\\{([^}]*)\\})?',
    '(?:\\s+actions:\\s*([^@]+?))?',
    '(?:\\s+@(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(\\d+(?:\\.\\d+)?),(\\d+(?:\\.\\d+)?))?\\s*$',
  ].join(''),
  'u',
)

function unescapeQuoted(text: string): string {
  try {
    return JSON.parse(`"${text}"`) as string
  } catch (_malformed) {
    return text
  }
}

const AX_SWIFT_PREFIX = /^(\s*)-\s+(?:\[(\d+)\]\s+)?([^\s"]+)\s*(.*)$/u
const AX_SWIFT_ATTR_MARKER = new RegExp(
  '(?:^|\\s)(?:subrole=|valueWritable=|selectionWritable=|id=|actions=\\[|bounds=\\[|(?:focused|disabled|selected)(?:\\s|$))',
  'u',
)

function parseQuotedAt(text: string, start: number): { readonly value: string; readonly end: number } | undefined {
  if (text[start] !== '"') return undefined
  let cursor = start + 1
  while (cursor < text.length) {
    const ch = text[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    if (ch === '"') {
      return { value: unescapeQuoted(text.slice(start + 1, cursor)), end: cursor + 1 }
    }
    cursor += 1
  }
  return undefined
}

function parseBracketAt(text: string, start: number): { readonly content: string; readonly end: number } | undefined {
  if (text[start] !== '[') return undefined
  let cursor = start + 1
  let inString = false
  while (cursor < text.length) {
    const ch = text[cursor]
    if (inString) {
      if (ch === '\\') {
        cursor += 2
        continue
      }
      if (ch === '"') inString = false
      cursor += 1
      continue
    }
    if (ch === '"') {
      inString = true
      cursor += 1
      continue
    }
    if (ch === ']') {
      return { content: text.slice(start, cursor + 1), end: cursor + 1 }
    }
    cursor += 1
  }
  return undefined
}

function parseSwiftAxLine(line: string): RawUiNode | undefined {
  const prefix = AX_SWIFT_PREFIX.exec(line)
  if (prefix === null) return undefined
  const indent = prefix[1] ?? ''
  const indexText = prefix[2]
  const role = (prefix[3] ?? 'element').trim()
  const rest = prefix[4] ?? ''
  if (!AX_SWIFT_ATTR_MARKER.test(rest)) return undefined

  let subrole: string | undefined
  let name = ''
  let value: string | undefined
  let identifier: string | undefined
  const states: string[] = []
  const actions: string[] = []
  let bounds: UiBounds | undefined

  let cursor = 0
  while (cursor < rest.length) {
    while (cursor < rest.length && /\s/u.test(rest[cursor] ?? '')) cursor += 1
    if (cursor >= rest.length) break

    if (rest[cursor] === '"') {
      const quoted = parseQuotedAt(rest, cursor)
      if (quoted === undefined) break
      if (name.length === 0) name = quoted.value
      cursor = quoted.end
      continue
    }
    if (rest.startsWith('= "', cursor)) {
      const quoted = parseQuotedAt(rest, cursor + 2)
      if (quoted === undefined) break
      value = quoted.value
      cursor = quoted.end
      continue
    }

    let tokenEnd = cursor
    while (tokenEnd < rest.length && !/\s/u.test(rest[tokenEnd] ?? '')) tokenEnd += 1
    const rawToken = rest.slice(cursor, tokenEnd)
    const eqIdx = rawToken.indexOf('=')
    if (eqIdx === -1) {
      if (rawToken === 'focused' || rawToken === 'disabled' || rawToken === 'selected') {
        states.push(rawToken)
      }
      cursor = tokenEnd
      continue
    }

    const key = rawToken.slice(0, eqIdx)
    const valStart = cursor + eqIdx + 1
    let valText: string
    let nextCursor = tokenEnd
    if (rest[valStart] === '"') {
      const quoted = parseQuotedAt(rest, valStart)
      if (quoted === undefined) break
      valText = quoted.value
      nextCursor = quoted.end
    } else if (rest[valStart] === '[') {
      const bracketed = parseBracketAt(rest, valStart)
      if (bracketed === undefined) break
      valText = bracketed.content
      nextCursor = bracketed.end
    } else {
      valText = rawToken.slice(eqIdx + 1)
    }

    if (key === 'subrole' && valText.trim().length > 0) {
      subrole = valText.trim()
    } else if (key === 'id' && valText.trim().length > 0) {
      identifier = valText.trim()
    } else if (key === 'value' && valText !== 'unavailable') {
      value = valText
    } else if (key === 'selected' && valText === 'true') {
      states.push('selected')
    } else if (key === 'actions' && valText.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(valText)
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (typeof entry === 'string' && entry.trim().length > 0) actions.push(entry.trim())
          }
        }
      } catch (_malformed) {
        // Ignore malformed Swift action list and keep parsed focus/security metadata.
      }
    } else if (key === 'bounds' && valText.startsWith('[')) {
      const coords = valText.slice(1, -1).split(',').map(part => Number(part.trim()))
      if (coords.length === 4 && coords.every(num => Number.isFinite(num))) {
        const [bx, by, bw, bh] = coords as [number, number, number, number]
        bounds = { x: bx, y: by, width: bw, height: bh }
      }
    }
    cursor = nextCursor
  }

  return {
    ...(indexText === undefined ? {} : { index: Number(indexText) }),
    depth: Math.floor(indent.length / 2),
    role,
    ...(subrole === undefined ? {} : { subrole }),
    name,
    ...(identifier === undefined ? {} : { identifier }),
    ...(value === undefined ? {} : { value }),
    ...(states.length === 0 ? {} : { states }),
    ...(actions.length === 0 ? {} : { actions }),
    ...(bounds === undefined ? {} : { bounds }),
  }
}

/**
 * Parse rendered indented accessibility tree text (macOS AXTextFormatter, compact AX, or Linux AT-SPI2)
 * into {@link RawUiNode} records.
 * @param treeText - formatted accessibility tree returned by `getState`.
 * @returns parsed raw nodes in document order.
 */
export function parseAxTreeText(treeText: string): RawUiNode[] {
  const nodes: RawUiNode[] = []
  for (const line of treeText.split('\n')) {
    if (line.trim() === '') continue
    const swiftNode = parseSwiftAxLine(line)
    if (swiftNode !== undefined) {
      nodes.push(swiftNode)
      continue
    }
    const match = AX_LINE_PATTERN.exec(line)
    if (match === null) continue
    const indent = match[1] ?? ''
    const indexText = match[2]
    const role = (match[3] ?? 'element').trim()
    const name = match[4] !== undefined ? unescapeQuoted(match[4]) : ''
    const value = match[5] !== undefined ? unescapeQuoted(match[5]) : undefined
    const rawIdentifier = match[6] !== undefined ? unescapeQuoted(match[6]) : match[7]
    const identifier = rawIdentifier !== undefined && rawIdentifier.trim().length > 0 ? rawIdentifier.trim() : undefined
    const statesText = match[8]
    const actionsText = match[9]
    const bx = match[10]
    const by = match[11]
    const bw = match[12]
    const bh = match[13]
    const bounds: UiBounds | undefined = bx !== undefined && by !== undefined && bw !== undefined && bh !== undefined
      ? { x: Number(bx), y: Number(by), width: Number(bw), height: Number(bh) }
      : undefined
    nodes.push({
      index: indexText !== undefined ? Number(indexText) : undefined,
      depth: Math.floor(indent.length / 2),
      role,
      name,
      ...(identifier === undefined ? {} : { identifier }),
      ...(value === undefined ? {} : { value }),
      ...(statesText === undefined ? {} : { states: statesText.split(',').map(s => s.trim()).filter(Boolean) }),
      ...(actionsText === undefined ? {} : { actions: actionsText.split(',').map(a => a.trim()).filter(Boolean) }),
      ...(bounds === undefined ? {} : { bounds }),
    })
  }
  return nodes
}

/**
 * Render compressed UI nodes into a token-efficient short-ID outline for model prompting.
 * @param nodes - compressed UI nodes.
 * @returns formatted multiline short-ID tree.
 */
export function renderCompressedTree(nodes: readonly CompressedUiNode[]): string {
  return nodes.map((node) => {
    const val = node.value === undefined ? '' : ` = ${JSON.stringify(node.value)}`
    const idx = node.elementIndex === undefined ? '' : ` (idx:${node.elementIndex})`
    const states = node.states.length > 0 ? ` {${node.states.join(',')}}` : ''
    return `[${node.shortId}] ${node.role} ${JSON.stringify(node.name)}${val}${states}${idx}`
  }).join('\n')
}
