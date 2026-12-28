import { describe, expect, it } from 'vitest'
import { formatPluginsHash, parsePluginsHash } from '../src/client/directory/route.ts'

describe('addresses of the Plugins page', () => {
  it('opens the apps of one group, and all apps for a group it does not know', () => {
    expect(parsePluginsHash('#/plugins?purpose=code-devtools')).toEqual({ tab: 'apps', purpose: 'code-devtools' })
    expect(parsePluginsHash('#/plugins?purpose=unknown')).toEqual({ tab: 'apps' })
    expect(parsePluginsHash('#/plugins')).toEqual({ tab: 'apps' })
  })

  it('reads back the address of an app, an MCP server, a plugin and a skill', () => {
    for (const route of [
      { tab: 'apps', id: 'github' },
      { tab: 'mcp', id: 'mcp:colab' },
      { tab: 'plugins', id: '@scope/name' },
      { tab: 'skills', id: 'a skill' },
    ] as const) {
      expect(parsePluginsHash(formatPluginsHash(route))).toEqual(route)
    }
    expect(parsePluginsHash('#/plugins/mcp')).toEqual({ tab: 'mcp' })
    expect(parsePluginsHash('#/customize/mcp')).toEqual({ tab: 'mcp' })
  })
})
