/**
 * Finding `uv` and `uvx`, known causes of failed connections, and tools a server adds while it runs
 * (`notifications/tools/list_changed`).
 */

import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as McpClient from '../src/index.ts'
import { classifyMcpFailure, describeMcpFailure, resolveStdioCommand } from '../src/index.ts'

describe('uv/uvx runtime', () => {
  const windows = {
    platform: 'win32' as const, homeDir: 'C:\\Users\\Alice Smith',
    pathExists: (file: string) => file === 'C:\\Users\\Alice Smith\\.local\\bin\\uvx.exe',
  }

  it('finds uvx in a Windows folder with a space, and through any spelling of Path', () => {
    const profile = { USERPROFILE: 'C:\\Users\\Alice Smith' }
    expect(resolveStdioCommand('uvx', ['some-server'], profile, windows)).toEqual({
      command: 'C:\\Users\\Alice Smith\\.local\\bin\\uvx.exe', args: ['some-server'],
    })
    const onPath = { ...windows, pathExists: (file: string) => file === 'D:\\my tools\\uv.exe' }
    expect(resolveStdioCommand('uv.exe', ['run', 'x'], { Path: 'C:\\Windows;"D:\\my tools"' }, onPath)).toEqual({
      command: 'D:\\my tools\\uv.exe', args: ['run', 'x'],
    })
  })

  it('runs `uv tool run` where only uv is installed', () => {
    const found = resolveStdioCommand('uvx', ['some-server'], { PATH: '/usr/bin' }, {
      platform: 'darwin', homeDir: '/Users/dev', pathExists: file => file === '/Users/dev/.local/bin/uv',
    })
    expect(found).toEqual({ command: '/Users/dev/.local/bin/uv', args: ['tool', 'run', 'some-server'] })
  })

  it('leaves other programs, existing paths, and a missing uv as they are configured', () => {
    const nothing = { platform: 'linux' as const, homeDir: '/home/dev', pathExists: () => false }
    expect(resolveStdioCommand('node', ['a.js'], {}, nothing)).toEqual({ command: 'node', args: ['a.js'] })
    expect(resolveStdioCommand('uvx', ['s'], {}, nothing)).toEqual({ command: 'uvx', args: ['s'] })
    expect(resolveStdioCommand('/opt/uv/uvx', ['s'], {}, { ...nothing, pathExists: file => file === '/opt/uv/uvx' }))
      .toEqual({ command: '/opt/uv/uvx', args: ['s'] })
    expect(resolveStdioCommand('uv', ['s'], {}).args).toEqual(['s'])
  })

  it('names a cause only when the message shows it, and keeps the message', () => {
    expect(classifyMcpFailure(new Error('spawn uvx ENOENT'), 'uvx')).toBe('ORSUS_MCP_NO_UV')
    expect(classifyMcpFailure(new Error('spawn my-server ENOENT'), 'my-server')).toBeUndefined()
    expect(classifyMcpFailure(new Error('No interpreter found for Python 3.13'), 'uvx')).toBe('ORSUS_MCP_NO_PYTHON')
    expect(classifyMcpFailure(new Error('Connection timed out after 5000ms'))).toBe('ORSUS_MCP_TIMEOUT')
    expect(classifyMcpFailure(new Error('The proxy 127.0.0.1:7890 refused the connection'))).toBe('ORSUS_MCP_PROXY_ERROR')
    // A local server that is down is not the fault of a proxy.
    const down = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:7890') })
    expect(describeMcpFailure(down)).toBe('[ORSUS_MCP_UNREACHABLE] fetch failed: connect ECONNREFUSED 127.0.0.1:7890')
    expect(describeMcpFailure('HTTP 500')).toBe('HTTP 500')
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
