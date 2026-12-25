/** The standalone SDK-minimal bundle's complete declared Cordis tree. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('orsus-sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      orsus?: { bundle?: { patch?: string } }
    }
    expect(manifest.orsus?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = yaml.load(
      readFileSync(resolve(root, manifest.orsus!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    ) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@moonweaveai/orsus-sdk-app'],
      ['sdk-jsonrpc-server', '@moonweaveai/orsus-sdk-jsonrpc-server'],
      ['orsus-llm-api-extensions', '@moonweaveai/orsus-llm-api-extensions'],
      ['session-log-orsus', '@moonweaveai/orsus-session-log-orsus'],
      ['plugin-package-inventory-orsus', '@moonweaveai/orsus-plugin-package-inventory-orsus'],
      ['llm-orsus', '@moonweaveai/orsus-llm-orsus-api-key'],
      ['sandbox', '@moonweaveai/orsus-sandbox-local'],
      ['filesystem', '@moonweaveai/orsus-fs-local'],
      ['attachment-local', '@moonweaveai/orsus-attachment-local'],
      ['tool-fs', '@moonweaveai/orsus-tool-fs'],
      ['working-directory', '@moonweaveai/orsus-working-directory'],
      ['tool-working-directory', '@moonweaveai/orsus-tool-working-directory'],
      ['session-projection', '@moonweaveai/orsus-session-projection'],
      ['token-meter', '@moonweaveai/orsus-token-meter'],
      ['compaction-basic', '@moonweaveai/orsus-compaction-basic'],
      ['image-offload', '@moonweaveai/orsus-compaction-image-offload'],
      ['sandbox-policy', '@moonweaveai/orsus-sandbox-policy'],
      ['subprocess', '@moonweaveai/orsus-subprocess-local'],
      ['pty', '@moonweaveai/orsus-terminal'],
      ['terminal-bash', '@moonweaveai/orsus-terminal-bash'],
      ['terminal-pwsh', '@moonweaveai/orsus-terminal-bash'],
      ['timer', '@moonweaveai/cordis-plugin-timer'],
      ['llm', '@moonweaveai/orsus-llm'],
      ['session', '@moonweaveai/orsus-session'],
      ['session-title', '@moonweaveai/orsus-session-title'],
      ['system-prompt', '@moonweaveai/orsus-system-prompt'],
      ['tools', '@moonweaveai/orsus-tools'],
      ['mcp-resources', '@moonweaveai/orsus-mcp-resources'],
      ['agent', '@moonweaveai/orsus-agent'],
      ['llm-retry', '@moonweaveai/orsus-llm-retry'],
      ['jobs', '@moonweaveai/orsus-jobs-local'],
      ['agent-loop', '@moonweaveai/orsus-agent-loop'],
      ['persistent-bash', '@moonweaveai/orsus-tool-bash-persistent'],
      ['persistent-pwsh', '@moonweaveai/orsus-tool-pwsh-persistent'],
      ['sessions', '@moonweaveai/orsus-session-persistence-jsonl'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-orsus')?.config).toEqual({
      apiKeyEnv: 'ORSUS_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.ORSUS_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.ORSUS_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
    })
    expect(rows.find(row => row.id === 'agent-loop')?.config).toEqual({ agents: [] })
    expect(rows.find(row => row.id === 'tool-fs')?.config).toEqual({ read: false, readImage: true, write: false, edit: false })
    expect(rows.find(row => row.id === 'compaction-basic')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'terminal-bash')).toMatchObject({
      disabled: { __jsExpr: "process.platform === 'win32'" },
    })
    expect(rows.find(row => row.id === 'terminal-pwsh')).toMatchObject({
      disabled: { __jsExpr: "process.platform !== 'win32'" },
      config: { shellDialect: 'pwsh', timeoutMs: 300000 },
    })
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(
      [...new Set(rows.map(row => row.name).filter((name): name is string => name !== undefined).map(packageName))].sort(),
    )
  })
})
