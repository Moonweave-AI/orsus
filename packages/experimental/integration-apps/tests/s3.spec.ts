import { createHash, createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { s3 } from '../src/apps/s3.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const AUTH_VALUES = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'super-secret-key', region: 'eu-west-1' }

const XML_HEADER = { 'content-type': 'application/xml', server: 'VERSITYGW' } as const

function xmlError(status: number, code: string, message: string, method = 'GET'): Answer {
  const body = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`
  return { status, headers: XML_HEADER, body: method === 'HEAD' ? '' : body }
}

const SIGV4_AUTH = new RegExp(
  '^AWS4-HMAC-SHA256 Credential=([^/]+)/(\\d{8})/([^/]+)/s3/aws4_request,\\s*SignedHeaders=([^,]+),\\s*Signature=([0-9a-f]+)$',
  'u',
)

function sigv4Signature(request: Received, secret: string, region: string): string | undefined {
  const auth = request.headers['authorization'] ?? ''
  const match = SIGV4_AUTH.exec(auth)
  if (match === null) return undefined
  const [, , date, , signedHeadersRaw] = match
  const amzDate = request.headers['x-amz-date']
  const payloadHash = request.headers['x-amz-content-sha256']
  if (date === undefined || signedHeadersRaw === undefined || amzDate === undefined || payloadHash === undefined) return undefined
  const encodeRfc3986 = (value: string) => encodeURIComponent(value).replace(/[!'()*]/gu, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  const canonicalUri = request.path.split('/').map(encodeRfc3986).join('/')
  const canonicalQuery = [...request.query.entries()]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .toSorted(([aK, aV], [bK, bV]) => aK === bK ? aV.localeCompare(bV) : aK.localeCompare(bK))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const signedHeaders = signedHeadersRaw.split(';')
  const canonicalHeaders = signedHeaders.map(name => `${name}:${(request.headers[name] ?? '').trim().replace(/\s+/gu, ' ')}\n`).join('')
  const canonicalRequest = `${request.method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeadersRaw}\n${payloadHash}`
  const scope = `${date}/${region}/s3/aws4_request`
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${createHash('sha256').update(canonicalRequest).digest('hex')}`
  const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()
  const kDate = hmac(`AWS4${secret}`, date)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  return createHmac('sha256', kSigning).update(stringToSign).digest('hex')
}

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    const auth = request.headers['authorization'] ?? ''
    const match = SIGV4_AUTH.exec(auth)
    if (match === null || request.headers['x-amz-date'] === undefined) {
      return xmlError(403, 'AccessDenied', 'Access Denied.', request.method)
    }
    const [, accessKey, , region, , providedSignature] = match
    if (accessKey !== AUTH_VALUES.accessKeyId) {
      return xmlError(403, 'InvalidAccessKeyId', 'The AWS Access Key Id you provided does not exist in our records.', request.method)
    }
    if (region !== AUTH_VALUES.region) {
      return xmlError(400, 'AuthorizationHeaderMalformed', `The authorization header is malformed; the region '${region}' is wrong.`, request.method)
    }
    const expectedHash = createHash('sha256').update(request.body).digest('hex')
    const expectedSig = sigv4Signature(request, AUTH_VALUES.secretAccessKey, AUTH_VALUES.region)
    if (request.headers['x-amz-content-sha256'] !== expectedHash || providedSignature !== expectedSig) {
      return xmlError(403, 'SignatureDoesNotMatch', 'The request signature we calculated does not match.', request.method)
    }
    return routes(request)
  }
}

describe('S3 Storage', () => {
  it('exposes valid JSON schemas for every operation', () => {
    for (const op of s3.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('signs requests with AWS SigV4, checks ListBuckets, and classifies S3 403 auth vs forbidden errors', async () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
      '  <Owner><ID>owner-1</ID><DisplayName></DisplayName></Owner>',
      '  <Buckets><Bucket><CreationDate>2026-12-01T00:00:00Z</CreationDate><Name>backups</Name><BucketRegion>eu-west-1</BucketRegion></Bucket></Buckets>',
      '</ListAllMyBucketsResult>',
    ].join('')
    const server = await appServer(product(({ method, path }) => {
      if (method === 'GET' && path === '/') return { headers: XML_HEADER, body: xml }
      if (method === 'GET' && path === '/denied') return xmlError(403, 'AccessDenied', 'Access Denied.')
      if (method === 'GET' && path === '/proxy-denied') return { status: 403, headers: { 'content-type': 'text/plain' }, body: 'Forbidden' }
      return undefined
    }))
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({
      account: 'owner-1',
      detail: { en: '1 buckets', zh: '1 个存储桶' },
    })
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: { ...AUTH_VALUES, accessKeyId: 'WRONG' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 403 })
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: { ...AUTH_VALUES, secretAccessKey: 'bad-secret' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 403 })
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: { ...AUTH_VALUES, region: 'us-east-1' } })))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(s3, 'objects.list', { bucket: 'denied' }, appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })))
      .rejects.toMatchObject({ problem: 'forbidden', status: 403 })
    await expect(run(s3, 'objects.list', { bucket: 'proxy-denied' }, appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })))
      .rejects.toMatchObject({ problem: 'forbidden', status: 403 })
    const wrongKeyContext = appContext(s3, { baseUrl: server.url, values: { ...AUTH_VALUES, accessKeyId: 'WRONG' } })
    await expect(run(s3, 'objects.info', { bucket: 'backups', key: 'a.txt' }, wrongKeyContext))
      .rejects.toMatchObject({ problem: 'forbidden', status: 403 })
  })

  it('uses Owner DisplayName when present, falls back to server host when Owner is empty, and handles 401 proxies', async () => {
    const emptyOwnerXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Owner/><Buckets/></ListAllMyBucketsResult>',
    ].join('')
    const namedOwnerXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
      '<Owner><ID>owner-1</ID><DisplayName>garage-node</DisplayName></Owner>',
      '<Buckets><Bucket><Name>a</Name></Bucket><Bucket><Name>b</Name></Bucket></Buckets>',
      '</ListAllMyBucketsResult>',
    ].join('')
    let mode: 'empty' | 'named' = 'empty'
    const server = await appServer(({ headers }) => (
      headers['authorization']?.includes('AKIAEXAMPLE')
        ? { headers: XML_HEADER, body: mode === 'empty' ? emptyOwnerXml : namedOwnerXml }
        : { status: 401, headers: XML_HEADER, body: '<Error><Code>InvalidAccessKeyId</Code></Error>' }
    ))
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({
      account: new URL(server.url).host,
      detail: { en: '0 buckets', zh: '0 个存储桶' },
    })
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: { ...AUTH_VALUES, accessKeyId: 'WRONG' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    mode = 'named'
    await expect(s3.check(appContext(s3, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({
      account: 'garage-node',
      detail: { en: '2 buckets', zh: '2 个存储桶' },
    })
    await expect(run(s3, 'buckets.list', {}, appContext(s3, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 1 }))).resolves.toEqual({
      more: true,
      data: [{ name: 'a' }],
    })
  })

  it('lists objects across two ListObjectsV2 continuation pages, decodes XML numeric entities, and reports more', async () => {
    const server = await appServer(product(({ method, path, query }) => {
      if (method !== 'GET' || path !== '/backups' || query.get('list-type') !== '2') return undefined
      if (!query.has('continuation-token')) {
        return {
          headers: XML_HEADER,
          body: [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
            '<Name>backups</Name><IsTruncated>true</IsTruncated><NextContinuationToken>logs/2&#39;s.txt</NextContinuationToken>',
            '<Contents><Key>logs/1.txt</Key><Size>10</Size><LastModified>2026-12-24T08:00:00Z</LastModified><ETag>&#34;e1&#34;</ETag></Contents>',
            '<Contents><Key>logs/2&#39;s.txt</Key><Size>20</Size><LastModified>2026-12-24T09:00:00Z</LastModified><ETag>&#34;e2&#34;</ETag></Contents>',
            '<CommonPrefixes><Prefix>logs/archive/</Prefix></CommonPrefixes>',
            '</ListBucketResult>',
          ].join(''),
        }
      }
      if (query.get('continuation-token') !== "logs/2's.txt") return xmlError(400, 'InvalidArgument', 'Unexpected token')
      return {
        headers: XML_HEADER,
        body: [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
          '<Name>backups</Name><IsTruncated>false</IsTruncated>',
          '<Contents><Key>logs/3&#34;q.txt</Key><Size>30</Size><LastModified>2026-12-24T10:00:00Z</LastModified><ETag>&#34;e3&#34;</ETag></Contents>',
          '<Contents><Key>logs/4.txt</Key><Size>40</Size><LastModified>2026-12-24T11:00:00Z</LastModified><ETag>&#34;e4&#34;</ETag></Contents>',
          '</ListBucketResult>',
        ].join(''),
      }
    }))
    const context = appContext(s3, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 3 })
    const result = await run(s3, 'objects.list', { bucket: 'backups', prefix: 'logs/', delimiter: '/' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toEqual({
      bucket: 'backups',
      objects: [
        { key: 'logs/1.txt', size: 10, modified: '2026-12-24T08:00:00Z', etag: '"e1"' },
        { key: "logs/2's.txt", size: 20, modified: '2026-12-24T09:00:00Z', etag: '"e2"' },
        { key: 'logs/3"q.txt', size: 30, modified: '2026-12-24T10:00:00Z', etag: '"e3"' },
      ],
      prefixes: ['logs/archive/'],
    })
    expect(server.received.map(req => [req.query.get('list-type'), req.query.get('prefix'), req.query.get('continuation-token')]))
      .toEqual([['2', 'logs/', null], ['2', 'logs/', "logs/2's.txt"]])
  })

  it('runs buckets.list, objects.info, objects.read, and reports 404', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'GET' && path === '/') {
        return { body: '<ListAllMyBucketsResult><Buckets><Bucket><Name>archive</Name><CreationDate>2026-12-01T00:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>' }
      }
      if (method === 'HEAD' && path === '/archive/reports/daily.txt') {
        return { status: 200, headers: { 'content-length': '11', 'content-type': 'text/plain', 'last-modified': 'Thu, 24 Dec 2026 11:00:00 GMT', etag: '"abc"' } }
      }
      if (method === 'GET' && path === '/archive/reports/daily.txt') {
        return { status: 200, headers: { 'content-type': 'text/plain', 'last-modified': 'Thu, 24 Dec 2026 11:00:00 GMT', etag: '"abc"' }, body: 'All healthy' }
      }
      return xmlError(404, 'NoSuchKey', 'The specified key does not exist.', method)
    }))
    const context = appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(s3, 'buckets.list', {}, context)).resolves.toMatchObject({ more: false, data: [{ name: 'archive' }] })
    await expect(run(s3, 'objects.info', { bucket: 'archive', key: 'reports/daily.txt' }, context)).resolves.toMatchObject({
      data: { bucket: 'archive', key: 'reports/daily.txt', size: 11, contentType: 'text/plain', modified: '2026-12-24T11:00:00.000Z', etag: '"abc"' },
    })
    await expect(run(s3, 'objects.read', { bucket: 'archive', key: 'reports/daily.txt' }, context)).resolves.toMatchObject({
      data: { bucket: 'archive', key: 'reports/daily.txt', size: 11, text: 'All healthy' },
    })
    await expect(run(s3, 'objects.read', { bucket: 'archive', key: 'reports/missing.txt' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(s3, 'objects.info', { bucket: 'archive', key: 'reports/missing.txt' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('writes and deletes objects using path-style URLs with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'PUT' && path === '/archive/reports/daily.json') return { status: 200, headers: { etag: '"put-1"' } }
      if (method === 'DELETE' && path === '/archive/reports/daily.json') return { status: 204 }
      return undefined
    }))
    const context = appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })

    const written = await run(s3, 'objects.write', { bucket: 'archive', key: 'reports/daily.json', content: '{"ok":true}', contentType: 'application/json' }, context)
    expect(written.preview).toBe('Write object archive/reports/daily.json (application/json)\n\n{"ok":true}')
    expect(written.data).toEqual({ bucket: 'archive', key: 'reports/daily.json', size: 11, etag: '"put-1"' })

    const deleted = await run(s3, 'objects.delete', { bucket: 'archive', key: 'reports/daily.json' }, context)
    expect(deleted.preview).toBe('Delete object archive/reports/daily.json')
    expect(deleted.data).toEqual({ bucket: 'archive', key: 'reports/daily.json', deleted: true })

    expect(server.received.map(req => [req.method, req.path, req.headers['content-type'] ?? null, req.body.toString()])).toEqual([
      ['PUT', '/archive/reports/daily.json', 'application/json', '{"ok":true}'],
      ['DELETE', '/archive/reports/daily.json', null, ''],
    ])
  })

  it('rejects malformed or unexpected XML with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(() => ({ status: 200, body: '<UnexpectedRoot/>' })))
    const context = appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(s3, 'buckets.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, result fields, drafts, and bucket scope against S3 XML answers', async () => {
    const server = await appServer(product(({ method, path, query }) => {
      if (method === 'GET' && path === '/') {
        return {
          body: '<ListAllMyBucketsResult><Buckets><Bucket><Name>archive</Name><CreationDate>2026-12-01T00:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>',
        }
      }
      if (method === 'GET' && path === '/archive' && query.get('list-type') === '2') {
        return {
          body: [
            '<ListBucketResult><Name>archive</Name><IsTruncated>false</IsTruncated>',
            '<Contents><Key>reports/daily.txt</Key><Size>11</Size><LastModified>2026-12-24T11:00:00.000Z</LastModified></Contents>',
            '</ListBucketResult>',
          ].join(''),
        }
      }
      if (method === 'HEAD' && path === '/archive/reports/daily.txt') {
        return {
          status: 200,
          headers: { 'content-length': '11', 'content-type': 'text/plain', 'last-modified': 'Thu, 24 Dec 2026 11:00:00 GMT' },
        }
      }
      if (method === 'GET' && path === '/archive/reports/daily.txt') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'All healthy' }
      }
      return undefined
    }))
    const context = appContext(s3, { baseUrl: server.url, values: AUTH_VALUES })
    const presentation = s3.presentation
    expect(presentation?.accent).toBe('#569a31')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(s3, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const fieldsOf = (view: ResultView): readonly string[] => {
      if (view.kind === 'items') return [view.title, ...(view.at === undefined ? [] : [view.at])]
      if (view.kind === 'files') return [view.name, ...(view.size === undefined ? [] : [view.size]), ...(view.at === undefined ? [] : [view.at])]
      if (view.kind === 'table') return (view.columns ?? []).map(col => col.field)
      if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
      return []
    }
    const sampleInputs: Readonly<Record<string, unknown>> = {
      'buckets.list': {},
      'objects.list': { bucket: 'archive' },
      'objects.info': { bucket: 'archive', key: 'reports/daily.txt' },
      'objects.read': { bucket: 'archive', key: 'reports/daily.txt' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(s3, opId, sampleInputs[opId], context)
      const list = 'rows' in view && view.rows !== undefined ? (out.data as Record<string, unknown>)[view.rows] : out.data
      const row = (Array.isArray(list) ? list[0] : out.data) as Record<string, unknown>
      for (const field of fieldsOf(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    const draftOf = (draft: DraftView): readonly string[] => (
      draft.kind === 'entry'
        ? [
          draft.title,
          ...(draft.place === undefined ? [] : [draft.place]),
          ...(draft.text === undefined ? [] : [draft.text]),
          ...(draft.details ?? []),
        ]
        : []
    )
    expect(Object.keys(presentation.drafts ?? {})).toEqual(['objects.write'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = s3.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftOf(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'buckets.list', value: 'name', parameter: 'bucket' })
    if (presentation.scope !== undefined) {
      const choices = await run(s3, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ name: 'archive' }])
    }
  })
})
