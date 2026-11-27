/** SAML metadata loading and verification of the browser profile fields required for Space sign-in. */

import { isLoopbackHost } from '@moonweaveai/dsh-host-webserver'

const metadataNamespace = 'urn:oasis:names:tc:SAML:2.0:metadata'
const protocolNamespace = 'urn:oasis:names:tc:SAML:2.0:protocol'
const assertionNamespace = 'urn:oasis:names:tc:SAML:2.0:assertion'
const signatureNamespace = 'http://www.w3.org/2000/09/xmldsig#'
const redirectBinding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect'
const bearerConfirmation = 'urn:oasis:names:tc:SAML:2.0:cm:bearer'
const successStatus = 'urn:oasis:names:tc:SAML:2.0:status:Success'
const metadataMaxBytes = 512 * 1024

/** Whether a URL host belongs to the local development loopback namespace.
 * @param host - canonical URL hostname.
 * @returns true for reserved localhost names or loopback IP literals.
 */
export function isSamlLoopback(host: string): boolean {
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  return address === 'localhost' || address.endsWith('.localhost') || isLoopbackHost(address)
}

/** Validate a configured SAML URL before loading metadata or redirecting a browser.
 * @param value - the configured URL or metadata login endpoint.
 * @param loopback - permit plain HTTP on a loopback host for local development.
 * @returns the parsed URL.
 */
export function trustedSamlUrl(value: string, loopback: boolean): URL {
  const url = new URL(value)
  if (url.username || url.password || url.href.includes('#') || (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && loopback && isSamlLoopback(url.hostname)))) {
    throw new Error('SAML URLs require HTTPS or a loopback HTTP development deployment')
  }
  return url
}

/** Create a service provider isolated to one login's generated AuthnRequest ID.
 * @param input - the saved metadata URL, configured identity and request lifetime.
 * @param signal - metadata fetch deadline and plugin lifetime.
 * @returns the service provider and its verified assertion intake.
 */
export async function createSamlProvider(input: {
  readonly metadataUrl: string
  readonly callbackUrl: string
  readonly issuer: string
  readonly requestId: string
  readonly lifetimeMs: number
  readonly allowLoopback: boolean
}, signal: AbortSignal): Promise<{
  authorize(state: string): Promise<string>
  readonly verify: (response: string) => Promise<string>
}> {
  const metadataUrl = trustedSamlUrl(input.metadataUrl, input.allowLoopback)
  const response = await fetch(metadataUrl, { redirect: 'error', signal, headers: { accept: 'application/samlmetadata+xml, application/xml, text/xml' } })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`SAML metadata returned HTTP ${response.status}`)
  }
  const metadata = await readMetadata(response)
  const [{ X509Certificate }, { SAML, ValidateInResponseTo }, { DOMParser }] = await Promise.all([
    import('node:crypto'), import('@node-saml/node-saml'), import('@xmldom/xmldom'),
  ])
  const parse = rootParser(DOMParser)
  const entity = parse(metadata, metadataNamespace, 'EntityDescriptor')
  const descriptor = only(children(entity, metadataNamespace, 'IDPSSODescriptor').filter(value =>
    (value.getAttribute('protocolSupportEnumeration') ?? '').split(/\s+/).includes(protocolNamespace)))
  const idpIssuer = entity.getAttribute('entityID')
  if (descriptor === undefined || !idpIssuer || ['true', '1'].includes(descriptor.getAttribute('WantAuthnRequestsSigned') ?? '')) {
    throw new Error('SAML metadata must describe one SAML 2.0 identity provider accepting unsigned requests')
  }
  const location = children(descriptor, metadataNamespace, 'SingleSignOnService').find(value =>
    value.getAttribute('Binding') === redirectBinding)?.getAttribute('Location')
  if (!location) throw new Error('SAML metadata requires a Redirect sign-in endpoint')
  const certs = children(descriptor, metadataNamespace, 'KeyDescriptor')
    .filter(key => key.getAttribute('use') !== 'encryption')
    .flatMap(key => children(key, signatureNamespace, 'KeyInfo'))
    .flatMap(info => children(info, signatureNamespace, 'X509Data'))
    .flatMap(data => children(data, signatureNamespace, 'X509Certificate'))
    .map(cert => new X509Certificate(Buffer.from(textOf(cert).replace(/\s/g, ''), 'base64')).toString())
  if (certs.length === 0) throw new Error('SAML metadata requires a signing certificate')
  const saml = new SAML({
    idpCert: certs,
    idpIssuer,
    entryPoint: trustedSamlUrl(location, input.allowLoopback).href,
    callbackUrl: input.callbackUrl,
    issuer: input.issuer,
    audience: input.issuer,
    identifierFormat: null,
    disableRequestedAuthnContext: true,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: input.lifetimeMs,
    maxAssertionAgeMs: input.lifetimeMs,
    generateUniqueId: () => input.requestId,
  })
  return {
    authorize: state => saml.getAuthorizeUrlAsync(state, undefined, {}),
    async verify(samlResponse) {
      assertResponseTarget(parse, samlResponse, input.callbackUrl)
      const result = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse })
      const profile = result.profile
      const assertionXml = profile?.getAssertionXml?.()
      if (result.loggedOut || profile?.inResponseTo !== input.requestId || assertionXml === undefined) {
        throw new Error('SAML response does not authenticate this request')
      }
      return assertVerifiedSubject(parse, assertionXml, input.requestId, input.callbackUrl)
    },
  }
}

async function readMetadata(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('SAML metadata response is empty')
  const chunks: Uint8Array[] = []
  let bytes = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.byteLength
    if (bytes > metadataMaxBytes) {
      await reader.cancel()
      throw new Error('SAML metadata exceeds its size limit')
    }
    chunks.push(chunk.value)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
}

// The XML comes from the identity provider and xmldom returns null where the DOM declarations do not.
function textOf(node: { readonly textContent: string | null }): string {
  return node.textContent ?? ''
}

type ParseRoot = (xml: string, namespace: string, name: string) => Element

function rootParser(DOMParser: typeof import('@xmldom/xmldom').DOMParser): ParseRoot {
  const fail = (): never => { throw new Error('Invalid SAML XML') }
  return (xml, namespace, name) => {
    const doc: { readonly doctype: unknown; readonly documentElement: Element | null }
      = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(xml, 'text/xml')
    const root = doc.documentElement
    if (doc.doctype || root?.namespaceURI !== namespace || root.localName !== name) return fail()
    return root
  }
}

function children(parent: Element, namespace: string, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS(namespace, name)).filter(node => node.parentNode === parent)
}

function only<T>(values: readonly T[]): T | undefined {
  return values.length === 1 ? values[0] : undefined
}

function assertResponseTarget(parse: ParseRoot, response: string, callback: string): void {
  const root = parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(response, 'base64')), protocolNamespace, 'Response')
  const status = only(children(root, protocolNamespace, 'Status'))
  const code = status === undefined ? undefined : only(children(status, protocolNamespace, 'StatusCode'))
  // Node-SAML 5 logs destination discrepancies. Reject them here and still require its signed-response validation.
  if (root.getAttribute('Destination') !== callback || code?.getAttribute('Value') !== successStatus) {
    throw new Error('SAML response requires the configured destination and successful status')
  }
}

function assertVerifiedSubject(parse: ParseRoot, xml: string, requestId: string, callback: string): string {
  const assertion = parse(xml, assertionNamespace, 'Assertion')
  const subject = only(children(assertion, assertionNamespace, 'Subject'))
  const name = subject === undefined ? undefined : only(children(subject, assertionNamespace, 'NameID'))
  const subjectId = name?.textContent
  if (!subject || !subjectId || subjectId.length > 1024 || subjectId !== subjectId.trim() || subjectId.includes('\0')) {
    throw new Error('SAML assertion requires one stable subject identifier')
  }
  const now = Date.now()
  const bound = children(subject, assertionNamespace, 'SubjectConfirmation').some((confirmation) => {
    const data = only(children(confirmation, assertionNamespace, 'SubjectConfirmationData'))
    return confirmation.getAttribute('Method') === bearerConfirmation && data !== undefined
      && data.getAttribute('Recipient') === callback && data.getAttribute('InResponseTo') === requestId
      && !data.hasAttribute('NotBefore') && Date.parse(data.getAttribute('NotOnOrAfter') ?? '') > now
  })
  if (!bound || children(assertion, assertionNamespace, 'AuthnStatement').length === 0) {
    throw new Error('SAML assertion requires an authentication statement and current bearer confirmation for this request')
  }
  return subjectId
}
