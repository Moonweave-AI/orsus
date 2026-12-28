/**
 * Tests for cross-platform `uv`/`uvx` runtime resolution, Windows spaced paths, proxy forwarding (`127.0.0.1:7890`),
 * PyPI `colab-mcp` rejection, pinned official `googlecolab/colab-mcp` normalization, verified archive download,
 * failure classification, and live `notifications/tools/list_changed` dynamic tool discovery.
 */

import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as McpClient from '../src/index.ts'
import {
  assertSafeColabMcpArgs, astralUvReleaseUrl, classifyMcpFailure, COLAB_MCP_COMMIT, COLAB_MCP_GIT_SPEC,
  downloadVerifiedUvArchive, normalizeColabMcpArgs, resolveStdioSpawnSpec, testMcpServer,
} from '../src/index.ts'

describe('uv/uvx runtime & Google Colab MCP guardrails', () => {
  it('rejects bare PyPI colab-mcp and pins official googlecolab/colab-mcp with Python 3.13 and socksio behind proxy', () => {
    expect(() => { assertSafeColabMcpArgs(['colab-mcp']) }).toThrow(/ORSUS_MCP_UNSAFE_COLAB_PYPI/)
    expect(() => { assertSafeColabMcpArgs(['colab_mcp==0.1.0']) }).toThrow(/ORSUS_MCP_UNSAFE_COLAB_PYPI/)

    const normalized = normalizeColabMcpArgs(
      ['git+https://github.com/googlecolab/colab-mcp'],
      { ALL_PROXY: 'socks5://127.0.0.1:7890' },
    )
    expect(normalized).toEqual([
      '--python',
      '3.13',
      '--with',
      'socksio',
      COLAB_MCP_GIT_SPEC,
    ])
    expect(COLAB_MCP_GIT_SPEC).toContain(COLAB_MCP_COMMIT)
  })

  it('resolves uvx across Windows spaced paths, macOS ~/.local/bin, uv tool run, and python -m uv while forwarding proxy env', () => {
    const winUvx = 'C:\\Users\\Alice Smith\\.local\\bin\\uvx.exe'
    const winSpec = resolveStdioSpawnSpec('uvx', ['git+https://github.com/googlecolab/colab-mcp'], {}, {
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice Smith',
      env: {
        USERPROFILE: 'C:\\Users\\Alice Smith',
        LOCALAPPDATA: 'C:\\Users\\Alice Smith\\AppData\\Local',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        ALL_PROXY: 'socks5h://127.0.0.1:7890',
      },
      pathExists: p => p.replaceAll('/', '\\') === winUvx,
    })
    expect(winSpec.uvResolved).toBe(true)
    expect(winSpec.command.replaceAll('/', '\\')).toBe(winUvx)
    expect(winSpec.env['HTTPS_PROXY']).toBe('http://127.0.0.1:7890')
    expect(winSpec.args).toContain('--with')
    expect(winSpec.args).toContain('socksio')
    expect(winSpec.args).toContain(COLAB_MCP_GIT_SPEC)

    // Falls back to `uv tool run` when only `uv` exists.
    const macUv = '/Users/dev/.local/bin/uv'
    const macSpec = resolveStdioSpawnSpec('uvx', ['git+https://github.com/googlecolab/colab-mcp'], {}, {
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { PATH: '/usr/bin' },
      pathExists: p => p === macUv,
    })
    expect(macSpec.command).toBe(macUv)
    expect(macSpec.args.slice(0, 2)).toEqual(['tool', 'run'])

    // Falls back to `python3 -m uv tool run` when uv is installed as a Python package.
    const pySpec = resolveStdioSpawnSpec('uvx', ['git+https://github.com/googlecolab/colab-mcp'], {}, {
      platform: 'linux',
      homeDir: '/home/dev',
      env: { PATH: '/usr/bin' },
      pathExists: p => p === '/usr/bin/python3',
      pythonHasUv: p => p === '/usr/bin/python3',
    })
    expect(pySpec.command).toBe('/usr/bin/python3')
    expect(pySpec.args.slice(0, 4)).toEqual(['-m', 'uv', 'tool', 'run'])
  })

  it('downloads and SHA-256 verifies an Astral uv archive directly without curl | sh', async () => {
    expect(astralUvReleaseUrl('win32', 'x64')).toMatch(/^https:\/\/github\.com\/astral-sh\/uv\/releases\/download\/.*windows-msvc\.zip$/u)
    const dir = mkdtempSync(join(tmpdir(), 'orsus-uv-test-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })

    const payload = Buffer.from('fake-uv-archive-bytes')
    const digest = createHash('sha256').update(payload).digest('hex')
    const ok = await downloadVerifiedUvArchive({
      platform: 'darwin',
      arch: 'arm64',
      cacheDir: dir,
      expectedSha256: digest,
      fetchImpl: async () => new Response(payload, { status: 200 }),
    })
    expect(ok.sha256).toBe(digest)

    await expect(downloadVerifiedUvArchive({
      platform: 'darwin',
      arch: 'arm64',
      cacheDir: dir,
      expectedSha256: '0'.repeat(64),
      fetchImpl: async () => new Response(payload, { status: 200 }),
    })).rejects.toThrow(/ORSUS_MCP_NO_UV/)
  })

  it('classifies missing uv, missing Python, proxy errors, timeouts, and unsafe PyPI colab-mcp in probes', async () => {
    expect(classifyMcpFailure(new Error('spawn uvx ENOENT'), 'uvx')).toBe('ORSUS_MCP_NO_UV')
    expect(classifyMcpFailure(new Error('No interpreter found for Python 3.13'), 'uvx')).toBe('ORSUS_MCP_NO_PYTHON')
    expect(classifyMcpFailure(new Error('UND_ERR_SOCKET via 127.0.0.1:7890'))).toBe('ORSUS_MCP_PROXY_ERROR')
    expect(classifyMcpFailure(new Error('Connection timed out after 5000ms'))).toBe('ORSUS_MCP_TIMEOUT')

    const probed = await testMcpServer({
      transport: 'stdio',
      serverName: 'colab',
      command: 'uvx',
      args: ['colab-mcp'],
      env: {},
      cwd: '',
      toolCallTimeoutMs: 5_000,
      failOnStartupError: false,
    })
    expect(probed.ok).toBe(false)
    if (!probed.ok) expect(probed.error).toContain('ORSUS_MCP_UNSAFE_COLAB_PYPI')
  })

  it('handles notifications/tools/list_changed from a stand-in Colab MCP server and dynamically registers execution tools', async () => {
    const fixturePath = fileURLToPath(new URL('./fixtures/colab-standin-server.ts', import.meta.url))
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const fiber = ctx.plugin(McpClient, {
      transport: 'stdio',
      serverName: 'colab',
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

    // Before opening a Colab browser session, only `open_colab_browser_connection` is registered.
    expect(ctx.tools.get('mcp__colab__open_colab_browser_connection')).toBeDefined()
    expect(ctx.tools.get('mcp__colab__run_python_cell')).toBeUndefined()

    const openResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('colab-open-1'),
      name: 'mcp__colab__open_colab_browser_connection',
      arguments: {},
    })
    expect(openResult.isError).toBe(false)
    expect(JSON.stringify(openResult)).toContain('connected:standin-notebook')

    // After the server emits `notifications/tools/list_changed`, `run_python_cell` appears automatically.
    await vi.waitFor(() => {
      expect(ctx.tools.get('mcp__colab__run_python_cell')).toBeDefined()
    }, { timeout: 5_000 })

    const cellResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('colab-run-1'),
      name: 'mcp__colab__run_python_cell',
      arguments: { code: 'print(2 + 2)' },
    })
    expect(cellResult.isError).toBe(false)
    expect(JSON.stringify(cellResult)).toContain('ran:print(2 + 2)')
  })
})
