import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { HumanInboxService } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import {
  Config, apply, credentialGrantDomainSpec, inject, name, roleTemplateDomainSpec, workforceRecordDomainSpec,
} from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function host() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const unregistered = vi.fn()
  const register = vi.fn(() => unregistered)
  ctx.provide('residents', { registerAdmissionPrecondition: register, get: () => undefined } as
    Partial<ResidentService> as ResidentService)
  return { ctx, register, unregistered }
}

function inbox(expire: HumanInboxService['expireRetiredRequests']): HumanInboxService {
  return { expireRetiredRequests: expire } as Partial<HumanInboxService> as HumanInboxService
}

describe('workforce plugin', () => {
  it('requires only storage and residents', () => {
    expect(name).toBe('workforce')
    expect(inject).toEqual(['storageDomain', 'residents'])
    expect(Config({})).toEqual({
      probation: { enabled: false, network: 'disabled', workspacePath: '/workspace', runTimeoutSeconds: 3600 },
      credentials: { residentOpenNames: [], allowConfiguredLlmProviders: true },
    })
  })

  it('registers admission as the named resident precondition and withdraws it on dispose', async () => {
    const { ctx, register, unregistered } = await host()
    const fiber = await ctx.plugin({ name, inject, Config, apply }, {})
    expect(register).toHaveBeenCalledWith(ctx.get('workforceAdmission'), 'workforce')
    expect(ctx.workforce.records()).toEqual([])
    expect(ctx.get('workforceCredentialGrants')).toBeDefined()
    await fiber.dispose()
    expect(unregistered).toHaveBeenCalledOnce()
    expect(ctx.get('workforceAdmission')).toBeUndefined()
  })

  it('registers admission for duty delivery when duties are mounted', async () => {
    const { ctx } = await host()
    await apply(ctx)
    const register = vi.fn(() => () => undefined)
    ctx.provide('duties', { registerLifecycleAdmission: register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledWith(ctx.get('workforceAdmission')) })
  })

  it('starts with config keys of removed settings and reports them', async () => {
    const { ctx } = await host()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const fiber = await ctx.plugin({ name, inject, Config, apply }, { ownerPrincipal: 'owner', maxHiresPerWeek: 2 })
    expect(fiber.state).toBe(FiberState.ACTIVE)
    expect(warn.mock.calls.flat().join(' ')).toContain('ownerPrincipal, maxHiresPerWeek')
  })

  it('expires open Workforce requests when the Inbox is mounted later', async () => {
    const { ctx } = await host()
    await apply(ctx)
    const expire = vi.fn(async () => undefined)
    ctx.provide('humanInbox', inbox(expire))
    await vi.waitFor(() => { expect(expire).toHaveBeenCalledWith('workforce:', expect.any(String)) })
  })

  it('stays mounted and reports requests that cannot be closed', async () => {
    const { ctx } = await host()
    const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    ctx.provide('humanInbox', inbox(async () => { throw new Error('inbox storage unavailable') }))
    await apply(ctx)
    await vi.waitFor(() => { expect(errors.mock.calls.flat().join(' ')).toContain('inbox storage unavailable') })
    expect(ctx.get('workforceAdmission')).toBeDefined()
  })

  it.each([
    ['the progress domain', roleTemplateDomainSpec.name],
    ['the credential grant domain', credentialGrantDomainSpec.name],
  ])('closes the earlier domains when %s cannot be opened', async (_case, failing) => {
    const { ctx } = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = (spec, migration) => spec.name === failing
      ? Promise.reject(new Error('open failed')) : real(spec, migration)
    await expect(apply(ctx)).rejects.toThrow('open failed')
    ctx.storageDomain.open = real
    for (const spec of [workforceRecordDomainSpec, roleTemplateDomainSpec, credentialGrantDomainSpec]) {
      await (await real(spec)).close()
    }
  })

  it('closes a domain whose layout check fails', async () => {
    const { ctx } = await host()
    let closed = 0
    const stub = {
      transaction: () => Promise.reject(new Error('unsupported layout')),
      close: () => { closed += 1; return Promise.resolve(undefined) },
    } as never
    ctx.storageDomain.open = () => Promise.resolve(stub)
    await expect(apply(ctx)).rejects.toThrow('unsupported layout')
    expect(closed).toBe(1)
  })
})
