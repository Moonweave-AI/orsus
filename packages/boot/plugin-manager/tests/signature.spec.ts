/** Publisher signature refusal for declared package permissions. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { permissionsSigningPayload, type OrsusPermissionsManifest } from '@moonweaveai/orsus-package-manifest'
import { hasInvalidSignature, importPublisherKeys } from '../src/signature.ts'

const PERMISSIONS: OrsusPermissionsManifest = { effect: 'write', domains: ['api.example'], dataDestinations: [], secrets: false }
const pair = generateKeyPairSync('ed25519')
const publicText = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const keys = importPublisherKeys({ acme: publicText })

function manifest(overrides: { permissions?: unknown; signature?: unknown; name?: string } = {}): object {
  const signed = sign(null, Buffer.from(permissionsSigningPayload('pkg', '1.0.0', PERMISSIONS), 'utf8'), pair.privateKey).toString('base64')
  return {
    name: overrides.name ?? 'pkg', version: '1.0.0',
    dsh: {
      permissions: 'permissions' in overrides ? overrides.permissions : PERMISSIONS,
      permissionsSignature: 'signature' in overrides ? overrides.signature : { publisher: 'acme', algorithm: 'ed25519', value: signed },
    },
  }
}

it('accepts a verified signature', () => {
  expect(hasInvalidSignature(manifest(), keys)).toBe(false)
})

it('refuses a signature that no longer matches the manifest it covers', () => {
  expect(hasInvalidSignature(manifest({ name: 'other' }), keys)).toBe(true)
  expect(hasInvalidSignature(manifest({ permissions: { ...PERMISSIONS, secrets: true } }), keys)).toBe(true)
})

it('refuses a signature or permissions declaration that cannot be read', () => {
  expect(hasInvalidSignature(manifest({ signature: { publisher: 'acme' } }), keys)).toBe(true)
  expect(hasInvalidSignature(manifest({ permissions: { effect: 'root' } }), keys)).toBe(true)
})

it('does not refuse what makes no claim a trusted publisher can reject', () => {
  expect(hasInvalidSignature({ name: 'pkg', version: '1.0.0', dsh: { permissions: PERMISSIONS } }, keys)).toBe(false)
  expect(hasInvalidSignature({ name: 'pkg', version: '1.0.0', dsh: { permissionsSignature: { publisher: 'acme', algorithm: 'ed25519', value: 'AAAA' } } }, keys)).toBe(false)
  expect(hasInvalidSignature({ dsh: {} }, keys)).toBe(false)
  expect(hasInvalidSignature(manifest({ signature: { publisher: 'stranger', algorithm: 'ed25519', value: 'AAAA' } }), keys)).toBe(false)
})

it('names the publisher whose configured key cannot be imported', () => {
  expect(() => importPublisherKeys({ bad: 'AAAA' })).toThrow(/Publisher "bad" has an unusable public key/u)
  const other = generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  expect(() => importPublisherKeys({ dh: other })).toThrow(/not an ed25519 key/u)
})

it('verifies orsus metadata alongside legacy dsh metadata and never lets an empty orsus block mask tampered dsh', () => {
  const signed = sign(null, Buffer.from(permissionsSigningPayload('pkg', '1.0.0', PERMISSIONS), 'utf8'), pair.privateKey).toString('base64')
  const validSig = { publisher: 'acme', algorithm: 'ed25519', value: signed }
  expect(hasInvalidSignature({ name: 'pkg', version: '1.0.0', orsus: { permissions: PERMISSIONS, permissionsSignature: validSig } }, keys)).toBe(false)
  expect(hasInvalidSignature({ name: 'pkg', version: '1.0.0', orsus: { permissions: { ...PERMISSIONS, secrets: true }, permissionsSignature: validSig } }, keys)).toBe(true)
  expect(hasInvalidSignature({ name: 'pkg', version: '1.0.0', orsus: { permissions: { effect: 'root' }, permissionsSignature: validSig } }, keys)).toBe(true)
  expect(hasInvalidSignature({
    name: 'pkg',
    version: '1.0.0',
    orsus: {},
    dsh: { permissions: { ...PERMISSIONS, secrets: true }, permissionsSignature: validSig },
  }, keys)).toBe(true)
  expect(hasInvalidSignature({
    name: 'pkg',
    version: '1.0.0',
    orsus: { permissions: PERMISSIONS, permissionsSignature: validSig },
    dsh: { permissions: { ...PERMISSIONS, secrets: true }, permissionsSignature: validSig },
  }, keys)).toBe(true)
})
