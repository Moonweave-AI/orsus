/** Isolated loopback identity provider with a fresh signing key for real SAML browser tests. */

import { randomUUID, X509Certificate } from 'node:crypto'
import { createServer } from 'node:http'
import { inflateRawSync } from 'node:zlib'
import { DOMParser } from '@xmldom/xmldom'
import { generate } from 'selfsigned'
import { SignedXml } from 'xml-crypto'
import { isSamlLoopback } from '../../src/saml-trust.ts'

const protocolNamespace = 'urn:oasis:names:tc:SAML:2.0:protocol'
const assertionNamespace = 'urn:oasis:names:tc:SAML:2.0:assertion'
const signatureNamespace = 'http://www.w3.org/2000/09/xmldsig#'
const enveloped = `${signatureNamespace}enveloped-signature`
const exclusive = 'http://www.w3.org/2001/10/xml-exc-c14n#'
const sha256 = 'http://www.w3.org/2001/04/xmlenc#sha256'
const rsaSha256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'

/** Local identity provider valid only for this test instance. */
export interface SamlTestIdp {
  /** Per-run signing trust document. */
  readonly metadataUrl: string
  /** Number of browser confirmations already received. */
  readonly approvals: number
  /** Stop requests and discard the ephemeral test signing key.
   * @returns when the listener has closed.
   */
  close(): Promise<void>
}

/** Start a local SAML 2.0 IdP that completes an SP-initiated browser sign-in through a form POST.
 * @param options - fixture subject and optional audience, destination or recipient requested by a denial test.
 * @returns the disposable IdP bound to an OS-assigned loopback port.
 */
export async function launchSamlIdp(options: {
  readonly subject?: string
  readonly audience?: string
  readonly destination?: string
  readonly recipient?: string
} = {}): Promise<SamlTestIdp> {
  const { cert, private: privateKey } = generate([{ name: 'commonName', value: 'Isolated Space sign-in test' }], {
    keySize: 2048, days: 1, algorithm: 'sha256',
  })
  const base64Cert = new X509Certificate(cert).raw.toString('base64')
  let approvals = 0
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    if (url.pathname === '/metadata') {
      response.writeHead(200, { 'content-type': 'application/samlmetadata+xml' }).end(
        `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${origin}/metadata">
          <IDPSSODescriptor protocolSupportEnumeration="${protocolNamespace}">
            <KeyDescriptor use="signing"><KeyInfo xmlns="${signatureNamespace}"><X509Data><X509Certificate>${base64Cert}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
            <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${origin}/sign-in"/>
          </IDPSSODescriptor>
        </EntityDescriptor>`,
      )
      return
    }
    if (url.pathname === '/sign-in' && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><html lang="en">
        <title>Space test identity provider</title><h1>Space test identity provider</h1>
        <form method="post" action="${escapeHtml(url.href)}">
          <button>Sign in at test identity provider</button>
        </form></html>`)
      return
    }
    if (url.pathname !== '/sign-in' || request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    try {
      const encoded = url.searchParams.get('SAMLRequest')
      const relayState = url.searchParams.get('RelayState')
      if (encoded === null || relayState === null) throw new Error('Fixture requires an AuthnRequest and RelayState')
      const xml = inflateRawSync(Buffer.from(encoded, 'base64'), { maxOutputLength: 32 * 1024 }).toString('utf8')
      const doc = new DOMParser().parseFromString(xml, 'text/xml')
      const authnRequest = doc.documentElement
      const requestId = authnRequest?.getAttribute('ID')
      const callback = authnRequest?.getAttribute('AssertionConsumerServiceURL')
      const issuer = authnRequest?.getElementsByTagNameNS(assertionNamespace, 'Issuer').item(0)?.textContent
      if (!callback || !issuer || !requestId || authnRequest?.namespaceURI !== protocolNamespace
        || authnRequest.localName !== 'AuthnRequest' || authnRequest.getAttribute('Destination') !== `${origin}/sign-in`
        || !isSamlLoopback(new URL(callback).hostname)) throw new Error('Invalid loopback test AuthnRequest')
      const now = Date.now()
      const issued = new Date(now).toISOString()
      const expires = new Date(now + 120_000).toISOString()
      const assertionId = `_${randomUUID()}`
      const assertion = `<saml:Assertion xmlns:saml="${assertionNamespace}" ID="${assertionId}" Version="2.0" IssueInstant="${issued}">
        <saml:Issuer>${origin}/metadata</saml:Issuer>
        <saml:Subject><saml:NameID>${escapeHtml(options.subject ?? 'saml-test-member')}</saml:NameID>
          <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
            <saml:SubjectConfirmationData InResponseTo="${escapeHtml(requestId)}" Recipient="${escapeHtml(options.recipient ?? callback)}" NotOnOrAfter="${expires}"/>
          </saml:SubjectConfirmation>
        </saml:Subject>
        <saml:Conditions NotBefore="${issued}" NotOnOrAfter="${expires}"><saml:AudienceRestriction><saml:Audience>${escapeHtml(options.audience ?? issuer)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>
        <saml:AuthnStatement AuthnInstant="${issued}" SessionIndex="${assertionId}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>
      </saml:Assertion>`
      const responseId = `_${randomUUID()}`
      const document = `<samlp:Response xmlns:samlp="${protocolNamespace}" xmlns:saml="${assertionNamespace}" ID="${responseId}" Version="2.0" IssueInstant="${issued}" Destination="${escapeHtml(options.destination ?? callback)}" InResponseTo="${escapeHtml(requestId)}">
        <saml:Issuer>${origin}/metadata</saml:Issuer>
        <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
        ${sign(assertion, assertionId, privateKey)}
      </samlp:Response>`
      const samlResponse = Buffer.from(sign(document, responseId, privateKey)).toString('base64')
      approvals += 1
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        .end(`<!doctype html><html lang="en"><title>Returning to Cantilune</title>
          <form method="post" action="${escapeHtml(callback)}">
            <input type="hidden" name="RelayState" value="${escapeHtml(relayState)}">
            <input type="hidden" name="SAMLResponse" value="${samlResponse}">
            <button>Return to Cantilune</button>
          </form><script>document.forms[0].submit()</script></html>`)
    } catch (error: unknown) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        .end(error instanceof Error ? error.message : 'Invalid SAML fixture request')
    } finally {
      request.resume()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('SAML test IdP has no loopback HTTP port')
  const origin = `http://127.0.0.1:${address.port}`
  return {
    metadataUrl: `${origin}/metadata`,
    get approvals() { return approvals },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => { if (error === undefined) resolve(); else reject(error) })
      })
    },
  }
}

function sign(xml: string, id: string, privateKey: string): string {
  const signer = new SignedXml({ privateKey, signatureAlgorithm: rsaSha256, canonicalizationAlgorithm: exclusive })
  const root = `/*[@ID='${id}']`
  signer.addReference({ xpath: root, transforms: [enveloped, exclusive], digestAlgorithm: sha256 })
  signer.computeSignature(xml, { location: { reference: `${root}/*[local-name()='Issuer']`, action: 'after' } })
  return signer.getSignedXml()
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
