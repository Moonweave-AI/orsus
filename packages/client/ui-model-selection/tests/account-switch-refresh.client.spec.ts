// @vitest-environment jsdom
/** ModelDirectoryResolver reloads the shared model catalog on client account identity-epoch changes. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ModelDirectoryResolver } from '../src/client/service.ts'

it('refreshes the model catalog when ui-settings-account/identity-changed fires', async () => {
  const modelCatalog = vi.fn(async () => ({
    ok: true as const,
    value: {
      default: { provider: 'cantilune-account', model: 'deepseek-chat' },
      groups: [],
      failures: [],
    },
  }))
  const ctx = new Context()
  ctx.provide('sessions' as never, {} as never)
  ctx.provide('remote' as never, {
    $on: () => () => {},
    session: { modelCatalog },
  } as never)
  ctx.provide('remote.session' as never, { modelCatalog } as never)
  await ctx.plugin(ModelDirectoryResolver).await()
  try {
    await vi.waitFor(() => { expect(modelCatalog).toHaveBeenCalledTimes(1) })
    ;(ctx as Context & { emit(event: string, key: string): void }).emit('ui-settings-account/identity-changed', 'user-b')
    await vi.waitFor(() => { expect(modelCatalog).toHaveBeenCalledTimes(2) })
  } finally {
    await ctx.fiber.dispose()
  }
})
