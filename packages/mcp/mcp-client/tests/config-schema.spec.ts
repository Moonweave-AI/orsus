/** Config schema: optional OAuth stays absent, while a supplied one is validated. */
import { describe, expect, it } from 'vitest'
import { Config } from '@moonweaveai/orsus-mcp-client'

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

  it('preserves stdio env and cwd fields cleanly', () => {
    const config = Config({
      transport: 'stdio',
      serverName: 'slack',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-slack'],
      env: { SLACK_BOT_TOKEN: 'xoxb-demo' },
      cwd: '/tmp/work',
    })
    expect(config.transport).toBe('stdio')
    if (config.transport === 'stdio') {
      expect(config.env).toEqual({ SLACK_BOT_TOKEN: 'xoxb-demo' })
      expect(config.cwd).toBe('/tmp/work')
    }
  })
})
