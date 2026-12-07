/** `headers` and `env` carry credentials, so the Config schema declares them `role('secret')`. */
import { describe, expect, it } from 'vitest'
import type z from '@moonweaveai/schemastery'
import { Config } from '@moonweaveai/cantilune-mcp-client'
import { redactSecrets } from '../../../settings/settings/src/redact.ts'

describe('mcp-client Config secret fields', () => {
  it('removes streamable-http header values and reports which are set', () => {
    const redacted = redactSecrets(Config as z<never>, {
      transport: 'streamable-http', serverName: 'web', url: 'http://localhost/mcp', headers: { Authorization: 'Bearer hunter2' },
    })
    expect(JSON.stringify(redacted.value)).not.toContain('hunter2')
    expect(redacted.secrets).toContainEqual({ path: ['headers', 'Authorization'], set: true })
  })

  it('removes stdio environment values and reports which are set', () => {
    const redacted = redactSecrets(Config as z<never>, {
      transport: 'stdio', serverName: 'gh', command: 'gh-mcp', env: { GITHUB_TOKEN: 'ghp_hunter2' },
    })
    expect(JSON.stringify(redacted.value)).not.toContain('ghp_hunter2')
    expect(redacted.secrets).toContainEqual({ path: ['env', 'GITHUB_TOKEN'], set: true })
  })
})
