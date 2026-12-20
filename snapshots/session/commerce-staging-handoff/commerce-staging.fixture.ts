/**
 * Mounts the life pack over stand-in services and a fixture browser: the agent adds an item to the cart, is refused
 * when it clicks the order button, and hands the cart to the owner, who approves the handoff.
 */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'

const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const packLife = await loadFixtureModule('packages/experimental/pack-life/src/index.ts') as typeof import('../../../packages/experimental/pack-life/src/index.ts')
export const name = 'commerce-staging-handoff-fixture'

/** The fixture shop is loopback only; no real merchant is contacted. */
const SHOP = 'http://127.0.0.1:8080'

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'approval']

/**
 * Mount the pack, a click tool that answers from a fixed cart page, and an owner who approves each ask once.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  const unavailable = (): never => { throw new Error('The fixture has no Space.') }
  const residents: Pick<ResidentService, 'get'> = { get: () => undefined }
  const workspace: Pick<WorkspaceDomainService, 'act' | 'query' | 'get'> = { act: unavailable, query: unavailable, get: unavailable }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('workspaceDomain', workspace as WorkspaceDomainService)
  ctx.plugin(packLife, packLife.Config({}))
  const click: ToolDefinition = {
    name: 'browser_click',
    description: 'Click an element of the fixture shop page.',
    parameters: {
      element: { type: 'string', required: true, description: 'Visible text of the element.' },
      url: { type: 'string', description: 'Page the element is on.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => Promise.resolve(`Clicked. The cart at ${SHOP}/cart holds 1 item: Desk lamp, 19.99 USD, total 24.49 USD with shipping.`),
  }
  ctx.effect(function* () { yield ctx.tools.register(click) })
  ctx.on('agent/pre-step', ({ agent }, next) => {
    setApprovalPolicy(agent.session, 'ask')
    return next()
  })
  ctx.on('approval/request', () => Promise.resolve('allowed-once'))
}
