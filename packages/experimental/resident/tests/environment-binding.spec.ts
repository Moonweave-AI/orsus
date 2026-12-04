import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { EnvironmentBindings, EnvironmentBindingSection } from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-storage-domain'
import { describe, expect, it, vi } from 'vitest'
import { bindResidentEnvironment } from '../src/environment-binding.ts'
import { ResidentId } from '../src/types.ts'
import type { Charter, ResidentView } from '../src/types.ts'
import { charterDraft } from './harness.ts'

const residentId = ResidentId('resident-ada')
const agent = { id: 'session-1' } as Agent

function setup(initial: EnvironmentBindingSection | undefined, mounted = true) {
  const ctx = new Context()
  const calls: string[] = []
  let current: EnvironmentBindingSection | undefined
  let state: ResidentView['state'] = 'active'
  let section = initial
  const bindings = {
    decline: () => { calls.push('decline') },
    current: () => current,
    bind: (_agent: Agent, next: EnvironmentBindingSection) => { calls.push(`bind:${next.mode}`); current = next; return Promise.resolve() },
    rebind: (_agent: Agent, next: EnvironmentBindingSection | undefined, _options: unknown, reason: string) => {
      calls.push(`rebind:${next?.mode ?? 'none'}:${reason}`); current = next; return Promise.resolve('applied')
    },
  }
  if (mounted) ctx.provide('environmentBindings', bindings as EnvironmentBindings)
  const charter = (): Charter => ({ ...charterDraft(), residentId, revision: 1, environment: section })
  const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state, charterRevision: 1, charter: charter(), createdAt: 0 })
  let attached = true
  const start = () => bindResidentEnvironment({ ctx, agent, residentId, charter, resident, attached: () => attached })
  const amend = (next: EnvironmentBindingSection | undefined, row: string = residentId) => {
    section = next
    ctx.emit('domain/changed', { domain: 'resident', table: 'residents', key: row, operation: 'put', value: {} })
  }
  return { ctx, calls, start, amend, detach: () => { attached = false }, archive: () => { state = 'archived' } }
}

describe('bindResidentEnvironment', () => {
  it('binds the charter section at start', async () => {
    const { calls, start } = setup({ mode: 'own' })
    await start()
    expect(calls).toEqual(['bind:own'])
  })

  it('declines the default binding without a section', async () => {
    const { calls, start } = setup(undefined)
    await start()
    expect(calls).toEqual(['decline'])
  })

  it('fails loudly when the charter names an environment and no service is mounted', async () => {
    await expect(setup({ mode: 'own' }, false).start()).rejects.toThrow('no environmentBindings service')
  })

  it('rebinds, releases, and ignores unrelated or archived changes', async () => {
    const { calls, start, amend, detach, archive } = setup({ mode: 'own' })
    const stop = await start()
    amend({ mode: 'project' })
    await vi.waitFor(() => { expect(calls).toContain('rebind:project:charter') })
    amend({ mode: 'project' })
    amend({ mode: 'host' }, 'other')
    amend(undefined)
    await vi.waitFor(() => { expect(calls).toContain('rebind:none:charter') })
    const count = calls.length
    archive()
    amend({ mode: 'host' })
    detach()
    amend({ mode: 'own' })
    expect(calls).toHaveLength(count)
    stop()
  })

  it('does nothing for a removed section when the Agent was never bound', async () => {
    const { calls, start, amend } = setup(undefined)
    await start()
    amend({ mode: 'own' })
    await vi.waitFor(() => { expect(calls).toContain('bind:own') })
    amend(undefined)
    await vi.waitFor(() => { expect(calls.at(-1)).toBe('rebind:none:charter') })
  })
})
