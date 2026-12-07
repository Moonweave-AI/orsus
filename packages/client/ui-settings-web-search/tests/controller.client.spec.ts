import { describe, expect, it, vi } from 'vitest'
import type { SettingsPathOpView } from '@moonweaveai/cantilune-api-remotes/client'
import { stubConfigForm, type StubConfigForm } from '@moonweaveai/cantilune-client-test-runtime'
import { WebSearchCardController, type WebSearchSettings } from '../src/client/web-search-card-controller.ts'

/** Make the stub behave like a Host that accepts every write. */
function acceptWrites<T>(host: StubConfigForm<T>): void {
  const section = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().value as object })
  const layer = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().user as object })
  host.mutate.mockImplementation((ops: readonly SettingsPathOpView[]) => {
    const value = { ...section() }
    const user = { ...layer() }
    for (const op of ops) {
      const field = op.path[0]!
      if (op.op === 'set') {
        value[field] = op.value
        user[field] = op.value
      } else {
        Reflect.deleteProperty(user, field)
        value[field] = (host.scope.getSnapshot().base as Record<string, unknown> | undefined)?.[field]
      }
    }
    host.publish({ value: value as T, user })
    return Promise.resolve(true)
  })
}

describe('WebSearchCardController', () => {
  function bench() {
    const host = stubConfigForm<WebSearchSettings>()
    acceptWrites(host)
    const controller = new WebSearchCardController(host.scope)
    const face = controller.inject()
    return { host, controller, face, state: () => face.hooks.webSearchCard.getSnapshot() }
  }

  it('stays unavailable until the Host serves the section', () => {
    const { state } = bench()
    expect(state().available).toBe(false)
  })

  it('saves a base URL and clears it back to the composed value', async () => {
    const { host, face, state } = bench()
    host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
    expect(state().baseURL.text).toBe('')
    face.edit('baseURL', 'http://search.test')
    expect(state().dirty).toBe(true)
    face.save()
    const saved = host.mutate.mock.results.at(-1)
    if (saved?.type !== 'return') throw new Error('Expected the Host settings write')
    await saved.value
    expect(host.mutate).toHaveBeenCalled()
    expect(state().baseURL.text).toBe('http://search.test')
    face.resetField('baseURL')
    face.save()
    const reset = host.mutate.mock.results.at(-1)
    if (reset?.type !== 'return') throw new Error('Expected the Host settings write')
    await reset.value
    expect(state().baseURL.text).toBe('')
  })

  it('drops a draft on discard and releases its subscription', () => {
    const { host, controller, face, state } = bench()
    host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
    face.edit('baseURL', 'http://search.test')
    face.discard()
    expect(state().dirty).toBe(false)
    const publish = vi.spyOn(host, 'publish')
    controller.dispose()
    host.publish({ status: 'ready', writable: true, value: { baseURL: 'http://other.test' }, base: {}, user: {} })
    expect(publish).toHaveBeenCalled()
    expect(state().baseURL.text).toBe('')
  })
})
