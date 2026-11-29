import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { CredentialInUse, credentialKey, credentialKeyId, credentialKeyScope, credentialRef } from '../src/index.ts'
import type { CredentialCascadeReceipt, CredentialChange, CredentialUsage, CredentialUsageReporter } from '../src/index.ts'
import { MemoryCredentials } from './memory.ts'

const REF = credentialRef('OPENAI_API_KEY')
const OTHER = credentialRef('OTHER_KEY')
const RECORD = credentialKey('mcp-client', 'github')

const route = { kind: 'llm-route', id: 'openai', label: 'OpenAI' }
const agent = { kind: 'agent', id: 'a1', label: 'Researcher' }

async function boot(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials, { OPENAI_API_KEY: 'sk-old-secret', OTHER_KEY: 'x' })
  return ctx
}

function reporter(usages: CredentialUsage[], onChange?: (change: CredentialChange) => void | Promise<void>): CredentialUsageReporter {
  return { report: () => usages, ...onChange === undefined ? {} : { onCredentialChange: onChange } }
}

describe('credential usage', () => {
  it('lists every reporter\'s dependents, sync or async, and one credential\'s dependents', async () => {
    const ctx = await boot()
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }]))
    ctx.credentials.registerUsageReporter({
      report: () => Promise.resolve([{ credential: REF, consumer: agent }, { credential: OTHER, consumer: agent }]),
    })
    expect(await ctx.credentials.listUsage()).toHaveLength(3)
    expect(await ctx.credentials.usageOf(REF)).toEqual([route, agent])
    expect(await ctx.credentials.usageOf(RECORD)).toEqual([])
  })

  it('withdraws a reporter with its disposer', async () => {
    const ctx = await boot()
    const dispose = ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }]))
    dispose()
    expect(await ctx.credentials.listUsage()).toEqual([])
  })

  it('rejects the listing when a reporter fails, so a partial list never understates impact', async () => {
    const ctx = await boot()
    ctx.credentials.registerUsageReporter({ report: () => Promise.reject(new Error('unreadable settings')) })
    await expect(ctx.credentials.listUsage()).rejects.toThrow('unreadable settings')
    await expect(ctx.credentials.remove(REF, { cascade: true })).rejects.toThrow('unreadable settings')
    expect(await ctx.credentials.describe(REF)).toMatchObject({ configured: true })
  })
})

describe('rotate', () => {
  it('replaces the value and tells each reporter only about its own dependents', async () => {
    const ctx = await boot()
    const first = vi.fn()
    const second = vi.fn()
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }], first))
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: agent }], second))
    ctx.credentials.registerUsageReporter(reporter([{ credential: OTHER, consumer: agent }], vi.fn()))
    const receipts: CredentialCascadeReceipt[] = []
    ctx.on('credentials/cascade', (receipt) => { receipts.push(receipt) })

    const receipt = await ctx.credentials.rotate(REF, 'sk-new-secret')

    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-new-secret', source: 'memory' })
    expect(first).toHaveBeenCalledWith({ credential: REF, operation: 'rotate', consumers: [route] })
    expect(second).toHaveBeenCalledWith({ credential: REF, operation: 'rotate', consumers: [agent] })
    expect(receipt).toEqual({
      credential: REF,
      operation: 'rotate',
      consumers: [{ kind: 'llm-route', id: 'openai' }, { kind: 'agent', id: 'a1' }],
      failed: [],
    })
    expect(receipts).toEqual([receipt])
    // The activity record is reference-only: no label, no value.
    expect(JSON.stringify(receipts)).not.toContain('sk-')
    expect(JSON.stringify(receipts)).not.toContain('Researcher')
  })

  it('emits nothing and calls nobody when no one depends on the credential', async () => {
    const ctx = await boot()
    const onChange = vi.fn()
    ctx.credentials.registerUsageReporter(reporter([{ credential: OTHER, consumer: agent }], onChange))
    const listener = vi.fn()
    ctx.on('credentials/cascade', listener)
    expect(await ctx.credentials.rotate(REF, 'sk-2')).toEqual({ credential: REF, operation: 'rotate', consumers: [], failed: [] })
    expect(onChange).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps the committed rotation and records the dependents whose reporter failed', async () => {
    const ctx = await boot()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }], () => { throw new Error('reconnect failed') }))
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: agent }]))
    const receipt = await ctx.credentials.rotate(REF, 'sk-3')
    expect(receipt.failed).toEqual([{ kind: 'llm-route', id: 'openai' }])
    expect(receipt.consumers).toHaveLength(2)
    expect(await ctx.credentials.resolve(REF)).toMatchObject({ value: 'sk-3' })
    expect(warn).toHaveBeenCalled()
  })

  it('does not rotate to an empty value and leaves the dependents untold', async () => {
    const ctx = await boot()
    const onChange = vi.fn()
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }], onChange))
    await expect(ctx.credentials.rotate(REF, '')).rejects.toThrow('empty value')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('contains a cascade listener that throws or rejects', async () => {
    const ctx = await boot()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }]))
    ctx.on('credentials/cascade', () => { throw new Error('sync') })
    // An async listener is how the seam's contained-dispatch rule meets a rejection.
    // oxlint-disable-next-line typescript/no-misused-promises -- the seam must contain a listener that rejects
    ctx.on('credentials/cascade', () => Promise.reject(new Error('async')))
    await ctx.credentials.rotate(REF, 'sk-4')
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith('credentials: a %s listener for "%s" failed', 'credentials/cascade', REF)
  })
})

describe('remove', () => {
  it('refuses while dependents exist, changing nothing and naming them', async () => {
    const ctx = await boot()
    const onChange = vi.fn()
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }], onChange))
    const failure = await ctx.credentials.remove(REF, { cascade: false }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CredentialInUse)
    expect(failure).toMatchObject({ code: 'credential-in-use', credential: REF, consumers: [route] })
    expect((failure as Error).message).toContain('1 dependent')
    expect(await ctx.credentials.describe(REF)).toMatchObject({ configured: true })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('deletes with cascade first and then tells the dependents', async () => {
    const ctx = await boot()
    let configuredWhenTold: boolean | undefined
    ctx.credentials.registerUsageReporter(reporter([{ credential: REF, consumer: route }], async (change) => {
      configuredWhenTold = (await ctx.credentials.describe(REF)).configured
      expect(change.operation).toBe('delete')
    }))
    const receipt = await ctx.credentials.remove(REF, { cascade: true })
    expect(configuredWhenTold).toBe(false)
    expect(receipt).toEqual({ credential: REF, operation: 'delete', consumers: [{ kind: 'llm-route', id: 'openai' }], failed: [] })
  })

  it('deletes an unused credential without a cascade', async () => {
    const ctx = await boot()
    expect(await ctx.credentials.remove(OTHER, { cascade: false })).toEqual({
      credential: OTHER, operation: 'delete', consumers: [], failed: [],
    })
    expect(await ctx.credentials.describe(OTHER)).toMatchObject({ configured: false })
  })

  it('deletes a record by its key', async () => {
    const ctx = await boot()
    await ctx.credentials.modifyRecord(RECORD, () => Promise.resolve({ kind: 'grant', payload: { access: 'tok' } }))
    ctx.credentials.registerUsageReporter(reporter([{ credential: RECORD, consumer: { kind: 'connector', id: 'github', label: 'GitHub' } }]))
    await expect(ctx.credentials.remove(RECORD, { cascade: false })).rejects.toBeInstanceOf(CredentialInUse)
    const receipt = await ctx.credentials.remove(RECORD, { cascade: true })
    expect(receipt.consumers).toEqual([{ kind: 'connector', id: 'github' }])
    expect(await ctx.credentials.readRecord(RECORD)).toBeUndefined()
  })
})

describe('credential key halves', () => {
  it('reads the owner and the owner-chosen id back from a key', () => {
    expect(credentialKeyScope(RECORD)).toBe('mcp-client')
    expect(credentialKeyId(RECORD)).toBe('github')
  })
})
