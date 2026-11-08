import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'

/**
 * RSA-SHA256 check of one signed SAML response.
 * Unsigned XML, a digest mismatch, and a signature that does not match the metadata key are refused.
 * @param xml - decoded SAML response.
 * @param publicKeyPem - metadata certificate or public key.
 * @returns the subject name.
 */
export function verifySaml(xml: string, publicKeyPem: string): { nameId: string } {
  if (!/<(?:\w+:)?Signature[\s>]/.test(xml)) throw new Error('SAML responses must be signed')
  const signature = elementText(xml, 'SignatureValue')
  if (signature === '') throw new Error('SAML signature value is empty')
  const digest = elementText(xml, 'DigestValue')
  const reference = xml.match(/URI="#([^"]+)"/)?.[1]
  if (reference === undefined || digest === '') throw new Error('SAML reference is missing')
  const assertion = elementById(xml, reference)
  const unsigned = assertion.replace(/<(?:\w+:)?Signature\b[\s\S]*?<\/(?:\w+:)?Signature>/, '')
  const actual = createHash('sha256').update(canonical(unsigned)).digest('base64')
  if (actual !== digest) throw new Error('SAML digest does not match')
  const signedInfo = outerElement(xml, 'SignedInfo')
  const key = publicKey(publicKeyPem)
  let ok = false
  try {
    ok = verify('RSA-SHA256', Buffer.from(canonical(signedInfo)), key, Buffer.from(signature, 'base64'))
  } catch (error) {
    void error
    ok = false
  }
  if (!ok) throw new Error('SAML signature does not verify')
  const nameId = elementText(xml, 'NameID')
  if (nameId === '') throw new Error('SAML response has no NameID')
  return { nameId }
}

/**
 * Trust material from IdP metadata: an X.509 certificate or a public key.
 * @param metadata - SAML metadata XML.
 * @returns PEM text.
 */
export function trustPem(metadata: string): string {
  const certificate = elementText(metadata, 'X509Certificate').replace(/\s/g, '')
  if (certificate !== '') return `-----BEGIN CERTIFICATE-----\n${certificate}\n-----END CERTIFICATE-----`
  const key = metadata.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/)
  if (key?.[0] !== undefined) return key[0]
  throw new Error('SAML metadata has no certificate')
}

/**
 * Certificate PEM from IdP metadata.
 * @param metadata - SAML metadata XML.
 * @returns a PEM certificate.
 */
export function certificatePem(metadata: string): string {
  const body = elementText(metadata, 'X509Certificate').replace(/\s/g, '')
  if (body === '') throw new Error('SAML metadata has no certificate')
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`
}

/**
 * Normalize whitespace in the reserved SAML verifier input.
 * @param xml - element text.
 * @returns whitespace-normalized XML.
 */
export function canonical(xml: string): string {
  return xml.replace(/>\s+</g, '><').trim()
}

/** @param xml - document. @param name - element local name. @returns trimmed text, or empty. */
function elementText(xml: string, name: string): string {
  const match = xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`))
  return match?.[1]?.trim() ?? ''
}

/** @param xml - document. @param name - element local name. @returns the outer element. */
function outerElement(xml: string, name: string): string {
  const match = xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[\\s\\S]*?</(?:\\w+:)?${name}>`))
  if (match?.[0] === undefined) throw new Error(`SAML ${name} is missing`)
  return match[0]
}

/** @param xml - document. @param id - assertion id. @returns the assertion element. */
function elementById(xml: string, id: string): string {
  const match = xml.match(new RegExp(`<(?:\\w+:)?Assertion\\b[^>]*\\bID="${id}"[\\s\\S]*?</(?:\\w+:)?Assertion>`))
  if (match?.[0] === undefined) throw new Error('SAML assertion is missing')
  return match[0]
}

/** @param pem - certificate or public key PEM. @returns a verification key. */
function publicKey(pem: string): KeyObject {
  try {
    return createPublicKey(pem)
  } catch (error) {
    void error
    throw new Error('SAML certificate could not be read')
  }
}
