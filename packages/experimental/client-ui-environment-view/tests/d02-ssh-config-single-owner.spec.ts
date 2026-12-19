/**
 * D02 single-owner check: client-ui-environment-view reuses the canonical
 * parseSshConfig parser from @moonweaveai/orsus-experimental-environment-ssh
 * without a duplicate parser or module-level singleton cache.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseSshConfig } from '@moonweaveai/orsus-experimental-environment-ssh'

describe('D02 single canonical SSH config parser', () => {
  it('removes duplicate parseSshConfigHosts and module-level sshConfigCache from client-ui-environment-view', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
    expect(source).toContain("from '@moonweaveai/orsus-experimental-environment-ssh'")
    expect(source).not.toContain('function parseSshConfigHosts')
    expect(source).not.toContain('let sshConfigCache')
    expect(source).toContain('private sshConfigCache:')
    expect(source).toContain('this.sshConfigCache = undefined')
  })

  it('delegates Host * inheritance and wildcard filtering to canonical parseSshConfig', () => {
    const entries = parseSshConfig(`
Host *
  User default-user
Host prod-box
  HostName prod.example.internal
Host staging-*
  HostName ignored.example.internal
`, '/home/test')
    expect(entries.map(entry => entry.alias)).toEqual(['prod-box'])
    expect(entries[0]?.host).toBe('prod.example.internal')
    expect(entries[0]?.username).toBe('default-user')
  })
})
