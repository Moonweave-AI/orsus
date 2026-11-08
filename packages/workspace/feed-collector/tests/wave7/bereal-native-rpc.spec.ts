/** Current protobuf fields, native gRPC framing, and actual installed-proxy HTTP/2 transport. */
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createSecureServer } from 'node:http2'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import protobuf from 'protobufjs'
import { expect, it } from 'vitest'
import { BeRealNativeRpc, type BeRealNativeRpcRequest } from '../../src/platform-batches/wave7/bereal-native-rpc.ts'
import { nativeIdentity, nativeLogin, nativeToken } from './bereal-native-fixture.ts'

it('sends the exact current identity gate phone proof fields and retains an ongoing verification result', async () => {
  const requests: BeRealNativeRpcRequest[] = []
  const rpc = new BeRealNativeRpc(1024, async (request) => { requests.push(request); return nativeIdentity(true) })
  await expect(rpc.identity('+33123456789', 'actual-phone-proof-fixture', {}, AbortSignal.timeout(1000)))
    .resolves.toEqual({ hasVerificationOngoing: true, selfieVerificationId: '' })
  const request = requests[0]
  if (!request) throw new Error('Missing identity gate request')
  expect(request.method).toBe('/public.auth.v2.IdentityVerificationService/FindIdentityVerificationByPhoneNumber')
  const reader = protobuf.Reader.create(request.body)
  expect([reader.uint32(), reader.string(), reader.uint32(), reader.string(), reader.pos === reader.len])
    .toEqual([10, 'actual-phone-proof-fixture', 18, '+33123456789', true])
})

it('encodes LOGIN phone proof and current refresh fields, preserving verification gates and replacement refresh requirements', async () => {
  const requests: BeRealNativeRpcRequest[] = []
  const replies = [nativeLogin(), nativeLogin('fixture-owner-uid', { verification: true }), nativeToken(), nativeToken('current-access-token-fixture', null)]
  const rpc = new BeRealNativeRpc(1024, async (request) => {
    requests.push(request)
    const reply = replies.shift()
    if (!reply) throw new Error('Missing native reply')
    return reply
  })
  const signal = AbortSignal.timeout(1000)
  expect(await rpc.login('+33123456789', 'actual-phone-proof-fixture', 'persistent-application-id', {}, signal)).toMatchObject({
    userId: 'fixture-owner-uid', hasProfile: true, isVerificationRequired: false, token: { expiresIn: 3600 },
  })
  const reader = protobuf.Reader.create(requests[0]?.body ?? new Uint8Array())
  expect([reader.uint32(), reader.int32(), reader.uint32(), reader.string(), reader.uint32(), reader.string(),
    reader.uint32(), reader.string(), reader.uint32(), reader.string(), reader.pos === reader.len]).toEqual([
    8, 1, 18, '+33123456789', 26, 'actual-phone-proof-fixture', 34, 'persistent-application-id', 42, 'android', true,
  ])
  expect(await rpc.login('+33123456789', 'actual-phone-proof-fixture', 'persistent-application-id', {}, signal)).toMatchObject({ isVerificationRequired: true })
  await expect(rpc.refresh('actual-refresh-token-fixture', 'current-client-secret-fixture', {}, signal)).resolves.toMatchObject({ expiresIn: 3600 })
  const refresh = protobuf.Reader.create(requests[2]?.body ?? new Uint8Array())
  expect([refresh.uint32(), refresh.string(), refresh.uint32(), refresh.string(), refresh.uint32(), refresh.string(),
    refresh.pos === refresh.len]).toEqual([
    10, 'actual-refresh-token-fixture', 18, 'android', 26, 'current-client-secret-fixture', true,
  ])
  await expect(rpc.refresh('actual-refresh-token-fixture', 'current-client-secret-fixture', {}, signal)).rejects.toMatchObject({ code: 'protocol' })
})

it('uses the installed proxy for real TLS HTTP/2 and requires successful bounded unary trailers before returning', async () => {
  const fixture = new URL('../fixtures/bereal-rpc/', import.meta.url)
  const [cert, key] = await Promise.all([readFile(new URL('cert.pem', fixture)), readFile(new URL('key.pem', fixture))])
  const server = createSecureServer({ cert, key })
  const proxy = createServer()
  const tunnels: string[] = []
  const requests: { path: string; type: string; te: string; body: number[] }[] = []
  const sockets = new Set<import('node:net').Socket>()
  proxy.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => { sockets.delete(socket) }) })
  server.on('stream', (stream, headers) => {
    const chunks: Buffer[] = []
    stream.on('error', () => {})
    stream.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    stream.on('end', () => {
      requests.push({ path: String(headers[':path']), type: String(headers['content-type']), te: String(headers.te), body: [...Buffer.concat(chunks)] })
      const mode = headers['x-fixture-mode']
      if (mode === 'cancel') return
      if (mode === 'redirect') { stream.respond({ ':status': 307, location: 'https://foreign.test/receive-private-proof' }); stream.end(); return }
      const payload = mode === 'oversize' ? Buffer.alloc(70) : Buffer.from([8, 1])
      const frame = Buffer.alloc(5 + payload.length)
      frame[0] = mode === 'compressed' ? 1 : 0
      frame.writeUInt32BE(payload.length + (mode === 'length' ? 1 : 0), 1)
      frame.set(payload, 5)
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true })
      stream.on('wantTrailers', () => { stream.sendTrailers(mode === 'missing-status' ? {} : { 'grpc-status': mode === 'denied' ? '7' : '0' }) })
      stream.end(frame)
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture port')
  proxy.on('connect', (request, socket, head) => {
    tunnels.push(request.url ?? '')
    const backend = connect(address.port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) backend.write(head)
      socket.pipe(backend).pipe(socket)
    })
    backend.on('error', () => { socket.destroy() })
    socket.on('error', () => { backend.destroy() })
    socket.on('close', () => { backend.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  const proxyAddress = proxy.address()
  if (!proxyAddress || typeof proxyAddress === 'string') throw new Error('Missing proxy port')
  try {
    const result = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx/esm', fileURLToPath(new URL('carrier.ts', fixture)), `http://127.0.0.1:${proxyAddress.port}`], {
        env: { ...process.env, NODE_EXTRA_CA_CERTS: fileURLToPath(new URL('cert.pem', fixture)), TSX_TSCONFIG_PATH: 'tsconfig.base.json' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''; let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += String(chunk) })
      child.stderr.on('data', (chunk) => { stderr += String(chunk) })
      child.once('error', reject)
      child.once('close', (code) => { if (code === 0) resolve(stdout); else reject(new Error(`Carrier fixture exited ${code}: ${stderr}`)) })
    })
    expect(JSON.parse(result)).toEqual([
      { mode: 'ok', bytes: [8, 1] }, { mode: 'redirect', code: 'protocol' }, { mode: 'denied', code: 'denied' }, { mode: 'missing-status', code: 'protocol' },
      { mode: 'compressed', code: 'protocol' }, { mode: 'length', code: 'protocol' }, { mode: 'oversize', code: 'protocol' },
      { mode: 'cancel', code: 'TimeoutError' },
    ])
    expect(tunnels.length).toBeGreaterThan(0)
    expect(new Set(tunnels)).toEqual(new Set(['ogma-l7.bereal.com:443']))
    expect(requests).toHaveLength(8)
    expect(requests.every(request => request.path === '/public.auth.v2.PhoneVerificationService/IssueTokenByPhoneNumber'
      && request.type === 'application/grpc' && request.te === 'trailers' && request.body.join(',') === '0,0,0,0,2,8,1')).toBe(true)
  } finally {
    for (const socket of sockets) socket.destroy()
    await Promise.all([
      new Promise<void>((resolve) => { proxy.close(() => { resolve() }) }),
      new Promise<void>((resolve) => { server.close(() => { resolve() }) }),
    ])
  }
}, 20_000)
