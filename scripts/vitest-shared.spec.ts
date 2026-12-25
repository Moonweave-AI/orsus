import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sourcePlanePlugin } from '../vitest.shared.ts'

const environment = new URL('../packages/experimental/environment/', import.meta.url)

describe('unit tests without build output', () => {
  it('receive a generated client module as an empty contribution', async () => {
    const remote = '@moonweaveai/orsus-experimental-workspace-domain/remote'
    expect((await import(remote) as { default: unknown }).default).toEqual({})
  })

  it('receive a module addressed by its built file from its source', () => {
    const plugin = sourcePlanePlugin()
    const source = fileURLToPath(new URL('src/sandbox-world.ts', environment))
    expect(plugin.resolveId(new URL('lib/sandbox-world.js', environment).href)).toBe(source)
    expect(plugin.resolveId(new URL('lib/types/sandbox-world.js', environment).href)).toBe(source)
    expect(plugin.resolveId(new URL('lib/no-such-module.js', environment).href)).toBeUndefined()
    expect(plugin.resolveId(new URL('../scripts/lib/vitest-shared.js', import.meta.url).href)).toBeUndefined()
  })

  it('leave every other module to the source mapping', () => {
    const plugin = sourcePlanePlugin()
    for (const id of ['@moonweaveai/orsus-api-remotes', '@moonweaveai/orsus-api-session-controller/remote-events', '@fixture/remote/remote', './remote']) {
      expect(plugin.resolveId(id)).toBeUndefined()
      expect(plugin.load(id)).toBeUndefined()
    }
  })
})
