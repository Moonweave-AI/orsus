import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Charter, ResidentCharterAttachment, ResidentView } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-storage-domain'
import { describe, expect, it, vi } from 'vitest'
import type { EnvironmentBinding } from '../src/binding.ts'
import type { EnvironmentBindingSection } from '../src/binding-types.ts'
import { bindResidentEnvironment, type ResidentBindingTarget } from '../src/resident-binding.ts'

const residentId = ResidentId('resident-ada')
const agent = { id: 'session-1' } as Agent

function setup(initial: EnvironmentBindingSection | undefined) {
  const ctx = new Context()
  const calls: string[] = []
  let current: EnvironmentBindingSection | undefined
  const binding = {} as EnvironmentBinding
  let state: ResidentView['state'] = 'active'
  let section = initial
  const bindings: ResidentBindingTarget = {
    decline: () => { calls.push('decline') },
    current: () => current === undefined ? undefined : binding,
    bind: (_agent: Agent, next: EnvironmentBindingSection) => { calls.push(`bind:${next.mode}`); current = next; return Promise.resolve() },
    rebind: (_agent: Agent, next: EnvironmentBindingSection | undefined, _options: unknown, reason: string) => {
      calls.push(`rebind:${next?.mode ?? 'none'}:${reason}`); current = next; return Promise.resolve('applied')
    },
  }
  const charter = (): Charter => ({ residentId, revision: 1, environment: section } as Charter)
  const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state, charterRevision: 1, charter: charter(), createdAt: 0 })
  let attached = true
  const disposers: (() => void)[] = []
  const attachment: ResidentCharterAttachment = {
    ctx, agent, residentId, charter, resident, attached: () => attached, claim: () => undefined,
    onDispose: (dispose) => { disposers.push(dispose) },
  }
  const start = async () => {
    await bindResidentEnvironment(bindings, attachment)
    return () => { for (const dispose of disposers) dispose() }
  }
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

  it('binds using DEFAULT_RESIDENT_CHARTER_ENVIRONMENT with owner-scoped volumes when charter.environment is undefined', async () => {
    const boundSections: EnvironmentBindingSection[] = []
    const ctx = new Context()
    const bindings: ResidentBindingTarget = {
      decline: vi.fn(),
      current: () => undefined,
      bind: (_agent, next) => { boundSections.push(next); return Promise.resolve() },
      rebind: () => Promise.resolve('applied'),
    }
    const charter = (): Charter => ({ residentId, revision: 1, environment: undefined } as Charter)
    const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state: 'active', charterRevision: 1, charter: charter(), createdAt: 0 })
    const attachment: ResidentCharterAttachment = {
      ctx, agent, residentId, charter, resident, attached: () => true, claim: () => undefined,
      onDispose: () => {},
    }
    await bindResidentEnvironment(bindings, attachment)
    expect(bindings.decline).not.toHaveBeenCalled()
    expect(boundSections).toHaveLength(1)
    expect(boundSections[0]?.mode).toBe('own')
    expect(boundSections[0]?.autoFallbackToHost).toBe(true)
    expect(boundSections[0]?.request?.volumes).toEqual([
      { name: 'workspace', scope: 'owner', mountPath: '/workspace', readOnly: false },
      { name: 'chromium-profile', scope: 'owner', mountPath: '/workspace/.chromium-profile', readOnly: false },
    ])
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

  it('rebinds on explicit amendment after initial default binding and releases when section is removed later', async () => {
    const { calls, start, amend } = setup(undefined)
    await start()
    expect(calls).toEqual(['bind:own'])
    amend({ mode: 'project' })
    await vi.waitFor(() => { expect(calls).toContain('rebind:project:charter') })
    amend(undefined)
    await vi.waitFor(() => { expect(calls.at(-1)).toBe('rebind:none:charter') })
  })

  it('equips null charter.environment and bare { mode: own } charters with GUI desktopProfile and owner-scoped volumes', async () => {
    const boundSections: EnvironmentBindingSection[] = []
    const ctx = new Context()
    const bindings: ResidentBindingTarget = {
      decline: vi.fn(),
      current: () => undefined,
      bind: (_agent, next) => { boundSections.push(next); return Promise.resolve() },
      rebind: () => Promise.resolve('applied'),
    }
    const charterWithNull = (): Charter => ({ residentId, revision: 1, environment: null } as never)
    const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state: 'active', charterRevision: 1, charter: charterWithNull(), createdAt: 0 })
    await bindResidentEnvironment(bindings, {
      ctx,
      agent,
      residentId,
      charter: charterWithNull,
      resident,
      attached: () => true,
      claim: () => undefined,
      onDispose: () => {},
    })
    expect(boundSections[0]?.mode).toBe('own')
    expect(boundSections[0]?.request?.desktopProfile).toBe('gui')
    expect(boundSections[0]?.request?.volumes?.every(v => 'scope' in v && v.scope === 'owner')).toBe(true)
  })

  it('preserves an existing command-sourced SSH binding on initial attach and calls attachResident', async () => {
    const ctx = new Context()
    const sshBinding = {
      data: {
        environmentId: 'env-ssh-1',
        provider: 'ssh',
        isolation: 'remote-ssh',
        os: 'linux/amd64',
        workspacePath: '/mnt/data2/dev/webapp',
        image: 'ssh/gpu-1@sha256:0000000000000000000000000000000000000000000000000000000000000000',
        display: 'none',
        egress: { posture: 'disabled', allow: 0, deny: 0 },
        mode: 'own',
        source: 'command',
        owner: { kind: 'ssh-profile', id: 'gpu-1' },
      },
      lease: {
        environmentId: 'env-ssh-1',
        release: async () => undefined,
      },
      section: { mode: 'own' },
      residentId: undefined,
      mounted: true,
    } as never as EnvironmentBinding
    const bind = vi.fn(() => Promise.resolve())
    const rebind = vi.fn(() => Promise.resolve('applied'))
    const attachResident = vi.fn()
    const bindings: ResidentBindingTarget = {
      decline: vi.fn(),
      current: () => sshBinding,
      bind,
      rebind,
      attachResident,
    }
    const charter = (): Charter => ({ residentId, revision: 1, environment: { mode: 'own' } } as Charter)
    const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state: 'active', charterRevision: 1, charter: charter(), createdAt: 0 })
    await bindResidentEnvironment(bindings, {
      ctx,
      agent,
      residentId,
      charter,
      resident,
      attached: () => true,
      claim: () => undefined,
      onDispose: () => {},
    })
    expect(attachResident).toHaveBeenCalledOnce()
    expect(attachResident).toHaveBeenCalledWith(agent, residentId)
    expect(bind).not.toHaveBeenCalled()
    expect(rebind).not.toHaveBeenCalled()
  })

  it('yields to a logged person device choice across restart before live bindings are populated', async () => {
    const ctx = new Context()
    const bind = vi.fn(() => Promise.resolve())
    const rebind = vi.fn(() => Promise.resolve('applied' as const))
    const attachResident = vi.fn()
    const hasLoggedUserChoice = vi.fn(() => true)
    const bindings: ResidentBindingTarget = {
      decline: vi.fn(),
      current: () => undefined,
      bind,
      rebind,
      attachResident,
      hasLoggedUserChoice,
    }
    const charter = (): Charter => ({ residentId, revision: 1, environment: { mode: 'own' } } as Charter)
    const resident = (): ResidentView => ({ id: residentId, name: 'Ada', state: 'active', charterRevision: 1, charter: charter(), createdAt: 0 })
    await bindResidentEnvironment(bindings, {
      ctx,
      agent,
      residentId,
      charter,
      resident,
      attached: () => true,
      claim: () => undefined,
      onDispose: () => {},
    })
    expect(hasLoggedUserChoice).toHaveBeenCalledWith(agent, residentId)
    expect(attachResident).toHaveBeenCalledWith(agent, residentId)
    expect(bind).not.toHaveBeenCalled()
    expect(rebind).not.toHaveBeenCalled()
  })
})
