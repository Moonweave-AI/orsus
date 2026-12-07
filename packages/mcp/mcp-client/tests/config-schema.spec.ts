/** Config schema: optional OAuth stays absent, while a supplied one is validated. */
import { describe, expect, it } from 'vitest'
import { Config } from '@moonweaveai/cantilune-mcp-client'

describe('mcp-client Config schema', () => {
  it('leaves oauth undefined for a Streamable HTTP server that declares none', () => {
    const config = Config({ transport: 'streamable-http', serverName: 'web', url: 'https://example.test/mcp' })
    expect(config.transport === 'streamable-http' && config.oauth).toBeUndefined()
  })

  it('still requires the redirect URL once oauth is declared', () => {
    expect(() => Config({
      transport: 'streamable-http', serverName: 'web', url: 'https://example.test/mcp', oauth: {},
    } as never)).toThrow(/redirectUrl|required/)
  })
})
