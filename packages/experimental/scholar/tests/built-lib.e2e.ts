import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Built-artifact smoke of `lib/mcp-server.js`: the bundle is copied alone into an empty directory with no `node_modules`, as
 * an environment holds it, and plain Node serves MCP over stdio. No test here reaches the network. The suite self-skips when
 * the package has not been built.
 */

const builtBundle = fileURLToPath(new URL('../lib/mcp-server.js', import.meta.url))
const CONFIG = JSON.stringify({ contact: 'scholar-smoke@example.invalid', enabledSources: ['openalex'] })

const directories: string[] = []
const children: ChildProcessByStdio<Writable, Readable, Readable>[] = []

afterEach(() => {
  for (const child of children.splice(0)) child.kill()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

interface Reply {
  readonly id?: number
  readonly result?: {
    readonly tools?: readonly { readonly name: string; readonly annotations?: { readonly readOnlyHint?: boolean } }[]
    readonly content?: readonly { readonly text?: string }[]
    readonly isError?: boolean
  }
}

/** Start the bundle from a fresh directory and return a JSON-RPC session over its stdio. */
function start(env: Record<string, string>) {
  const directory = mkdtempSync(join(tmpdir(), 'scholar-mcp-'))
  directories.push(directory)
  const placed = join(directory, 'scholar-mcp-server.mjs')
  copyFileSync(builtBundle, placed)
  const child = spawn(process.execPath, [placed], { cwd: directory, env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  let buffer = ''
  const waiting = new Map<number, (reply: Reply) => void>()
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      const reply = JSON.parse(line) as Reply
      if (reply.id !== undefined) waiting.get(reply.id)?.(reply)
    }
  })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  let next = 0
  return {
    exited: new Promise<{ code: number | null; stderr: string }>((resolve) => { child.on('close', (code) => { resolve({ code, stderr }) }) }),
    request: (method: string, params: object): Promise<Reply> => new Promise((resolve) => {
      next += 1
      waiting.set(next, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`)
    }),
    notify: (method: string): void => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`) },
  }
}

describe.skipIf(!existsSync(builtBundle))('built scholar MCP server bundle', () => {
  it('lists its read-only tools over stdio when run alone under plain Node', async () => {
    const session = start({ ORSUS_SCHOLAR_MCP_CONFIG: CONFIG })
    const initialized = await session.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } })
    expect(initialized.result).toBeDefined()
    session.notify('notifications/initialized')

    const listed = await session.request('tools/list', {})

    expect(listed.result?.tools?.map(tool => tool.name)).toEqual([
      'scholar_search', 'scholar_lookup', 'scholar_open_access', 'scholar_daily_papers', 'scholar_venue_papers', 'scholar_author_papers', 'scholar_citations',
    ])
    expect(listed.result?.tools?.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true)
  }, 60_000)

  it('answers a call to a disabled source with a coded tool error and no request', async () => {
    const session = start({ ORSUS_SCHOLAR_MCP_CONFIG: CONFIG })
    await session.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } })
    session.notify('notifications/initialized')

    const called = await session.request('tools/call', { name: 'scholar_lookup', arguments: { source: 'crossref', id: '10.1000/example' } })

    expect(called.result?.isError).toBe(true)
    expect(called.result?.content?.[0]?.text).toMatch(/^SCHOLAR_SOURCE_DISABLED: /)
    expect(called.result?.content?.[0]?.text).not.toContain('scholar-smoke@example.invalid')
  }, 60_000)

  it('exits with a non-zero code and names the variable when its configuration is missing or invalid', async () => {
    const missing = start({})
    expect(await missing.exited).toMatchObject({ code: 1, stderr: expect.stringContaining('ORSUS_SCHOLAR_MCP_CONFIG') as string })

    const invalid = start({ ORSUS_SCHOLAR_MCP_CONFIG: '{"contact":"not-an-email"}' })
    const { code, stderr } = await invalid.exited
    expect(code).toBe(1)
    expect(stderr).not.toContain('not-an-email')
  }, 60_000)
})
