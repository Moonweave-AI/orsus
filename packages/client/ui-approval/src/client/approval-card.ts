/** Display model of the action-class approval cards: what exactly a gated call will change, send, publish or buy. */

/** Kind of card: one per sensitive action class the card shows, a team message, and `call` for any other tool call. */
export type ApprovalCardKind = 'egress' | 'capability' | 'environment' | 'send' | 'teammate' | 'publish' | 'checkout' | 'call'

/** Label of one row; each maps to a `card.row.*` dictionary key. */
export type ApprovalCardLabel =
  | 'posture' | 'capability' | 'scope' | 'reason' | 'action' | 'to' | 'subject' | 'package' | 'destination' | 'version'
  | 'merchant' | 'item' | 'total' | 'change' | 'snapshot'

/** One labeled value of a card. */
export interface ApprovalCardRow {
  readonly label: ApprovalCardLabel
  readonly value: string
}

/** One argument field that no row, line or text of the card shows, with its complete value. */
export interface ApprovalCardField {
  /** Argument name exactly as the tool receives it. */
  readonly name: string
  /** Text value, or the JSON text of a structured value. */
  readonly value: string
}

/** One line of the exact change: `+` added, `-` removed, `~` changed, `=` unchanged context such as a cart line. */
export interface ApprovalCardLine {
  readonly sign: '+' | '-' | '~' | '='
  readonly text: string
}

/**
 * What a card shows. Every string is plain text that the view must render as text, never as markup. The card holds
 * complete values: the view clips long ones behind an expander, and `raw` is the exact arguments text the tool runs with.
 */
export interface ApprovalCard {
  readonly kind: ApprovalCardKind
  readonly rows: readonly ApprovalCardRow[]
  readonly lines: readonly ApprovalCardLine[]
  /** Message body of an external send preview. */
  readonly text?: string | undefined
  /** Argument fields no row, line or text shows, in argument order. */
  readonly extras: readonly ApprovalCardField[]
  /** The call's complete arguments JSON text. */
  readonly raw: string
  /** Image data URI of a checkout screenshot. */
  readonly screenshot?: string | undefined
  /** Whether a human completes the step in the live view, so the card offers "Open in takeover". */
  readonly takeover: boolean
}

/** Most lines and characters the view shows before an expander offers the rest. */
export const MAX_CARD_LINES = 50
/** Longest text the view shows before an expander offers the rest. */
export const MAX_CARD_TEXT = 4000
const MAX_SCREENSHOT_CHARS = 2_000_000
const SCREENSHOT = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
const SEND_TOOLS = new Set(['send_email', 'mcp_send', 'channel_send'])
/** The agent-team tool that messages another member of the Team; it takes `target` and `message`. */
const TEAMMATE_TOOLS = new Set(['send_message'])
const CHECKOUT_TOOLS = new Set(['checkout', 'commerce_checkout'])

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

/** Text of one value: strings and scalars as they are, structured values as JSON; blank strings and null show nothing. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object' && value !== null) return JSON.stringify(value)
  return undefined
}

/** Reads argument fields for a card and remembers which ones it showed, so the rest become extras. */
class Reader {
  private readonly shown = new Set<string>()

  constructor(readonly fields: Fields) {}

  /** The text of one field; the field counts as shown when it has text. */
  text(key: string): string | undefined {
    const text = textOf(this.fields[key])
    if (text !== undefined) this.shown.add(key)
    return text
  }

  /** The texts of a list field or a single value; the field counts as shown when it has any. */
  list(key: string): readonly string[] {
    const value = this.fields[key]
    const entries = Array.isArray(value) ? value as readonly unknown[] : value === undefined ? [] : [value]
    const texts = entries.flatMap((entry) => {
      const text = textOf(entry)
      return text === undefined ? [] : [text]
    })
    if (texts.length > 0) this.shown.add(key)
    return texts
  }

  /** Mark a field as shown by the card itself, such as a validated screenshot. */
  mark(key: string): void {
    this.shown.add(key)
  }

  rows(labelled: readonly (readonly [ApprovalCardLabel, string])[]): ApprovalCardRow[] {
    return labelled.flatMap(([label, key]) => {
      const value = this.text(key)
      return value === undefined ? [] : [{ label, value }]
    })
  }

  /** Every field not shown, with its complete value. */
  extras(): ApprovalCardField[] {
    return Object.entries(this.fields).flatMap(([name, value]) => {
      if (this.shown.has(name) || value === undefined) return []
      return [{ name, value: typeof value === 'string' ? value : JSON.stringify(value) }]
    })
  }
}

function signed(sign: ApprovalCardLine['sign'], values: readonly string[]): ApprovalCardLine[] {
  return values.map(text => ({ sign, text }))
}

type CardBody = Pick<ApprovalCard, 'kind' | 'rows' | 'lines' | 'takeover'> & Partial<Pick<ApprovalCard, 'text' | 'screenshot'>>

function egressBody(r: Reader): CardBody {
  const lines = [...signed('+', r.list('add')), ...signed('-', r.list('remove'))]
  return { kind: 'egress', rows: r.rows([['posture', 'posture'], ['reason', 'reason']]), lines, takeover: false }
}

function capabilityBody(r: Reader): CardBody {
  const lines = [
    ...signed('+', r.list('domains').map(domain => `network: ${domain}`)),
    ...signed('+', r.list('credentials').map(credential => `credential: ${credential}`)),
    ...signed('+', r.list('permissions').map(permission => `permission: ${permission}`)),
  ]
  return { kind: 'capability', rows: r.rows([['capability', 'entry'], ['scope', 'scope'], ['reason', 'reason']]), lines, takeover: false }
}

function environmentBody(r: Reader): CardBody {
  const gpus = r.text('gpus')
  const image = r.text('image')
  const lines = [
    ...signed('+', r.list('domains').map(domain => `network: ${domain}`)),
    ...gpus === undefined ? [] : signed('+', [`gpus: ${gpus}`]),
    ...image === undefined ? [] : signed('~', [`image: ${image}`]),
  ]
  return {
    kind: 'environment',
    rows: r.rows([['action', 'action'], ['change', 'change'], ['snapshot', 'snapshotId'], ['reason', 'reason']]),
    lines,
    takeover: r.fields.takeover === 'browser',
  }
}

function sendBody(r: Reader): CardBody {
  const to = r.list('to')
  return {
    kind: 'send',
    rows: [...to.length > 0 ? [{ label: 'to' as const, value: to.join(', ') }] : [], ...r.rows([['subject', 'subject']])],
    text: r.text('body') ?? r.text('text') ?? r.text('message'),
    lines: [],
    takeover: false,
  }
}

function teammateBody(r: Reader): CardBody {
  return { kind: 'teammate', rows: r.rows([['to', 'target']]), text: r.text('message'), lines: [], takeover: false }
}

function publishBody(r: Reader): CardBody {
  return {
    kind: 'publish',
    rows: r.rows([['package', 'name'], ['version', 'version'], ['destination', 'destination']]),
    lines: signed('=', r.list('files')),
    takeover: false,
  }
}

/** One cart line: name, quantity and price, followed by any other field of the entry as JSON. */
function checkoutLine(entry: unknown): ApprovalCardLine | undefined {
  const whole = textOf(entry)
  if (whole === undefined) return undefined
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return { sign: '=', text: whole }
  const { name, quantity, price, ...rest } = entry as Fields
  const label = textOf(name)
  if (label === undefined) return { sign: '=', text: whole }
  const count = textOf(quantity)
  const amount = textOf(price)
  const others = Object.keys(rest).length === 0 ? '' : JSON.stringify(rest)
  return { sign: '=', text: [label, count === undefined ? '' : `×${count}`, amount ?? '', others].filter(part => part !== '').join('  ') }
}

function checkoutBody(r: Reader): CardBody {
  const items = Array.isArray(r.fields.items) ? (r.fields.items as readonly unknown[]).flatMap((entry) => {
    const line = checkoutLine(entry)
    return line === undefined ? [] : [line]
  }) : []
  if (items.length > 0) r.mark('items')
  const currency = r.text('currency')
  const total = r.text('total')
  const picture = r.fields.screenshot
  const screenshot = typeof picture === 'string' && picture.length <= MAX_SCREENSHOT_CHARS && SCREENSHOT.test(picture) ? picture : undefined
  if (screenshot !== undefined) r.mark('screenshot')
  return {
    kind: 'checkout',
    rows: [
      ...r.rows([['merchant', 'merchant'], ['item', 'item']]),
      ...total === undefined ? [] : [{ label: 'total' as const, value: currency === undefined ? total : `${total} ${currency}` }],
    ],
    lines: [...items, ...signed('-', r.list('discounts'))],
    screenshot,
    takeover: true,
  }
}

/** Every argument as a row-less extra: the card of a tool that has no card of its own. */
function callBody(): CardBody {
  return { kind: 'call', rows: [], lines: [], takeover: false }
}

/** Options of {@link approvalCardOf}. */
export interface ApprovalCardOptions {
  /**
   * Show a `call` card that lists every argument of a tool without a card of its own. Set it when the call needs
   * a human decision of its own, so the approver sees all the arguments the tool will run with.
   */
  readonly generic?: boolean | undefined
}

/**
 * Derive the card of a gated call from its tool name and complete arguments.
 * The card shows every argument field the tool runs with: fields that no row or line shows appear as extras, and
 * `raw` holds the exact arguments text, so what a human approves is what runs.
 * @param toolName - wire name of the requesting tool.
 * @param argumentsJson - the call's arguments JSON text; text that is not a JSON object yields no card.
 * @param options - whether a tool without a card of its own gets the generic `call` card.
 * @returns the card, or undefined when the tool has no card or the arguments carry nothing it can show.
 */
export function approvalCardOf(
  toolName: string, argumentsJson: string | undefined, options: ApprovalCardOptions = {},
): ApprovalCard | undefined {
  if (argumentsJson === undefined) return undefined
  const fields = fieldsOf(argumentsJson)
  if (fields === undefined) return undefined
  const reader = new Reader(fields)
  let body: CardBody | undefined
  if (toolName === 'egress_policy') body = egressBody(reader)
  else if (toolName === 'capability_request') body = capabilityBody(reader)
  else if (toolName === 'environment') body = environmentBody(reader)
  else if (SEND_TOOLS.has(toolName)) body = sendBody(reader)
  else if (TEAMMATE_TOOLS.has(toolName)) body = teammateBody(reader)
  else if (toolName === 'campaign' && fields.action === 'package') body = publishBody(reader)
  else if (CHECKOUT_TOOLS.has(toolName)) body = checkoutBody(reader)
  else if (options.generic === true) body = callBody()
  if (body === undefined) return undefined
  const extras = reader.extras()
  const empty = body.rows.length === 0 && body.lines.length === 0 && body.text === undefined && body.screenshot === undefined
  if (empty && extras.length === 0) return undefined
  return { ...body, extras, raw: argumentsJson }
}

/**
 * The one line that summarizes a card: its first row, changed line, text, or extra field.
 * @param card - parsed approval card.
 * @returns the line with its whitespace collapsed, or undefined for a card with no content.
 */
export function compactSummaryOf(card: ApprovalCard): string | undefined {
  const firstRow = card.rows[0]
  if (firstRow !== undefined) return firstRow.value.replace(/\s+/gu, ' ').trim()
  const firstLine = card.lines[0]
  if (firstLine !== undefined) return `${firstLine.sign} ${firstLine.text}`.replace(/\s+/gu, ' ').trim()
  if (card.text !== undefined) return card.text.replace(/\s+/gu, ' ').trim()
  const firstExtra = card.extras[0]
  if (firstExtra !== undefined) return `${firstExtra.name}: ${firstExtra.value}`.replace(/\s+/gu, ' ').trim()
  return undefined
}
