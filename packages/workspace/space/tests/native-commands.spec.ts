import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool }
}
const request = { spaceId: 'space', actorId: 'actor', operation: 'test.change', requestId: 'request', input: { a: 1, b: 2 } }

it('inspects only the exact detached command receipt without reserving or executing work', async () => {
  const { registry } = await boot()
  expect(registry.nativeCommandReceipt(request)).toBeUndefined()
  await registry.runNativeCommand(request, () => {}, async () => ({ taskId: 'generated-task' }))
  const receipt = registry.nativeCommandReceipt(request)
  expect(receipt).toMatchObject({ state: 'committed', operation: request.operation, result: { taskId: 'generated-task' } })
  if (receipt?.state !== 'committed' || receipt.result === null || typeof receipt.result !== 'object' || Array.isArray(receipt.result)) {
    throw new Error('The committed command result is unavailable')
  }
  receipt.result['taskId'] = 'caller-mutation'
  expect(registry.nativeCommandReceipt(request)?.result).toEqual({ taskId: 'generated-task' })
  expect(registry.nativeCommandReceipt({ ...request, actorId: 'another-actor' })).toBeUndefined()
  expect(registry.nativeCommandReceipt({ ...request, spaceId: 'another-space' })).toBeUndefined()
  const interrupted = { ...request, requestId: 'interrupted' }
  await expect(registry.runNativeCommand(interrupted, () => {}, async () => { throw new Error('uncertain mutation') }))
    .rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(registry.nativeCommandReceipt(interrupted)).toMatchObject({ state: 'pending', result: null })
})

it('replays the exact detached result after reopen, rechecks authority, and skips stale first-attempt preconditions', async () => {
  const { ctx, registry, pool } = await boot()
  let calls = 0
  let checks = 0
  const execute = async () => { calls += 1; return { values: ['original'] } }
  const precondition = () => { checks += 1 }
  const result = await registry.runNativeCommand(request, () => {}, execute, precondition)
  if (result === null || typeof result !== 'object' || Array.isArray(result)) throw new Error('expected object result')
  result['values'] = ['modified by caller']
  await ctx.fiber.dispose()
  const reopened = (await boot(pool)).registry
  const replay = await reopened.runNativeCommand({ ...request, input: { b: 2, a: 1 } }, () => {}, execute,
    () => { throw new Error('stale revision must not block a committed replay') })
  expect(replay).toEqual({ values: ['original'] })
  expect(calls).toBe(1)
  expect(checks).toBe(1)
  await expect(reopened.runNativeCommand(request, () => { throw new Error('permission revoked') }, execute)).rejects.toThrow('permission revoked')
  await expect(reopened.runNativeCommand({ ...request, operation: 'different' }, () => {}, execute))
    .rejects.toMatchObject({ code: 'command/request-conflict' })
})

it('never repeats a pending mutation after an execution failure or restart', async () => {
  const { ctx, registry, pool } = await boot()
  let effects = 0
  const execute = async () => { effects += 1; throw new Error('failure after the side effect') }
  await expect(registry.runNativeCommand(request, () => {}, execute)).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  await ctx.fiber.dispose()
  const reopened = (await boot(pool)).registry
  await expect(reopened.runNativeCommand(request, () => {}, execute)).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(effects).toBe(1)
})

it('executes nothing when reservation fails and preserves uncertainty when result persistence fails', async () => {
  const { registry, pool } = await boot()
  let effects = 0
  pool.failNextWrites = 1
  const execute = async () => { effects += 1; return 'result' }
  await expect(registry.runNativeCommand(request, () => {}, execute)).rejects.toThrow('injected write failure')
  expect(effects).toBe(0)
  expect(await registry.runNativeCommand(request, () => {}, execute)).toBe('result')
  const second = { ...request, requestId: 'second' }
  await expect(registry.runNativeCommand(second, () => {}, async () => { effects += 1; pool.failNextWrites = 1; return 'changed' }))
    .rejects.toMatchObject({ code: 'command/outcome-unknown' })
  await expect(registry.runNativeCommand(second, () => {}, execute)).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(effects).toBe(2)
})
