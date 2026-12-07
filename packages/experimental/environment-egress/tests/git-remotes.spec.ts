import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { scrubbedParentEnv } from '@moonweaveai/cantilune-subprocess'
import { Config, resolveEgressSpec } from '../src/config.ts'
import { gitConfigEnv } from '../src/service.ts'
import {
  bootEgressHarness,
  MemoryCredentials,
  parseErrorPayload,
  type BootedEgressHarness,
} from './support/harness.ts'
import { startLoopbackRelay } from './support/loopback-relay.ts'
import {
  SCRIPTED_ADVERTISEMENT,
  startGitBackedUpstream,
  startScriptedSmartHttpUpstream,
  type SmartHttpUpstream,
} from './support/smart-http.ts'

const SECRET = 'ghp_git_remote_sentinel_5c1e9a'
const BASIC = `Basic ${Buffer.from(`x-access-token:${SECRET}`).toString('base64')}`
const ADVERTISE = '/github/org/repo.git/info/refs?service=git-upload-pack'

interface Reply { readonly statusCode: number; readonly headers: IncomingHttpHeaders; readonly body: Buffer }

type Target = { readonly socketPath: string }

function open(
  target: Target,
  path: string,
  method: string,
  headers: Record<string, string>,
  onResponse: (reply: Omit<Reply, 'body'>, stream: NodeJS.ReadableStream) => void,
): ReturnType<typeof httpRequest> {
  return httpRequest({ socketPath: target.socketPath, path, method, headers }, (res) => {
    onResponse({ statusCode: res.statusCode ?? 0, headers: res.headers }, res)
  })
}

interface SendOptions { method?: string; headers?: Record<string, string>; body?: Buffer | string | undefined }

async function send(target: Target, path: string, options: SendOptions = {}): Promise<Reply> {
  return await new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(options.body)
    const req = open(
      target,
      path,
      options.method ?? 'GET',
      { ...(body === undefined ? {} : { 'content-length': String(body.length) }), ...options.headers },
      (reply, stream) => {
        const chunks: Buffer[] = []
        stream.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        stream.on('end', () => { resolve({ ...reply, body: Buffer.concat(chunks) }) })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

function everythingReceived(replies: readonly Reply[]): string {
  return replies.map(reply => `${JSON.stringify(reply.headers)}${reply.body.toString('latin1')}`).join('\n')
}

describe('git remotes through the credential gateway', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(
    upstream: SmartHttpUpstream,
    config: Record<string, unknown> = {},
    host = 'github.com',
  ): Promise<BootedEgressHarness> {
    const harness = await bootEgressHarness({
      secrets: { GH: SECRET },
      upstreamCaPems: [upstream.cert.certPem],
      routes: new Map([[`${host}:443`, upstream.port]]),
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 400,
        gitServices: {
          github: { host, pathPrefix: 'org', credentialRef: 'GH', allowedAgents: ['agent-1'] },
        },
        ...config,
      },
    })
    cleanups.push(() => harness.dispose())
    return harness
  }

  async function attach(harness: BootedEgressHarness, id: string, agentId = 'agent-1') {
    const environmentId = EnvironmentId(id)
    const attachment = await harness.ctx.egress.attach({
      environmentId,
      networkName: `net-${id}`,
      policy: { posture: 'balanced' },
      agentId,
    })
    cleanups.push(() => attachment.release())
    const address = harness.ctx.egress.getGatewayAddress(environmentId)!
    return {
      environmentId,
      attachment,
      address,
      socket: { socketPath: address.socketPath } as const,
    }
  }

  it('forwards clone-style discovery and fetch requests with the credential added on the Host side only', async () => {
    const upstream = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { environmentId, attachment, socket } = await attach(harness, 'env-clone')

    const discovery = await send(socket, ADVERTISE, {
      headers: { authorization: 'Bearer spoofed', 'git-protocol': 'version=2', expect: '100-continue' },
    })
    expect(discovery.statusCode).toBe(200)
    expect(discovery.headers['content-type']).toBe('application/x-git-upload-pack-advertisement')
    expect(discovery.body.equals(SCRIPTED_ADVERTISEMENT)).toBe(true)
    expect(upstream.requests[0]).toMatchObject({ method: 'GET', url: '/org/repo.git/info/refs?service=git-upload-pack' })
    expect(upstream.requests[0]?.headers.authorization).toBe(BASIC)
    expect(upstream.requests[0]?.headers['git-protocol']).toBe('version=2')
    expect(upstream.requests[0]?.headers.expect).toBeUndefined()

    const fetchBody = Buffer.from('0032want aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n00000009done\n')
    const fetched = await send(socket, '/github/org/repo.git/git-upload-pack', {
      method: 'POST',
      headers: { 'content-type': 'application/x-git-upload-pack-request' },
      body: fetchBody,
    })
    expect(fetched.statusCode).toBe(200)
    expect(fetched.body.toString('utf8')).toBe(`ack\ndone ${fetchBody.length} ${createHash('sha256').update(fetchBody).digest('hex')}\n`)
    expect(upstream.requests[1]?.headers.authorization).toBe(BASIC)

    expect(upstream.requests).toHaveLength(2)

    // No response the environment can read, and nothing it was configured with, holds the credential.
    const seen = everythingReceived([discovery, fetched]) + JSON.stringify(attachment.env)
    for (const needle of [SECRET, BASIC, BASIC.slice('Basic '.length), Buffer.from(SECRET).toString('base64')]) {
      expect(seen).not.toContain(needle)
    }
    const audit = harness.ctx.egress.listAudit({ environmentId, component: 'git-credential' })
    expect(audit.map(event => event.decision)).toEqual(['allow', 'allow'])
    expect(audit[0]).toMatchObject({ action: 'git-credential', method: 'GET', target: 'github.com' })
    expect(JSON.stringify(harness.ctx.egress.listAudit({ environmentId }))).not.toContain(SECRET)
  })

  it('streams a large chunked push and its response without buffering either side', async () => {
    const upstream = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { socket } = await attach(harness, 'env-push')

    const pack = randomBytes(24 * 1024 * 1024)
    const firstChunk = pack.subarray(0, 64 * 1024)
    let firstResponseChunk = ''
    const finished = new Promise<Reply>((resolve, reject) => {
      const req = open(socket, '/github/org/repo.git/git-receive-pack', 'POST', {
        'transfer-encoding': 'chunked',
        'content-type': 'application/x-git-receive-pack-request',
        authorization: 'Bearer spoofed',
      }, (reply, stream) => {
        const chunks: Buffer[] = []
        stream.on('data', (chunk: Buffer) => {
          if (firstResponseChunk === '') firstResponseChunk = chunk.toString('utf8')
          chunks.push(chunk)
        })
        stream.on('end', () => { resolve({ ...reply, body: Buffer.concat(chunks) }) })
      })
      req.on('error', reject)
      void (async () => {
        req.write(firstChunk)
        // The upstream has the first bytes, and the client has the first response bytes, while the request is still open.
        await vi.waitFor(() => { expect(upstream.events).toEqual(['request-chunk', 'response-first-chunk']) })
        await vi.waitFor(() => { expect(firstResponseChunk).toBe('ack\n') })
        for (let offset = firstChunk.length; offset < pack.length; offset += 1024 * 1024) {
          if (!req.write(pack.subarray(offset, offset + 1024 * 1024))) await new Promise<void>((drained) => { req.once('drain', drained) })
        }
        req.end()
      })().catch(reject)
    })
    const reply = await finished
    expect(reply.statusCode).toBe(200)
    expect(reply.body.toString('utf8')).toBe(`ack\ndone ${pack.length} ${createHash('sha256').update(pack).digest('hex')}\n`)
    expect(upstream.requests[0]?.headers['transfer-encoding']).toBe('chunked')
    expect(upstream.requests[0]?.headers['content-length']).toBeUndefined()
    expect(upstream.requests[0]?.headers.authorization).toBe(BASIC)
  }, 60_000)

  it('refuses non-smart-HTTP requests, other repositories, ungranted agents, and tainted turns with typed gateway refusals', async () => {
    const upstream = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream, {
      gitServices: {
        github: { host: 'github.com', pathPrefix: 'org', credentialRef: 'GH', allowedAgents: ['agent-1'] },
        tainted_ok: { host: 'github.com', pathPrefix: 'other', credentialRef: 'GH', allowedAgents: ['agent-1'], allowWhenTainted: true },
        outsider: { host: 'github.com', pathPrefix: 'secret', credentialRef: 'GH', allowedAgents: ['someone-else'] },
      },
    })
    const { environmentId, socket } = await attach(harness, 'env-refuse')
    const refused: Reply[] = []
    const expectRefusal = async (path: string, code: string, method = 'GET', status = 403): Promise<void> => {
      const reply = await send(socket, path, { method, body: method === 'POST' ? '0000' : undefined })
      refused.push(reply)
      expect(reply.statusCode, path).toBe(status)
      expect(parseErrorPayload(reply.body.toString('utf8')).error.code, path).toBe(code)
    }

    await expectRefusal('/github/org/repo.git/HEAD', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/objects/info/packs', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/info/refs', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/info/refs?service=other', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/info/refs?service=git-upload-pack&x=1', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/info/refs?service=git-upload-pack', 'EGRESS_DENIED', 'POST')
    await expectRefusal('/github/org/repo.git/git-upload-pack', 'EGRESS_DENIED')
    await expectRefusal('/github/org/repo.git/git-upload-pack?x=1', 'EGRESS_DENIED', 'POST')
    await expectRefusal('/github/org/repo.git/git-upload-pack', 'EGRESS_DENIED', 'DELETE')
    await expectRefusal('/github/info/refs?service=git-upload-pack', 'EGRESS_DENIED')
    await expectRefusal('/github/org/%25/git-upload-pack', 'EGRESS_DENIED', 'POST')
    await expectRefusal('/github/elsewhere/repo.git/info/refs?service=git-upload-pack', 'CREDENTIAL_NOT_GRANTED')
    await expectRefusal('/github/orgevil/repo.git/info/refs?service=git-upload-pack', 'CREDENTIAL_NOT_GRANTED')
    await expectRefusal('/outsider/secret/repo.git/info/refs?service=git-upload-pack', 'CREDENTIAL_NOT_GRANTED')
    expect(upstream.requests).toHaveLength(0)

    // Repository path prefixes accept the repository itself, `.git` spellings, and anything below it.
    for (const path of ['org', 'org.git', 'org/a/b.git', 'org.git/x']) {
      expect((await send(socket, `/github/${path}/info/refs?service=git-upload-pack`)).statusCode, path).toBe(200)
    }

    // A tainted turn refuses git unless the remote opts in.
    harness.ctx.egress.setTainted(environmentId, true, 'test')
    await expectRefusal(ADVERTISE, 'EGRESS_DENIED')
    expect((await send(socket, '/tainted_ok/other/repo.git/info/refs?service=git-upload-pack')).statusCode).toBe(200)
    harness.ctx.egress.setTainted(environmentId, false)

    // A missing credential refuses instead of forwarding unauthenticated.
    await harness.ctx.credentials.unset(credentialRef('GH'))
    await expectRefusal(ADVERTISE, 'CREDENTIAL_NOT_GRANTED')

    const denials = harness.ctx.egress.listAudit({ environmentId, component: 'git-credential', decision: 'deny' })
    expect(denials.length).toBeGreaterThanOrEqual(15)
    expect(denials.every(event => event.errorCode !== undefined && event.target === 'github.com')).toBe(true)
    expect(everythingReceived(refused) + JSON.stringify(denials)).not.toContain(SECRET)

    // Runtime grants name a git remote like any gateway service.
    await harness.ctx.credentials.set(credentialRef('GH'), SECRET)
    expect((await send(socket, '/outsider/secret/repo.git/info/refs?service=git-upload-pack')).statusCode).toBe(403)
    await harness.ctx.egress.widenPolicy(environmentId, harness.ctx.egress.getPolicy(environmentId)!.revision, {
      grantServices: ['outsider'],
      approvedBy: { kind: 'human', id: 'alice' },
    })
    expect((await send(socket, '/outsider/secret/repo.git/info/refs?service=git-upload-pack')).statusCode).toBe(200)

    // Disabled posture refuses git like every other gateway route.
    await harness.ctx.egress.setPolicy(environmentId, { agentId: 'agent-1', posture: 'disabled' })
    await expectRefusal(ADVERTISE, 'EGRESS_DENIED')
    expect(harness.ctx.egress.listAudit({ environmentId, component: 'git-credential', decision: 'deny' }).at(-1)?.reason).toContain('disabled')
  })

  it('reports upstream failures without upstream text and survives a client that drops mid-push', async () => {
    const upstream = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream, {
      gitServices: {
        github: { host: 'github.com', credentialRef: 'GH', allowedAgents: ['agent-1'] },
        broken: { host: 'broken.test', credentialRef: 'GH', allowedAgents: ['agent-1'] },
      },
    })
    const { socket } = await attach(harness, 'env-fail')

    const timedOut = await send(socket, '/github/hang/repo.git/info/refs?service=git-upload-pack')
    expect(timedOut.statusCode).toBe(504)
    expect(parseErrorPayload(timedOut.body.toString('utf8')).error.code).toBe('EGRESS_UPSTREAM_ERROR')

    const broken = await send(socket, '/broken/org/repo.git/info/refs?service=git-upload-pack')
    expect(broken.statusCode).toBe(502)
    expect(parseErrorPayload(broken.body.toString('utf8')).error.code).toBe('EGRESS_UPSTREAM_ERROR')

    await new Promise<void>((resolve) => {
      const req = open(socket, '/github/org/repo.git/git-receive-pack', 'POST', { 'content-length': '100000' }, () => {})
      req.on('error', () => { /* the client destroys the request on purpose */ })
      req.on('close', () => { resolve() })
      req.write('partial')
      void vi.waitFor(() => { expect(upstream.events).toContain('request-chunk') }).then(() => { req.destroy() })
    })
    expect((await send(socket, '/github/org/repo.git/info/refs?service=git-upload-pack')).statusCode).toBe(200)
  })

  it('stops a git request whose credential lookup finishes after the gateway began closing', async () => {
    const upstream = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { attachment, socket } = await attach(harness, 'env-git-closing')
    const credentials = harness.ctx.credentials
    if (!(credentials instanceof MemoryCredentials)) throw new Error('expected the in-memory credential provider')
    let release!: () => void
    credentials.gate = new Promise<void>((resolve) => { release = resolve })
    const pending = send(socket, ADVERTISE).then(() => 'replied', () => 'dropped')
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const releasing = attachment.release()
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    release()
    await releasing
    expect(await pending).toBe('dropped')
    expect(upstream.requests).toHaveLength(0)
  })

  it('describes each remote to git in GIT_CONFIG_PARAMETERS with shell single-quoting', () => {
    const { gitServices } = resolveEgressSpec(Config({
      gitServices: {
        gh: { host: 'github.com', pathPrefix: 'org', credentialRef: 'GH', allowedAgents: ['a'] },
        gl: { host: 'gitlab.test', credentialRef: 'GL', allowedAgents: ['a'] },
      },
    }), { runtimeDir: undefined, tmpDir: tmpdir() })
    expect(gitConfigEnv([], 'http://gw.test')).toEqual({})
    expect(gitConfigEnv(gitServices, 'http://gw.test:8080')).toEqual({
      GIT_CONFIG_PARAMETERS: [
        "'url.http://gw.test:8080/gh/org/.insteadOf=https://github.com/org/'",
        "'url.http://gw.test:8080/gh/org.git.insteadOf=https://github.com/org.git'",
        "'url.http://gw.test:8080/gl/.insteadOf=https://gitlab.test/'",
      ].join(' '),
    })
    const quoted = gitConfigEnv([{ ...gitServices[0]!, pathPrefix: "o'org" }], 'http://gw.test:8080')
    expect(quoted.GIT_CONFIG_PARAMETERS).toContain("'url.http://gw.test:8080/gh/o'\\''org/.insteadOf=https://github.com/o'\\''org/'")
  })

  describe.skipIf(spawnSync('git', ['--version']).status !== 0)('with a real git client', () => {
    interface GitRun { readonly code: number | null; readonly output: string }

    async function git(cwd: string, home: string, env: Record<string, string>, ...args: string[]): Promise<GitRun> {
      return await new Promise((resolve, reject) => {
        const child = spawn('git', args, {
          cwd,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: home,
            XDG_CONFIG_HOME: home,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.test',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.test',
            ...env,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => { output += chunk })
        child.stderr.on('data', (chunk: string) => { output += chunk })
        child.once('error', reject)
        child.once('exit', (code) => { resolve({ code, output }) })
      })
    }

    it('clones and pushes https://<host>/<repository> through the gateway using only the attachment environment', async () => {
      const root = await mkdtemp(join(tmpdir(), 'dsh-eg-git-'))
      cleanups.push(() => rm(root, { recursive: true, force: true }))
      const bare = join(root, 'repo.git')
      const seed = join(root, 'seed')
      const home = join(root, 'home')
      const clone = join(root, 'clone')
      await mkdir(home)
      await mkdir(seed)
      expect((await git(root, home, {}, 'init', '--bare', '-b', 'main', bare)).code).toBe(0)
      expect((await git(seed, home, {}, 'init', '-b', 'main')).code).toBe(0)
      await writeFile(join(seed, 'blob.bin'), randomBytes(3 * 1024 * 1024))
      expect((await git(seed, home, {}, 'add', '.')).code).toBe(0)
      expect((await git(seed, home, {}, 'commit', '-m', 'seed')).code).toBe(0)
      expect((await git(seed, home, {}, 'push', bare, 'main')).code).toBe(0)

      const upstream = await startGitBackedUpstream(['github.com'], bare)
      cleanups.push(() => upstream.close())
      let gatewaySocketPath = ''
      // Bind port 0 atomically first so no probe-then-close port race exists; route connections once attached.
      const relay = await startLoopbackRelay(() => gatewaySocketPath)
      cleanups.push(() => relay.close())
      const harness = await boot(upstream, { gatewayHostname: 'localhost', containerGatewayPort: relay.port, upstreamTimeoutMs: 20_000 })
      const { attachment, address } = await attach(harness, 'env-real-git')
      gatewaySocketPath = address.socketPath

      // Pass attachment.env through the real scrubbedParentEnv() used by /opt/cantilune/helper before invoking git.
      const previousEnv = new Map<string, string | undefined>()
      let scrubbed: Record<string, string>
      try {
        for (const [key, value] of Object.entries(attachment.env)) {
          previousEnv.set(key, process.env[key])
          process.env[key] = value
        }
        scrubbed = scrubbedParentEnv()
      } finally {
        for (const [key, prior] of previousEnv) {
          if (prior === undefined) Reflect.deleteProperty(process.env, key)
          else process.env[key] = prior
        }
      }
      expect(scrubbed.GIT_CONFIG_PARAMETERS).toBe(attachment.env.GIT_CONFIG_PARAMETERS)
      const env = { ...scrubbed }

      // Even local git commands like `git status` succeed under the scrubbed container env (no exit 128).
      expect((await git(seed, home, env, 'status', '--short')).code).toBe(0)

      const cloned = await git(root, home, env, 'clone', 'https://github.com/org/repo.git', clone)
      expect(cloned.output).not.toContain('fatal')
      expect(cloned.code).toBe(0)
      expect(await readFile(join(clone, 'blob.bin'))).toEqual(await readFile(join(seed, 'blob.bin')))
      expect(upstream.requests.map(request => `${request.method} ${request.url.split('?')[0]}`)).toContain('POST /org/repo.git/git-upload-pack')
      expect(upstream.requests.every(request => request.headers.authorization === BASIC)).toBe(true)

      await writeFile(join(clone, 'next.bin'), randomBytes(3 * 1024 * 1024))
      expect((await git(clone, home, env, 'add', '.')).code).toBe(0)
      expect((await git(clone, home, env, 'commit', '-m', 'next')).code).toBe(0)
      const pushed = await git(clone, home, env, 'push', 'origin', 'main')
      expect(pushed.code, pushed.output).toBe(0)
      const local = await git(clone, home, {}, 'rev-parse', 'main')
      const remote = await git(bare, home, {}, 'rev-parse', 'main')
      expect(remote.output).toBe(local.output)
      const pushes = upstream.requests.filter(request => request.url.endsWith('/git-receive-pack'))
      expect(pushes.some(request => request.headers['transfer-encoding'] === 'chunked')).toBe(true)

      // Nothing git wrote, printed, or was configured with holds the credential.
      const written: string[] = [cloned.output, pushed.output, JSON.stringify(env)]
      for (const file of await readdir(join(clone, '.git'))) {
        if (file === 'config' || file === 'FETCH_HEAD') written.push(await readFile(join(clone, '.git', file), 'utf8'))
      }
      for (const needle of [SECRET, BASIC.slice('Basic '.length)]) expect(written.join('\n')).not.toContain(needle)

      const other = await git(root, home, env, 'ls-remote', 'https://github.com/elsewhere/repo.git')
      expect(other.code).not.toBe(0)
    }, 120_000)
  })
})
