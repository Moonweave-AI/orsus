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

describe('dsh-sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = yaml.load(
      readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    ) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@moonweaveai/dsh-sdk-app'],
      ['sdk-jsonrpc-server', '@moonweaveai/dsh-sdk-jsonrpc-server'],
      ['cantilune-llm-api-extensions', '@moonweaveai/dsh-cantilune-llm-api-extensions'],
      ['session-log-cantilune', '@moonweaveai/dsh-session-log-cantilune'],
      ['plugin-package-inventory-cantilune', '@moonweaveai/dsh-plugin-package-inventory-cantilune'],
      ['llm-cantilune', '@moonweaveai/dsh-llm-cantilune-api-key'],
      ['sandbox', '@moonweaveai/dsh-sandbox-local'],
      ['filesystem', '@moonweaveai/dsh-fs-local'],
      ['attachment-local', '@moonweaveai/dsh-attachment-local'],
      ['tool-fs', '@moonweaveai/dsh-tool-fs'],
      ['working-directory', '@moonweaveai/dsh-working-directory'],
      ['tool-working-directory', '@moonweaveai/dsh-tool-working-directory'],
      ['session-projection', '@moonweaveai/dsh-session-projection'],
      ['token-meter', '@moonweaveai/dsh-token-meter'],
      ['compaction-basic', '@moonweaveai/dsh-compaction-basic'],
      ['image-offload', '@moonweaveai/dsh-compaction-image-offload'],
      ['sandbox-policy', '@moonweaveai/dsh-sandbox-policy'],
      ['subprocess', '@moonweaveai/dsh-subprocess-local'],
      ['pty', '@moonweaveai/dsh-terminal'],
      ['terminal-bash', '@moonweaveai/dsh-terminal-bash'],
      ['terminal-pwsh', '@moonweaveai/dsh-terminal-bash'],
      ['timer', '@moonweaveai/cordis-plugin-timer'],
      ['llm', '@moonweaveai/dsh-llm'],
      ['session', '@moonweaveai/dsh-session'],
      ['session-title', '@moonweaveai/dsh-session-title'],
      ['system-prompt', '@moonweaveai/dsh-system-prompt'],
      ['tools', '@moonweaveai/dsh-tools'],
      ['mcp-resources', '@moonweaveai/dsh-mcp-resources'],
      ['agent', '@moonweaveai/dsh-agent'],
      ['llm-retry', '@moonweaveai/dsh-llm-retry'],
      ['jobs', '@moonweaveai/dsh-jobs-local'],
      ['agent-loop', '@moonweaveai/dsh-agent-loop'],
      ['persistent-bash', '@moonweaveai/dsh-tool-bash-persistent'],
      ['persistent-pwsh', '@moonweaveai/dsh-tool-pwsh-persistent'],
      ['sessions', '@moonweaveai/dsh-session-persistence-jsonl'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-cantilune')?.config).toEqual({
      apiKeyEnv: 'CANTILUNE_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.DSH_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.DSH_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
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
