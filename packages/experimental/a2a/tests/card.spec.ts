import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { buildAgentCard, canonicalJson, signAgentCard, verifyAgentCard, loadSigner, A2aError } from '../src/index.ts'
import { view, writeKeyFile } from './harness.ts'

describe('canonicalJson', () => {
  it('sorts keys by code unit, drops undefined, and keeps arrays ordered', () => {
    expect(canonicalJson({ b: 1, a: [3, { z: null, y: undefined }], 'é': 'x', B: true })).toBe('{"B":true,"a":[3,{"z":null}],"b":1,"é":"x"}')
    expect(canonicalJson('line\n"quote"')).toBe('"line\\n\\"quote\\""')
    expect(canonicalJson(1e21)).toBe('1e+21')
  })

  it('rejects values JSON cannot carry', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(A2aError)
    expect(() => canonicalJson(() => 1)).toThrow(/JSON data/)
    expect(() => canonicalJson(10n)).toThrow(/JSON data/)
  })
})

describe('buildAgentCard', () => {
  it('describes the resident, its duties as skills, and the bearer scheme, without procedures', () => {
    const card = buildAgentCard(view('ada'), undefined, 'https://agents.example.com/a2a/ada')
    expect(card).toMatchObject({
      name: 'Resident ada',
      description: 'Purpose of ada',
      version: '3',
      supportedInterfaces: [{ url: 'https://agents.example.com/a2a/ada', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
      skills: [{ id: 'triage', name: 'triage', description: 'Standing respond duty with message output.', tags: ['respond'] }],
      securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    })
    expect(card.securitySchemes).toHaveProperty('bearer.httpAuthSecurityScheme.scheme', 'Bearer')
    expect(card.signatures).toBeUndefined()
    expect(buildAgentCard(view('ada'), 'Override', 'https://x.test/a').description).toBe('Override')
  })
})

describe('card signatures', () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const signer = { keyId: 'k1', privateKey: key.privateKey }
  const card = buildAgentCard(view('ada'), undefined, 'https://agents.example.com/a2a/ada')

  it('signs with ES256 and verifies against the public key, as a key object or PEM', () => {
    const signed = signAgentCard(card, signer)
    expect(signed.signatures).toHaveLength(1)
    const header = JSON.parse(Buffer.from(signed.signatures![0]!.protected, 'base64url').toString()) as Record<string, string>
    expect(header).toEqual({ alg: 'ES256', typ: 'JOSE', kid: 'k1' })
    expect(verifyAgentCard(signed, key.publicKey)).toBe(true)
    expect(verifyAgentCard(signed, key.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(true)
  })

  it('does not verify a changed card, another key, a missing signature, or a changed algorithm', () => {
    const signed = signAgentCard(card, signer)
    expect(verifyAgentCard({ ...signed, name: 'Mallory' }, key.publicKey)).toBe(false)
    expect(verifyAgentCard(signed, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey)).toBe(false)
    expect(verifyAgentCard(card, key.publicKey)).toBe(false)
    const none = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
    expect(verifyAgentCard({ ...signed, signatures: [{ ...signed.signatures![0]!, protected: none }] }, key.publicKey)).toBe(false)
    expect(verifyAgentCard({ ...signed, signatures: [{ ...signed.signatures![0]!, protected: '!!!' }] }, key.publicKey)).toBe(false)
    const array = Buffer.from('7').toString('base64url')
    expect(verifyAgentCard({ ...signed, signatures: [{ ...signed.signatures![0]!, protected: array }] }, key.publicKey)).toBe(false)
  })

  it('signs a card the same way regardless of property order', () => {
    const reordered = Object.fromEntries(Object.entries(card).reverse()) as typeof card
    expect(verifyAgentCard(signAgentCard(reordered, signer), key.publicKey)).toBe(true)
  })
})

describe('loadSigner', () => {
  it('loads a P-256 key file', async () => {
    const file = writeKeyFile()
    const signer = await loadSigner({ keyId: 'k', privateKeyFile: file.path })
    expect(signer.keyId).toBe('k')
    expect(createPrivateKey(readFileSync(file.path)).asymmetricKeyType).toBe('ec')
  })

  it('fails loudly on a missing file, a non-key file, and the wrong curve', async () => {
    await expect(loadSigner({ keyId: 'k', privateKeyFile: '/definitely/not/here.pem' })).rejects.toMatchObject({ code: 'config-invalid' })
    await expect(loadSigner({ keyId: 'k', privateKeyFile: new URL(import.meta.url).pathname })).rejects.toThrow(/does not hold a PEM private key/)
    await expect(loadSigner({ keyId: 'k', privateKeyFile: writeKeyFile('secp384r1').path })).rejects.toThrow(/P-256/)
  })

  it('rejects a key that is not elliptic-curve', async () => {
    const { privateKey } = generateKeyPairSync('ed25519')
    const path = `${mkdtempSync(`${tmpdir()}/a2a-ed-`)}/ed.pem`
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    await expect(loadSigner({ keyId: 'k', privateKeyFile: path })).rejects.toThrow(/P-256/)
  })
})
