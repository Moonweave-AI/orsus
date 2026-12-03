/**
 * Loopback smart-HTTP git upstreams for gateway tests: a scripted one that records how requests and responses
 * stream, and one that serves a real bare repository through `git upload-pack` and `git receive-pack`.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer as createHttpsServer } from 'node:https'
import { createGunzip } from 'node:zlib'
import { createLoopbackTlsCertificate, type TestTlsCertificate } from './tls.ts'

/** One request a smart-HTTP upstream received. */
export interface SmartHttpRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
}

/** Loopback HTTPS upstream speaking enough smart-HTTP for the gateway to forward. */
export interface SmartHttpUpstream {
  readonly port: number
  readonly cert: TestTlsCertificate
  readonly requests: SmartHttpRequest[]
  /** Ordered markers of what the upstream has observed so far (`request-chunk`, `response-first-chunk`, ...). */
  readonly events: string[]
  close(): Promise<void>
}

/** Ref advertisement one `git-upload-pack` discovery request returns. */
export const SCRIPTED_ADVERTISEMENT = Buffer.from(
  '001e# service=git-upload-pack\n0000'
  + '0058aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa HEAD\0multi_ack side-band-64k agent=fake\n'
  + '0000',
  'utf8',
)

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  return (server.address() as AddressInfo).port
}

function closeable(server: ReturnType<typeof createServer>): () => Promise<void> {
  return () => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  })
}

/**
 * Start a scripted smart-HTTP upstream. `GET …/info/refs` returns {@link SCRIPTED_ADVERTISEMENT}; a `POST` to
 * `git-upload-pack` or `git-receive-pack` answers `ack` as soon as its first body chunk arrives, then a
 * `done <bytes> <sha256>` summary once the body ends. Any path below `/hang/` never answers.
 * @param dnsNames - hostnames the certificate covers.
 * @returns the running upstream.
 */
export async function startScriptedSmartHttpUpstream(dnsNames: readonly string[]): Promise<SmartHttpUpstream> {
  const cert = createLoopbackTlsCertificate(dnsNames)
  const requests: SmartHttpRequest[] = []
  const events: string[] = []
  const server = createHttpsServer({ key: cert.keyPem, cert: cert.certPem }, (req, res) => {
    requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: { ...req.headers } })
    const url = req.url ?? '/'
    if (url.startsWith('/hang/')) return
    if (req.method === 'GET' && url.includes('/info/refs?service=git-upload-pack')) {
      res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement', 'cache-control': 'no-cache' })
      res.end(SCRIPTED_ADVERTISEMENT)
      return
    }
    if (req.method === 'POST' && /\/git-(?:upload|receive)-pack$/u.test(url)) {
      const hash = createHash('sha256')
      let bytes = 0
      let answered = false
      req.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        hash.update(chunk)
        if (answered) return
        answered = true
        events.push('request-chunk')
        res.writeHead(200, { 'content-type': 'application/x-git-result' })
        res.write('ack\n')
        events.push('response-first-chunk')
      })
      req.on('end', () => {
        events.push('request-end')
        res.end(`done ${bytes} ${hash.digest('hex')}\n`)
      })
      return
    }
    res.writeHead(404).end('not found')
  })
  const port = await listen(server)
  return { port, cert, requests, events, close: closeable(server) }
}

/** Environment of the `git` processes behind the repository-backed upstream. */
const GIT_PROCESS_ENV = { PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1' } as const

/**
 * Start an HTTPS upstream that serves one bare repository with the real smart-HTTP protocol: discovery and the two
 * RPC endpoints run `git upload-pack` and `git receive-pack` in stateless mode, so a real `git` client can clone and push.
 * @param dnsNames - hostnames the certificate covers.
 * @param repositoryPath - absolute path of the bare repository.
 * @returns the running upstream.
 */
export async function startGitBackedUpstream(dnsNames: readonly string[], repositoryPath: string): Promise<SmartHttpUpstream> {
  const cert = createLoopbackTlsCertificate(dnsNames)
  const requests: SmartHttpRequest[] = []
  const events: string[] = []
  const server = createHttpsServer({ key: cert.keyPem, cert: cert.certPem }, (req, res) => {
    requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: { ...req.headers } })
    serveGit(repositoryPath, req, res)
  })
  const port = await listen(server)
  return { port, cert, requests, events, close: closeable(server) }
}

function serveGit(repositoryPath: string, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'https://upstream.test')
  const protocol = req.headers['git-protocol']
  const env = { ...GIT_PROCESS_ENV, ...(typeof protocol === 'string' ? { GIT_PROTOCOL: protocol } : {}) }
  const discovery = /\/info\/refs$/u.test(url.pathname) && req.method === 'GET'
  const service = discovery ? url.searchParams.get('service') : /\/(git-(?:upload|receive)-pack)$/u.exec(url.pathname)?.[1]
  if (service !== 'git-upload-pack' && service !== 'git-receive-pack') {
    res.writeHead(404).end()
    return
  }
  const subcommand = service.slice('git-'.length)
  const args = discovery ? [subcommand, '--stateless-rpc', '--advertise-refs', repositoryPath] : [subcommand, '--stateless-rpc', repositoryPath]
  const child = spawn('git', args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
  const kind = discovery ? 'advertisement' : 'result'
  res.writeHead(200, { 'content-type': `application/x-${service}-${kind}`, 'cache-control': 'no-cache' })
  if (discovery) {
    if (typeof protocol !== 'string' || !protocol.includes('version=2')) {
      const header = `# service=${service}\n`
      res.write(`${(header.length + 4).toString(16).padStart(4, '0')}${header}0000`)
    }
    child.stdin.end()
  } else if (req.headers['content-encoding'] === 'gzip') {
    req.pipe(createGunzip()).pipe(child.stdin)
  } else {
    req.pipe(child.stdin)
  }
  child.stdout.pipe(res)
}
