/**
 * Agent Card construction from a resident, RFC 8785 canonical JSON, and ES256 card signatures.
 * @module @moonweaveai/dsh-experimental-a2a/card
 */

import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { A2aError } from './errors.ts'
import { A2A_PROTOCOL_VERSION, type AgentCard, type AgentCardSignature, type AgentSkill } from './types.ts'

/** Key that signs Agent Cards. */
export interface CardSigner {
  /** `kid` header of every signature. */
  readonly keyId: string
  /** P-256 private key. */
  readonly privateKey: KeyObject
}

/** Name of the one security scheme the card declares: HTTP bearer. */
export const BEARER_SCHEME = 'bearer'

/**
 * Serialize JSON the way RFC 8785 requires: object keys sorted by UTF-16 code units, no whitespace,
 * `undefined` properties omitted.
 * @param value - JSON value.
 * @returns the canonical text.
 * @throws A2aError `invalid-params` when the value contains a non-finite number or a value JSON cannot carry.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new A2aError('invalid-params', 'A canonical JSON number must be finite.')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const members = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    return `{${members.join(',')}}`
  }
  throw new A2aError('invalid-params', 'A canonical JSON value must be JSON data.')
}

/**
 * Build the Agent Card of an exposed resident. Skills are its standing duties; their procedures are not exposed.
 * @param view - the resident as the registry serves it.
 * @param description - card description, or `undefined` to use the charter purpose.
 * @param url - JSON-RPC endpoint of this resident.
 * @returns the unsigned card.
 */
export function buildAgentCard(view: ResidentView, description: string | undefined, url: string): AgentCard {
  const skills: AgentSkill[] = view.charter.duties.map(duty => ({
    id: duty.id,
    name: duty.id,
    description: `Standing ${duty.kind} duty with ${duty.output} output.`,
    tags: [duty.kind],
  }))
  return {
    name: view.name,
    description: description ?? view.charter.purpose,
    supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION }],
    version: String(view.charterRevision),
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      [BEARER_SCHEME]: { httpAuthSecurityScheme: { scheme: 'Bearer', description: 'Bearer token issued by the deployment.' } },
    },
    securityRequirements: [{ schemes: { [BEARER_SCHEME]: { list: [] } } }],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills,
  }
}

/**
 * Sign a card with ES256. The signing input is the base64url protected header, a dot, and the base64url canonical JSON
 * of the card without its `signatures`.
 * @param card - unsigned card.
 * @param signer - signing key.
 * @returns the card with exactly one signature.
 */
export function signAgentCard(card: AgentCard, signer: CardSigner): AgentCard {
  const protectedHeader = base64url(JSON.stringify({ alg: 'ES256', typ: 'JOSE', kid: signer.keyId }))
  const payload = base64url(canonicalJson({ ...card, signatures: undefined }))
  const signature = sign('sha256', Buffer.from(`${protectedHeader}.${payload}`), { key: signer.privateKey, dsaEncoding: 'ieee-p1363' })
  const entry: AgentCardSignature = { protected: protectedHeader, signature: base64url(signature) }
  return { ...card, signatures: [entry] }
}

/**
 * Verify the first signature of a card against a public key.
 * @param card - a card returned by an agent.
 * @param publicKey - P-256 public key in PEM, or a key object.
 * @returns true when the card carries a signature that verifies over its other fields.
 */
export function verifyAgentCard(card: AgentCard, publicKey: KeyObject | string): boolean {
  const entry = card.signatures?.[0]
  if (entry === undefined || protectedAlgorithm(entry.protected) !== 'ES256') return false
  const key = typeof publicKey === 'string' ? createPublicKey(publicKey) : publicKey
  const payload = base64url(canonicalJson({ ...card, signatures: undefined }))
  return verify(
    'sha256',
    Buffer.from(`${entry.protected}.${payload}`),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(entry.signature, 'base64url'),
  )
}

/**
 * Read `alg` from a protected header.
 * @param protectedHeader - base64url JSON.
 * @returns the algorithm, or `undefined` when the header is not a JSON object with one.
 */
function protectedAlgorithm(protectedHeader: string): unknown {
  let header: unknown
  try {
    header = JSON.parse(Buffer.from(protectedHeader, 'base64url').toString('utf8'))
  } catch {
    // JSON.parse rejects a header that is not JSON; such a header names no algorithm, so the signature is unverifiable.
    return undefined
  }
  return typeof header === 'object' && header !== null ? (header as { alg?: unknown }).alg : undefined
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}
