/** Git credential client and rendered helper script against loopback stub gateways. */

import { spawn } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EgressError } from '../src/errors.ts'
import {
  parseGitCredentialInput,
  renderGitCredentialHelperScript,
  requestGitCredential,
  runGitCredentialHelper,
} from '../src/git-credential.ts'

type Behavior = (req: IncomingMessage, res: ServerResponse, body: string) => void

describe('git credential client and helper script', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function stub(behavior: Behavior): Promise<{ readonly baseUrl: string; readonly headers: Array<IncomingMessage['headers']> }> {
    const headers: Array<IncomingMessage['headers']> = []
    const sockets = new Set<Socket>()
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      req.on('end', () => {
        headers.push(req.headers)
        behavior(req, res, Buffer.concat(chunks).toString('utf8'))
      })
    })
    server.on('connection', (socket) => {
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket) })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanups.push(async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })
    return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, headers }
  }

  const limits = { maxResponseBytes: 512, timeoutMs: 250 }
  const query = { protocol: 'https', host: 'github.com' }
  const json = (res: ServerResponse, status: number, body: string): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(body)
  }

  it('parses git attributes, ignoring lines without a key', () => {
    expect(parseGitCredentialInput('garbage\n=novalue\nprotocol=https\nhost=h\npath=a/b\nusername=u\n\nignored=1\n'))
      .toEqual({ protocol: 'https', host: 'h', path: 'a/b', username: 'u' })
    expect(() => parseGitCredentialInput('protocol=https\n')).toThrow(/requires both/)
  })

  it('sends the gateway token, never the secret, and returns the granted pair', async () => {
    const gateway = await stub((_req, res) => { json(res, 200, '{"username":"u","password":"p"}') })
    const granted = await requestGitCredential({ ...query, path: 'o/r' }, { kind: 'http', baseUrl: gateway.baseUrl, token: 'tok-1' }, limits)
    expect(granted).toEqual({ username: 'u', password: 'p' })
    expect(gateway.headers[0]?.['x-cantilune-gateway-token']).toBe('tok-1')
    await requestGitCredential(query, { kind: 'http', baseUrl: gateway.baseUrl }, limits)
    expect(gateway.headers[1]?.['x-cantilune-gateway-token']).toBeUndefined()
  })

  it('maps refusals, bad statuses, malformed bodies, oversize replies, truncation, silence, and aborts to typed errors', async () => {
    const modes: Record<string, Behavior> = {
      denied: (_req, res) => { json(res, 403, '{}') },
      status: (_req, res) => { json(res, 500, '{}') },
      invalid: (_req, res) => { json(res, 200, 'not json') },
      incomplete: (_req, res) => { json(res, 200, '{"username":"u","password":""}') },
      scalar: (_req, res) => { json(res, 200, 'null') },
      big: (_req, res) => { json(res, 200, 'x'.repeat(2000)) },
      cut: (_req, res) => {
        res.writeHead(200, { 'content-length': '100' })
        res.write('{"user')
        setTimeout(() => { res.socket?.destroy() }, 20)
      },
      silent: () => undefined,
    }
    const gateway = await stub((req, res, body) => {
      const mode = (JSON.parse(body) as { host: string }).host
      modes[mode]!(req, res, body)
    })
    const endpoint = { kind: 'http', baseUrl: gateway.baseUrl } as const
    const ask = (host: string, signal?: AbortSignal) => requestGitCredential({ protocol: 'https', host }, endpoint, limits, signal)

    await expect(ask('denied')).rejects.toMatchObject({ code: 'CREDENTIAL_NOT_GRANTED' })
    const failure = async (host: string): Promise<EgressError> => {
      try {
        await ask(host)
      } catch (error: unknown) {
        if (error instanceof EgressError) return error
        throw error
      }
      throw new Error(`expected ${host} to be refused`)
    }
    for (const [host, message] of [['status', /HTTP 500/], ['invalid', /invalid JSON/], ['incomplete', /incomplete/], ['scalar', /incomplete/], ['big', /maximum size/]] as const) {
      const error = await failure(host)
      expect(error.code, host).toBe('EGRESS_UPSTREAM_ERROR')
      expect(error.message, host).toMatch(message)
    }
    await expect(ask('cut')).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    const startedAt = Date.now()
    await expect(ask('silent')).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    expect(Date.now() - startedAt).toBeLessThan(2000)

    const controller = new AbortController()
    const aborted = ask('silent', controller.signal)
    setTimeout(() => { controller.abort() }, 30)
    await expect(aborted).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    await expect(runGitCredentialHelper('put', '', endpoint, limits)).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
  })

  it('runs the rendered script with bounded input, output, and time and forwards the token', async () => {
    const modes: Record<string, Behavior> = {
      ok: (_req, res) => { json(res, 200, '{"username":"u","password":"p"}') },
      big: (_req, res) => { json(res, 200, `{"username":"u","password":"${'p'.repeat(2000)}"}`) },
      bad: (_req, res) => { json(res, 200, 'nope') },
      newline: (_req, res) => { json(res, 200, '{"username":"u","password":"p\\nq"}') },
      denied: (_req, res) => { json(res, 403, '{}') },
      silent: () => undefined,
    }
    const gateway = await stub((req, res, body) => {
      modes[(JSON.parse(body) as { host: string }).host]!(req, res, body)
    })
    const dir = await mkdtemp(join(tmpdir(), 'dsh-eg-script-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const scriptPath = join(dir, 'helper.cjs')
    const script = renderGitCredentialHelperScript({ maxInputBytes: 16_384, maxResponseBytes: 512, timeoutMs: 300 })
    await writeFile(scriptPath, script, { mode: 0o700 })
    await chmod(scriptPath, 0o700)

    const run = async (args: string[], stdin: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string }> =>
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [scriptPath, ...args], { env, stdio: ['pipe', 'pipe', 'ignore'] })
        let stdout = ''
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => { stdout += chunk })
        child.once('error', reject)
        child.once('close', (code) => { resolve({ code, stdout }) })
        child.stdin.on('error', () => undefined)
        child.stdin.end(stdin)
      })
    const env = { CANTILUNE_GATEWAY_URL: gateway.baseUrl, CANTILUNE_GATEWAY_TOKEN: 'tok-script' }
    const input = (host: string): string => `protocol=https\nhost=${host}\n\n`

    expect(await run(['get'], input('ok'), env)).toEqual({ code: 0, stdout: 'username=u\npassword=p\n\n' })
    expect(gateway.headers[0]?.['x-cantilune-gateway-token']).toBe('tok-script')
    for (const host of ['big', 'bad', 'newline', 'denied', 'silent']) {
      expect(await run(['get'], input(host), env), host).toEqual({ code: 1, stdout: '' })
    }
    expect(await run(['get'], 'protocol=https\n\n', env)).toEqual({ code: 1, stdout: '' })
    expect(await run(['get'], `protocol=https\nhost=ok\n${'x'.repeat(20_000)}\n\n`, env)).toEqual({ code: 1, stdout: '' })
    expect(await run(['store'], input('ok'), env)).toEqual({ code: 0, stdout: '' })
    expect((await run(['bogus'], '', env)).code).toBe(1)
    expect((await run(['get'], input('ok'), { CANTILUNE_GATEWAY_SOCKET: join(dir, 'missing.sock') })).code).toBe(1)
  })
})
