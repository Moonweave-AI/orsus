import {
  createCipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  sign,
  type KeyObject,
} from 'node:crypto'
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterEach } from 'vitest'
import type { PrincipalSeed } from '../src/index.ts'
import type { ChannelAdapter } from '../src/index.ts'
import {
  fakePlatformApi,
  fakeCredentials,
  harness,
  listen,
  recordingLogger,
  type FakePlatformApi,
  type Listening,
  type ServiceHarness,
} from './support.ts'

/** Test-only key material. Every value is derived from a label here, so no real credential is ever stored. */
export function seedOf(label: string): Buffer {
  return createHash('sha256').update(`channels-test-seed:${label}`).digest()
}

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/** An ed25519 key pair derived from a seed, with the public key in the raw hex form platforms publish. */
export function ed25519Pair(seed: Buffer): { privateKey: KeyObject; publicKeyHex: string } {
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return { privateKey, publicKeyHex: spki.subarray(spki.byteLength - 32).toString('hex') }
}

/** Sign a text with ed25519 and return lowercase hex. */
export function signHex(privateKey: KeyObject, text: string): string {
  return sign(null, Buffer.from(text), privateKey).toString('hex')
}

/** The QQ derivation written out independently of the source: the secret repeated to 32 bytes is the seed. */
export function qqSeedOf(secret: string): Buffer {
  let repeated = secret
  while (repeated.length < 32) repeated += repeated
  return Buffer.from(repeated.slice(0, 32))
}

/** Hex HMAC-SHA256. */
export function hmacHex(secret: string, text: string): string {
  return createHmac('sha256', secret).update(text).digest('hex')
}

/** A 43-character EncodingAESKey whose decoded key is derived from a label. */
export function encodingAesKeyOf(label: string): string {
  return seedOf(label).toString('base64').slice(0, 43)
}

/** Encrypt a WeCom callback message the way the platform does. */
export function encryptWecom(encodingAesKey: string, message: string, receiveId: string): string {
  const key = Buffer.from(`${encodingAesKey}=`, 'base64')
  const body = Buffer.from(message)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.byteLength)
  const plain = Buffer.concat([Buffer.alloc(16, 7), length, body, Buffer.from(receiveId)])
  const pad = 32 - (plain.byteLength % 32)
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64')
}

/** The WeCom `msg_signature`: SHA-1 over the sorted Token, timestamp, nonce, and encrypted text. */
export function wecomSignature(token: string, timestamp: string, nonce: string, encrypted: string): string {
  return createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex')
}

export type WebhookHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>

export interface PlatformFixture {
  h: ServiceHarness
  api: FakePlatformApi
  server: Listening
  credentials: ReturnType<typeof fakeCredentials>
  logger: ReturnType<typeof recordingLogger>
  /** Epoch seconds of the fake clock. */
  nowSeconds: number
  /** Request the webhook URL, optionally with a query string such as `?a=1` appended. */
  fetch(init: RequestInit, query?: string): Promise<{ status: number; text: string; headers: Headers }>
}

export interface PlatformSetup {
  adapter: ChannelAdapter
  handler: WebhookHandler
  principals: readonly PrincipalSeed[]
}

export interface PlatformBuild {
  h: ServiceHarness
  api: FakePlatformApi
  credentials: ReturnType<typeof fakeCredentials>
  logger: ReturnType<typeof recordingLogger>
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Register one teardown step that runs after the test, last in first out. */
export function onCleanup(cleanup: () => Promise<void>): void {
  cleanups.push(cleanup)
}

/**
 * Compose the service, a fake platform API, and one served webhook handler for a test. The setup callback builds the
 * adapter and handler over the harness, the fake API, the credential map, and the logger.
 */
export async function platformFixture(
  credentialValues: Record<string, string>,
  path: string,
  setup: (build: PlatformBuild) => PlatformSetup,
): Promise<PlatformFixture> {
  const h = await harness()
  onCleanup(async () => { await h.service.dispose(); await h.ctx.fiber.dispose() })
  const api = await fakePlatformApi()
  onCleanup(() => api.close())
  const credentials = fakeCredentials(credentialValues)
  const logger = recordingLogger()
  const { adapter, handler, principals } = setup({ h, api, credentials, logger })
  h.service.registerAdapter(adapter)
  await h.service.syncPrincipals(adapter.id, principals)
  const server = await listen(handler, path)
  onCleanup(() => server.close())
  return {
    h,
    api,
    server,
    credentials,
    logger,
    nowSeconds: Math.floor(h.clock.now().getTime() / 1000),
    fetch: async (init, query = '') => {
      const response = await fetch(`${server.url}${query}`, init)
      return { status: response.status, text: await response.text(), headers: response.headers }
    },
  }
}

/** POST with header values that may repeat, which `fetch` cannot send as separate header lines. */
export async function postRaw(f: PlatformFixture, headers: Record<string, string | string[]>, body: string): Promise<number> {
  const url = new URL(f.server.url)
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest({ host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers }, (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on('error', reject)
    request.end(body)
  })
}
