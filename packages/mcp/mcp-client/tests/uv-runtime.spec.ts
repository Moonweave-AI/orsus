/**
 * Cross-platform `uv`/`uvx` resolution, Windows spaced paths, proxy forwarding, failure classification, and tools a
 * server adds while it runs (`notifications/tools/list_changed`).
 */

import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as McpClient from '../src/index.ts'
import { classifyMcpFailure, resolveStdioSpawnSpec } from '../src/index.ts'

describe('uv/uvx runtime', () => {
  it('resolves uvx across Windows spaced paths and `uv tool run` while forwarding proxy env and keeping the arguments', () => {
    const winUvx = 'C:\\Users\\Alice Smith\\.local\\bin\\uvx.exe'
    const winSpec = resolveStdioSpawnSpec('uvx', ['some-server'], {}, {
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice Smith',
      env: {
        USERPROFILE: 'C:\\Users\\Alice Smith',
        LOCALAPPDATA: 'C:\\Users\\Alice Smith\\AppData\\Local',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      },
      pathExists: p => p.replaceAll('/', '\\') === winUvx,
    })
    expect(winSpec.uvResolved).toBe(true)
    expect(winSpec.command.replaceAll('/', '\\')).toBe(winUvx)
    expect(winSpec.env['HTTPS_PROXY']).toBe('http://127.0.0.1:7890')
    expect(winSpec.args).toEqual(['some-server'])

    const macUv = '/Users/dev/.local/bin/uv'
    const macSpec = resolveStdioSpawnSpec('uvx', ['some-server'], {}, {
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { PATH: '/usr/bin' },
      pathExists: p => p === macUv,
    })
    expect(macSpec.command).toBe(macUv)
    expect(macSpec.args).toEqual(['tool', 'run', 'some-server'])
  })

  it('classifies missing uv, missing Python, proxy errors, and timeouts', () => {
    expect(classifyMcpFailure(new Error('spawn uvx ENOENT'), 'uvx')).toBe('ORSUS_MCP_NO_UV')
    expect(classifyMcpFailure(new Error('No interpreter found for Python 3.13'), 'uvx')).toBe('ORSUS_MCP_NO_PYTHON')
    expect(classifyMcpFailure(new Error('UND_ERR_SOCKET via 127.0.0.1:7890'))).toBe('ORSUS_MCP_PROXY_ERROR')
    expect(classifyMcpFailure(new Error('Connection timed out after 5000ms'))).toBe('ORSUS_MCP_TIMEOUT')
  })

  it('registers a tool a server announces with notifications/tools/list_changed', async () => {
    const fixturePath = fileURLToPath(new URL('./fixtures/growing-tools-server.ts', import.meta.url))
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const fiber = ctx.plugin(McpClient, {
      transport: 'stdio',
      serverName: 'grows',
      command: process.execPath,
      args: [fixturePath],
      env: {},
      cwd: '',
      toolCallTimeoutMs: 15_000,
      failOnStartupError: true,
    })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
    })
    await fiber

    // Before the unlock call, only `unlock` is registered.
    expect(ctx.tools.get('mcp__grows__unlock')).toBeDefined()
    expect(ctx.tools.get('mcp__grows__run_snippet')).toBeUndefined()

    const openResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('unlock-1'),
      name: 'mcp__grows__unlock',
      arguments: {},
    })
    expect(openResult.isError).toBe(false)
    expect(JSON.stringify(openResult)).toContain('unlocked')

    // After the server emits `notifications/tools/list_changed`, `run_snippet` appears automatically.
    await vi.waitFor(() => {
      expect(ctx.tools.get('mcp__grows__run_snippet')).toBeDefined()
    }, { timeout: 5_000 })

    const cellResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('run-1'),
      name: 'mcp__grows__run_snippet',
      arguments: { code: 'print(2 + 2)' },
    })
    expect(cellResult.isError).toBe(false)
    expect(JSON.stringify(cellResult)).toContain('ran:print(2 + 2)')
  })
})
