// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { en, zh } from '../src/client/locales.ts'
import { OrsusModelLabel } from '../src/client/OrsusModelLabel.tsx'
import type { ModelLabelOwner } from '../src/client/slots.ts'

const NS = 'model'

const SLOT = 'conversation.input.model.label'
const NAME = 'DeepSeek-V4.1-Flash'

function owner(provider: string, name = NAME, id = 'deepseek-flash', placement: ModelLabelOwner['placement'] = 'option'): ModelLabelOwner {
  return { provider: { id: provider, name: provider }, model: { id, name }, placement, selected: true }
}

async function runtime() {
  const host = await SlotTestRuntime.create()
  onTestFinished(() => host.dispose())
  const locale = new LocaleRuntime(host.ctx)
  host.ctx.provide('locale', locale)
  host.slots.installLocale(locale)
  host.ctx.effect(() => locale.register(NS, { zh, en }), 'test: model locale')
  await host.sessions.add({ id: SessionId('release-badge') })
  const session = host.sessions.retainFor(host.ctx, SessionId('release-badge'))
  return { host, session }
}

const placements = ['trigger', 'menu', 'option'] as const
const targets = ['orsus-official', 'orsus-account'].flatMap(provider => placements.map(placement => ({ provider, placement })))
it.each(targets)('shows the badge for $provider at $placement without rewriting its catalog entry', async ({ provider, placement }) => {
  const { host, session } = await runtime()
  await host.declare({ [SLOT]: { kind: 'single', scope: 'session', inline: true } })
  const plugin = await host.mount({ inject: ['slots'], apply(ctx) {
    ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, locale: NS }, OrsusModelLabel))
  } })
  onTestFinished(() => plugin.dispose())
  const input = owner(provider, NAME, 'deepseek-flash', placement)
  const view = host.renderSlot(SLOT, input, { session, fallback: input.model.name })
  expect(view.container.textContent).toBe(`${NAME} 1017`)
  expect(view.view.getByText('1017').tagName).toBe('SPAN')
  expect(input.model).toEqual({ id: 'deepseek-flash', name: NAME })
})

it.each([
  { label: 'another provider', value: owner('external') },
  { label: 'another model id', value: owner('orsus-official', NAME, 'other-model') },
  { label: 'a custom name', value: owner('orsus-account', 'My Flash') },
  { label: 'a dated name', value: owner('orsus-account', `${NAME}-1017`) },
  { label: 'a later release name', value: owner('orsus-official', `${NAME}-1024`) },
])('preserves $label', async ({ value }) => {
  const { host, session } = await runtime()
  await host.declare({ [SLOT]: { kind: 'single', scope: 'session', inline: true } })
  const plugin = await host.mount({ inject: ['slots'], apply(ctx) {
    ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, locale: NS }, OrsusModelLabel))
  } })
  onTestFinished(() => plugin.dispose())
  const view = host.renderSlot(SLOT, value, { session, fallback: value.model.name })
  expect(view.container.textContent).toBe(value.model.name)
  expect(view.view.queryByText('1017')).toBeNull()
})
