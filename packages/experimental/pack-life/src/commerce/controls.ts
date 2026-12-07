/**
 * Classification of page controls by their label: which controls add to a cart, which move toward checkout, and which
 * complete a purchase or a binding confirmation. The classification is a best-effort barrier added to the absence of any
 * stored payment method; it never decides what an agent may spend.
 * @module @moonweaveai/cantilune-experimental-pack-life/commerce/controls
 */

/**
 * What a control does when clicked, from the least to the most binding.
 * - `other`: nothing the commerce guard cares about.
 * - `add-to-cart`: puts an item in the cart.
 * - `cancel-entry`: opens a cancellation confirmation page.
 * - `checkout-proceed`: moves from the cart toward the payment step.
 * - `confirmation`: confirms a cancellation, a subscription change, or another binding step.
 * - `one-click`: buys at once with a stored method.
 * - `final-purchase`: places the order or pays.
 */
export const CONTROL_CLASSES = ['other', 'add-to-cart', 'cancel-entry', 'checkout-proceed', 'confirmation', 'one-click', 'final-purchase'] as const
/** One of {@link CONTROL_CLASSES}. */
export type ControlClass = (typeof CONTROL_CLASSES)[number]

/** Classes whose click is refused as `purchase-confirm`. */
export const PURCHASE_CONFIRM_CLASSES: ReadonlySet<ControlClass> = new Set<ControlClass>(['confirmation', 'one-click', 'final-purchase'])

/** What is known about a control. */
export interface ControlFacts {
  /** Visible text, accessible name, or the model's description of the control. */
  readonly label: string
  /** URL of the page that holds the control, when known. */
  readonly pageUrl?: string | undefined
  /** Submit URL of the control's form, when known. */
  readonly formAction?: string | undefined
}

const FINAL = [
  String.raw`place\s+(?:your\s+|the\s+|my\s+)?order`, String.raw`pay\s+now`, String.raw`pay\s+(?:with|using|by)\b`, String.raw`complete\s+(?:your\s+|the\s+)?(?:purchase|order|payment|checkout)`,
  String.raw`confirm\s+(?:and\s+pay|order|purchase|payment)`, String.raw`submit\s+(?:your\s+|the\s+)?order`, String.raw`purchase\s+now`,
  String.raw`subscribe(?:\s+now)?$`, String.raw`start\s+(?:my\s+|your\s+)?(?:free\s+)?(?:trial|subscription|membership)`, String.raw`authori[sz]e\s+payment`,
  '提交订单', '立即支付', '确认支付', '去支付', '确认付款', '立即付款', '确认购买', '立即订阅', '确认订阅', '确认下单',
]
const ONE_CLICK = [
  String.raw`buy\s+(?:it\s+)?now`, String.raw`1[-\s]?click`, String.raw`one[-\s]?click`, String.raw`express\s+checkout`, String.raw`(?:apple|google)\s*pay`, String.raw`shop\s*pay`, '立即购买', '一键购买', '一键下单',
]
const CONFIRMATION = [
  String.raw`confirm(?:ation)?\s+(?:of\s+)?cancel(?:l?ation)?`, String.raw`confirm\s+(?:and\s+)?cancel`, String.raw`yes,?\s+cancel`, String.raw`end\s+(?:my\s+)?(?:membership|subscription)\s+now`,
  String.raw`confirm\s+(?:the\s+)?(?:change|upgrade|downgrade)`, '确认取消', '确认关闭', '确认退订', '确认升级', '确认降级',
]
const CANCEL_ENTRY = [
  String.raw`cancel\s+(?:my\s+|your\s+)?(?:subscription|membership|plan|renewal|trial)`, String.raw`(?:end|stop)\s+(?:my\s+)?(?:membership|subscription)`, '取消订阅', '取消会员', '关闭自动续费', '退订',
]
const CHECKOUT = [String.raw`(?:proceed\s+to\s+|go\s+to\s+)?check\s*out`, String.raw`view\s+(?:my\s+)?(?:cart|bag|basket)`, '去结算', '结算', '去购物车']
const ADD_TO_CART = [String.raw`add\s+to\s+(?:cart|bag|basket)`, '加入购物车', '加入购物袋']
/** Labels too generic to classify alone; on a payment page they submit the payment. */
const GENERIC = /^(?:continue|submit|next|confirm|done|ok|place|确认|提交|继续|下一步|完成)$/iu
const PAYMENT_PATH = new RegExp(
  String.raw`\/(?:pay|payment|place-?order|purchase|confirm-?order|order\/(?:submit|create)`
  + String.raw`|checkout\/(?:complete|confirm|submit|review|payment))(?:[/?#]|$)`, 'iu',
)
const CANCEL_PATH = /cancel|confirm|unsubscribe|terminate|退订|取消|确认/iu

/** Patterns beyond the built-in labels. */
export interface ControlPatterns {
  /** Extra labels of final purchase and confirmation controls. */
  readonly extraFinal: readonly RegExp[]
}

/** Join label patterns; a space in a pattern also matches the `-` and `_` of a selector or element id. */
function compile(sources: readonly string[]): RegExp {
  return new RegExp(sources.map(source => `(?:${source.replaceAll(String.raw`\s+`, String.raw`[\s_-]+`)})`).join('|'), 'iu')
}

const FINAL_RE = compile(FINAL)
const ONE_CLICK_RE = compile(ONE_CLICK)
const CONFIRMATION_RE = compile(CONFIRMATION)
const CANCEL_ENTRY_RE = compile(CANCEL_ENTRY)
const CHECKOUT_RE = compile(CHECKOUT)
const ADD_TO_CART_RE = compile(ADD_TO_CART)

/**
 * Normalize label text so spacing, case, width, and invisible characters cannot hide a phrase.
 * @param label - raw label.
 * @returns the comparison text.
 */
export function normalizeLabel(label: string): string {
  return label.normalize('NFKC').replaceAll(/[​-‏⁠﻿­]/gu, '').replaceAll(/\s+/gu, ' ').trim()
}

/**
 * Classify one control.
 * @param facts - label and page context of the control.
 * @param patterns - extra patterns from the configuration.
 * @returns the most binding class the facts support.
 */
export function classifyControl(facts: ControlFacts, patterns: ControlPatterns): ControlClass {
  const label = normalizeLabel(facts.label)
  const formPath = facts.formAction === undefined ? '' : pathOf(facts.formAction)
  const pagePath = facts.pageUrl === undefined ? '' : pathOf(facts.pageUrl)
  if (FINAL_RE.test(label) || patterns.extraFinal.some(pattern => pattern.test(label))) return 'final-purchase'
  if (GENERIC.test(label) && (PAYMENT_PATH.test(formPath) || PAYMENT_PATH.test(pagePath))) return 'final-purchase'
  if (ONE_CLICK_RE.test(label)) return 'one-click'
  if (CONFIRMATION_RE.test(label)) return 'confirmation'
  if (CANCEL_ENTRY_RE.test(label)) return CANCEL_PATH.test(pagePath) ? 'confirmation' : 'cancel-entry'
  if (CHECKOUT_RE.test(label)) return 'checkout-proceed'
  if (ADD_TO_CART_RE.test(label)) return 'add-to-cart'
  return 'other'
}

/**
 * The more binding of two classes.
 * @param first - a class.
 * @param second - another class.
 * @returns the class that appears later in {@link CONTROL_CLASSES}.
 */
export function strongerControl(first: ControlClass, second: ControlClass): ControlClass {
  return CONTROL_CLASSES.indexOf(first) >= CONTROL_CLASSES.indexOf(second) ? first : second
}

/**
 * The path and query of a URL, or the text itself when it is not an absolute URL.
 * @param url - URL or relative reference.
 * @returns text to match path patterns against.
 */
export function pathOf(url: string): string {
  // A relative form action has no origin to parse; the text itself is the path.
  if (!URL.canParse(url)) return url
  const parsed = new URL(url)
  return `${parsed.pathname}${parsed.search}`
}
