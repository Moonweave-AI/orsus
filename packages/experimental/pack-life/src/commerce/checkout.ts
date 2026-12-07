/**
 * The `commerce_checkout` tool: the agent's handoff of a staged cart to the owner. The call asks for a human decision
 * with the merchant, items, itemized price, and discounts; it moves no money, and the owner completes the payment in
 * the live browser view.
 * @module @moonweaveai/cantilune-experimental-pack-life/commerce/checkout
 */

import type { Context } from '@moonweaveai/cordis'
import { defineTool, validateArgs, type PreToolDecision, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { ResolvedConfig } from '../config.ts'
import { PackLifeError } from '../errors.ts'
import { parseAmountMinor } from '../money.ts'
import type { CommerceGuardService } from './guard.ts'

/** Registered name of the handoff tool; the approval card of the client recognizes it. */
export const CHECKOUT_TOOL_NAME = 'commerce_checkout'

const TEXT_CHARS = 200
const SCREENSHOT_CHARS = 2_000_000
const SCREENSHOT = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u

const PARAMETERS = {
  merchant: { type: 'string', required: true, description: 'Name of the shop.' },
  item: { type: 'string', required: true, description: 'One line naming what is bought.' },
  items: {
    type: 'array',
    description: 'Every cart line with its quantity and unit price.',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', required: true },
        quantity: { type: 'integer' },
        price: { type: 'string', description: 'Unit price as shown, for example 19.99.' },
      },
    },
  },
  total: { type: 'string', required: true, description: 'Cart total as shown, including shipping and tax, for example 42.50.' },
  currency: { type: 'string', description: 'ISO 4217 code of the total, for example USD.' },
  discounts: { type: 'array', items: { type: 'string' }, description: 'Each coupon or discount applied, with its amount.' },
  cartUrl: { type: 'string', description: 'URL of the cart or checkout page you stopped at.' },
  oneClick: { type: 'boolean', description: 'True when the merchant offers one-click purchase on a stored method.' },
  screenshot: { type: 'string', description: 'Image data URI (png, jpeg, or webp) of the cart page, when you hold one as text.' },
} as const

const OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', required: true },
    merchant: { type: 'string', required: true },
    total: { type: 'string', required: true },
    currency: { type: 'string', required: true },
    oneClickMerchant: { type: 'boolean', required: true },
    next: { type: 'string', required: true },
  },
} as const

/** A validated checkout handoff. */
export interface CheckoutSpec {
  readonly merchant: string
  readonly item: string
  readonly lines: readonly string[]
  readonly total: string
  readonly currency: string
  readonly discounts: readonly string[]
  readonly host: string | undefined
  readonly oneClick: boolean
}

/** The arguments of the tool as validated by its schema. */
interface CheckoutArguments {
  readonly merchant: string
  readonly item: string
  readonly items?: readonly { readonly name: string; readonly quantity?: number; readonly price?: string }[]
  readonly total: string
  readonly currency?: string
  readonly discounts?: readonly string[]
  readonly cartUrl?: string
  readonly oneClick?: boolean
  readonly screenshot?: string
}

function fail(text: string): never {
  throw new PackLifeError(`The checkout handoff is invalid: ${text}`, 'COMMERCE_INVALID_CHECKOUT')
}

function short(value: string, name: string): string {
  const text = value.replaceAll(/\s+/gu, ' ').trim()
  if (text === '' || text.length > TEXT_CHARS) fail(`${name} must hold 1 to ${String(TEXT_CHARS)} characters.`)
  return text
}

/**
 * Validate the arguments of a handoff and resolve its defaults.
 * @param args - arguments that passed the tool schema.
 * @param config - validated configuration.
 * @returns the spec the approval text and the tool body use.
 * @throws PackLifeError `COMMERCE_INVALID_CHECKOUT` for an unreadable total or currency, too many lines, an over-long
 *   text, or a screenshot that is not a bounded image data URI.
 */
export function resolveCheckout(args: CheckoutArguments, config: ResolvedConfig): CheckoutSpec {
  const currency = (args.currency ?? config.defaultCurrency).toUpperCase()
  if (!/^[A-Z]{3}$/u.test(currency)) fail('currency must be a three-letter ISO 4217 code.')
  const total = parseAmountMinor(args.total, currency)
  if (total === undefined || total < 0) fail('total is not a readable amount.')
  const items = args.items ?? []
  if (items.length > config.maxCheckoutItems) fail(`the cart has more than ${String(config.maxCheckoutItems)} lines.`)
  if (args.screenshot !== undefined && (args.screenshot.length > SCREENSHOT_CHARS || !SCREENSHOT.test(args.screenshot))) {
    fail('screenshot must be a png, jpeg, or webp data URI of at most 2000000 characters.')
  }
  const cart = args.cartUrl
  if (cart !== undefined && !URL.canParse(cart)) fail('cartUrl is not an absolute URL.')
  return {
    merchant: short(args.merchant, 'merchant'),
    item: short(args.item, 'item'),
    lines: items.map(entry => [short(entry.name, 'item name'), entry.quantity === undefined ? '' : `x${String(entry.quantity)}`, entry.price ?? ''].filter(part => part !== '').join(' ')),
    total: args.total.trim(),
    currency,
    discounts: (args.discounts ?? []).map(text => short(text, 'discount')),
    host: cart === undefined ? undefined : new URL(cart).host.toLowerCase(),
    oneClick: args.oneClick === true,
  }
}

/**
 * Text of the approval the call asks for.
 * @param spec - validated handoff.
 * @returns plain text listing what the owner is asked to complete.
 */
export function approvalText(spec: CheckoutSpec): string {
  return [
    `Checkout handoff to ${spec.merchant}: ${spec.item}`,
    ...spec.lines.map(line => `- ${line}`),
    ...spec.discounts.map(discount => `- discount: ${discount}`),
    `Total: ${spec.total} ${spec.currency}`,
    ...spec.oneClick ? ['This merchant buys with one click on a stored method; the agent stopped at the cart.'] : [],
    'The agent does not pay. Approving records the handoff; complete the payment or confirmation yourself in the live browser view.',
  ].join('\n')
}

/**
 * Register the approval gate of the tool on the tool pipeline.
 * @param ctx - Host context.
 * @param config - validated configuration.
 * @returns a disposer that removes the gate.
 */
export function registerCheckoutGate(ctx: Context, config: ResolvedConfig): () => void {
  return ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.name !== CHECKOUT_TOOL_NAME) return decision
    // Arguments that fail the schema reach no effect: the tool body rejects them with its own message.
    if (validateArgs(PARAMETERS, exec.arguments).length > 0) return decision
    let text: string
    try {
      text = approvalText(resolveCheckout(exec.arguments as CheckoutArguments, config))
    } catch (error: unknown) {
      // An unreadable total or an over-long text: the tool body rejects the call with the same message.
      ctx.logger.debug(`commerce_checkout call not gated: ${String(error)}`)
      return decision
    }
    const prefix = decision.kind === 'ask' && decision.reason !== undefined ? `${decision.reason}\n\n` : ''
    return { kind: 'ask', reason: `${prefix}${text}`, displayReason: { en: `${prefix}${text}` } }
  })
}

/**
 * Build the `commerce_checkout` tool.
 * @param guard - the commerce guard, told which merchants buy with one click.
 * @param config - validated configuration.
 * @returns the tool definition.
 */
export function createCheckoutTool(guard: Pick<CommerceGuardService, 'flagMerchant' | 'isFlagged'>, config: ResolvedConfig): ToolDefinition {
  return defineTool({
    name: CHECKOUT_TOOL_NAME,
    description: [
      'Hand a staged cart to the owner to pay. Call it when the cart holds the chosen items, or the cancellation confirmation page is open, and you cannot go further.',
      'Give the merchant, what is bought, every line with its price, discounts, and the total as the page shows them. The owner sees a card with these facts and an Open in takeover action.',
      'You never pay, place the order, or confirm: the call only records the handoff. After it, stop working on this purchase and wait for the owner.',
    ].join(' '),
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ merchant: value.merchant, total: value.total, currency: value.currency }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const spec = resolveCheckout(args, config)
      if (exec.agent !== undefined && spec.host !== undefined && spec.oneClick) guard.flagMerchant(exec.agent, spec.host)
      const flagged = spec.oneClick || (exec.agent !== undefined && spec.host !== undefined && guard.isFlagged(exec.agent, spec.host))
      return Promise.resolve({
        status: 'handed-off', merchant: spec.merchant, total: spec.total, currency: spec.currency, oneClickMerchant: flagged,
        next: 'The owner completes the payment in the live browser view. Do not click any pay, order, or confirm control; stop work on this purchase.',
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Checkout handoff: ${args.merchant}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Handed off to the owner: ${args.merchant}` },
  })
}
