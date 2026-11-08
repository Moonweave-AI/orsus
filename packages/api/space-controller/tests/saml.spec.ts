import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonical, certificatePem, trustPem, verifySaml } from '../src/saml.ts'

function signedResponse(nameId: string, mutate?: (xml: { assertion: string
  info: string
  signature: string }) => { assertion: string
  info: string
  signature: string }): { xml: string
  publicKey: string } {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const assertion = canonical(`<Assertion ID="a1"><NameID>${nameId}</NameID></Assertion>`)
  const digest = createHash('sha256').update(assertion).digest('base64')
  const info = canonical(`<SignedInfo><Reference URI="#a1"><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`)
  const signature = sign('RSA-SHA256', Buffer.from(info), keys.privateKey).toString('base64')
  const next = mutate === undefined ? { assertion, info, signature } : mutate({ assertion, info, signature })
  const xml = `<Response>${next.info}<Signature><SignatureValue>${next.signature}</SignatureValue></Signature>${next.assertion}</Response>`
  return { xml, publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }
}

describe('SAML signature verification', () => {
  it('accepts a response signed with the metadata key', () => {
    const { xml, publicKey } = signedResponse('ada')
    expect(verifySaml(xml, publicKey)).toEqual({ nameId: 'ada' })
  })

  it('refuses an unsigned response, a bad digest, a bad signature, and a missing name', () => {
    expect(() => verifySaml('<Response><NameID>ada</NameID></Response>', 'key')).toThrow(/must be signed/)
    expect(() => verifySaml('<Response><Signature><SignatureValue></SignatureValue></Signature></Response>', 'key')).toThrow(/empty/)
    expect(() => verifySaml('<Response><Signature><SignatureValue>YQ==</SignatureValue></Signature><SignedInfo></SignedInfo></Response>', 'key')).toThrow(/reference is missing/)
    const digest = signedResponse('ada', ({ assertion, info, signature }) => ({
      assertion: assertion.replace('ada', 'eve'), info, signature,
    }))
    expect(() => verifySaml(digest.xml, digest.publicKey)).toThrow(/digest/)
    const forged = signedResponse('ada', ({ assertion, info }) => ({
      assertion, info, signature: Buffer.from('nope').toString('base64'),
    }))
    expect(() => verifySaml(forged.xml, forged.publicKey)).toThrow(/does not verify/)
    const unnamed = signedResponse('ada').xml.replace('<NameID>ada</NameID>', '')
    const key = signedResponse('ada').publicKey
    expect(() => verifySaml(unnamed, key)).toThrow(/NameID|digest|does not verify/)
    expect(() => verifySaml('<Response><Signature><SignatureValue>YQ==</SignatureValue></Signature><SignedInfo><Reference URI="#missing"><DigestValue>YQ==</DigestValue></Reference></SignedInfo></Response>', key)).toThrow(/assertion|digest/)
    expect(() => certificatePem('<EntityDescriptor></EntityDescriptor>')).toThrow(/certificate/)
    expect(certificatePem('<EntityDescriptor><X509Certificate>YWI=</X509Certificate></EntityDescriptor>')).toContain('BEGIN CERTIFICATE')
    expect(trustPem('<EntityDescriptor><X509Certificate>YWI=</X509Certificate></EntityDescriptor>')).toContain('BEGIN CERTIFICATE')
    expect(trustPem('<EntityDescriptor>-----BEGIN PUBLIC KEY-----\nYWI=\n-----END PUBLIC KEY-----</EntityDescriptor>')).toContain('BEGIN PUBLIC KEY')
    expect(() => trustPem('<EntityDescriptor></EntityDescriptor>')).toThrow(/certificate/)
    expect(() => verifySaml(signedResponse('ada').xml, 'not a key')).toThrow(/could not be read/)
  })

  it('refuses a response whose signed info is missing', () => {
    const assertion = canonical('<Assertion ID="a1"><NameID>ada</NameID></Assertion>')
    const digest = createHash('sha256').update(assertion).digest('base64')
    const xml = `<Response><Signature><SignatureValue>YQ==</SignatureValue></Signature><Reference URI="#a1"><DigestValue>${digest}</DigestValue></Reference>${assertion}</Response>`
    expect(() => verifySaml(xml, 'not a key')).toThrow(/SignedInfo/)
  })
})
