/** Display model of the action-class approval cards: what exactly a gated call will change, send, publish or buy. */

/** Kind of card, one per sensitive action class the card shows. */
export type ApprovalCardKind = 'egress' | 'capability' | 'environment' | 'send' | 'publish' | 'checkout'

/** Label of one row; each maps to a `card.row.*` dictionary key. */
export type ApprovalCardLabel =
  | 'posture' | 'capability' | 'scope' | 'reason' | 'action' | 'to' | 'subject' | 'package' | 'destination' | 'version'
  | 'merchant' | 'item' | 'total'

/** One labeled value of a card. */
export interface ApprovalCardRow {
  readonly label: ApprovalCardLabel
  readonly value: string
}

/** One line of the exact change: `+` added, `-` removed, `~` changed, `=` unchanged context such as a cart line. */
export interface ApprovalCardLine {
  readonly sign: '+' | '-' | '~' | '='
  readonly text: string
}

/** What a card shows. Every string is plain text that the view must render as text, never as markup. */
export interface ApprovalCard {
  readonly kind: ApprovalCardKind
  readonly rows: readonly ApprovalCardRow[]
  readonly lines: readonly ApprovalCardLine[]
  /** Message body of an external send preview. */
  readonly text?: string | undefined
  /** Image data URI of a checkout screenshot. */
  readonly screenshot?: string | undefined
  /** Whether a human completes the step in the live view, so the card offers "Open in takeover". */
  readonly takeover: boolean
  /** Entries left out because the arguments listed more than the card shows. */
  readonly omitted: number
}

/** Most entries one list of a card shows. */
export const MAX_CARD_LINES = 50
/** Longest string a card shows; longer values end with an ellipsis. */
export const MAX_CARD_TEXT = 4000
const MAX_SCREENSHOT_CHARS = 2_000_000
const SCREENSHOT = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
const SEND_TOOLS = new Set(['send_email', 'send_message', 'mcp_send', 'channel_send'])
const CHECKOUT_TOOLS = new Set(['checkout', 'commerce_checkout'])
const ENVIRONMENT_NOTES = new Set(['action', 'reason', 'changes'])

type Fields = Readonly<Record<string, unknown>>

function fieldsOf(argumentsJson: string): Fields | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsJson)
  } catch {
    // Arguments that are not JSON have no structured fields; the generic approval view shows their text.
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Fields : undefined
}

function textOf(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined
  if (text === undefined || text.trim() === '') return undefined
  return text.length > MAX_CARD_TEXT ? `${text.slice(0, MAX_CARD_TEXT)}…` : text
}

function listOf(value: unknown): readonly string[] {
  const entries = Array.isArray(value) ? value as readonly unknown[] : value === undefined ? [] : [value]
  return entries.flatMap((entry) => {
    const text = textOf(entry)
    return text === undefined ? [] : [text]
  })
}

function rowsOf(fields: Fields, labelled: readonly (readonly [ApprovalCardLabel, string])[]): ApprovalCardRow[] {
  return labelled.flatMap(([label, key]) => {
    const value = textOf(fields[key])
    return value === undefined ? [] : [{ label, value }]
  })
}

function signed(sign: ApprovalCardLine['sign'], values: readonly string[]): ApprovalCardLine[] {
  return values.map(text => ({ sign, text }))
}

function capped(lines: readonly ApprovalCardLine[]): Pick<ApprovalCard, 'lines' | 'omitted'> {
  return { lines: lines.slice(0, MAX_CARD_LINES), omitted: Math.max(0, lines.length - MAX_CARD_LINES) }
}

function egressCard(fields: Fields): ApprovalCard {
  const lines = [...signed('+', listOf(fields.add)), ...signed('-', listOf(fields.remove))]
  return { kind: 'egress', rows: rowsOf(fields, [['posture', 'posture'], ['reason', 'reason']]), ...capped(lines), takeover: false }
}

function capabilityCard(fields: Fields): ApprovalCard {
  const lines = [
    ...signed('+', listOf(fields.domains).map(domain => `network: ${domain}`)),
    ...signed('+', listOf(fields.credentials).map(credential => `credential: ${credential}`)),
    ...signed('+', listOf(fields.permissions).map(permission => `permission: ${permission}`)),
  ]
  return {
    kind: 'capability',
    rows: rowsOf(fields, [['capability', 'entry'], ['scope', 'scope'], ['reason', 'reason']]),
    ...capped(lines),
    takeover: false,
  }
}

function changeLine(change: unknown): ApprovalCardLine | undefined {
  if (typeof change !== 'object' || change === null) return undefined
  const entry = change as Fields
  const field = textOf(entry.field)
  const to = textOf(entry.to)
  if (field === undefined || to === undefined) return undefined
  const from = textOf(entry.from)
  return from === undefined ? { sign: '+', text: `${field}: ${to}` } : { sign: '~', text: `${field}: ${from} → ${to}` }
}

function environmentCard(fields: Fields): ApprovalCard {
  const listed = Array.isArray(fields.changes) ? (fields.changes as readonly unknown[]).flatMap((change) => {
    const line = changeLine(change)
    return line === undefined ? [] : [line]
  }) : []
  const flat = Object.entries(fields).flatMap(([key, value]) => {
    const text = ENVIRONMENT_NOTES.has(key) ? undefined : textOf(value)
    return text === undefined ? [] : [{ sign: '+' as const, text: `${key}: ${text}` }]
  })
  return {
    kind: 'environment',
    rows: rowsOf(fields, [['action', 'action'], ['reason', 'reason']]),
    ...capped(listed.length > 0 ? listed : flat),
    takeover: false,
  }
}

function sendCard(fields: Fields): ApprovalCard {
  return {
    kind: 'send',
    rows: [
      ...listOf(fields.to).length > 0 ? [{ label: 'to' as const, value: listOf(fields.to).join(', ') }] : [],
      ...rowsOf(fields, [['subject', 'subject']]),
    ],
    text: textOf(fields.body) ?? textOf(fields.text) ?? textOf(fields.message),
    lines: [],
    takeover: false,
    omitted: 0,
  }
}

function publishCard(fields: Fields): ApprovalCard {
  return {
    kind: 'publish',
    rows: rowsOf(fields, [['package', 'name'], ['version', 'version'], ['destination', 'destination']]),
    ...capped(signed('=', listOf(fields.files))),
    takeover: false,
  }
}

function checkoutLine(entry: unknown): ApprovalCardLine | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined
  const { name, quantity, price } = entry as Fields
  const label = textOf(name)
  if (label === undefined) return undefined
  const count = textOf(quantity)
  const amount = textOf(price)
  return { sign: '=', text: [label, count === undefined ? '' : `×${count}`, amount ?? ''].filter(part => part !== '').join('  ') }
}

function checkoutCard(fields: Fields): ApprovalCard {
  const items = Array.isArray(fields.items) ? (fields.items as readonly unknown[]).flatMap((entry) => {
    const line = checkoutLine(entry)
    return line === undefined ? [] : [line]
  }) : []
  const currency = textOf(fields.currency)
  const total = textOf(fields.total)
  const screenshot = typeof fields.screenshot === 'string' && fields.screenshot.length <= MAX_SCREENSHOT_CHARS
    && SCREENSHOT.test(fields.screenshot) ? fields.screenshot : undefined
  return {
    kind: 'checkout',
    rows: [
      ...rowsOf(fields, [['merchant', 'merchant'], ['item', 'item']]),
      ...total === undefined ? [] : [{ label: 'total' as const, value: currency === undefined ? total : `${total} ${currency}` }],
    ],
    ...capped([...items, ...signed('-', listOf(fields.discounts))]),
    screenshot,
    takeover: true,
  }
}

/**
 * Derive the card of a gated call from its tool name and complete arguments.
 * The card shows exactly what the arguments contain, so what a human approves is what runs.
 * @param toolName - wire name of the requesting tool.
 * @param argumentsJson - the call's arguments JSON text; text that is not a JSON object yields no card.
 * @returns the card, or undefined when the tool has no card or the arguments carry nothing it can show.
 */
export function approvalCardOf(toolName: string, argumentsJson: string | undefined): ApprovalCard | undefined {
  if (argumentsJson === undefined) return undefined
  const fields = fieldsOf(argumentsJson)
  if (fields === undefined) return undefined
  let card: ApprovalCard | undefined
  if (toolName === 'egress_policy') card = egressCard(fields)
  else if (toolName === 'capability_request') card = capabilityCard(fields)
  else if (toolName === 'environment') card = environmentCard(fields)
  else if (SEND_TOOLS.has(toolName)) card = sendCard(fields)
  else if (toolName === 'campaign' && fields.action === 'package') card = publishCard(fields)
  else if (CHECKOUT_TOOLS.has(toolName)) card = checkoutCard(fields)
  if (card === undefined) return undefined
  const empty = card.rows.length === 0 && card.lines.length === 0 && card.text === undefined && card.screenshot === undefined
  return empty ? undefined : card
}
