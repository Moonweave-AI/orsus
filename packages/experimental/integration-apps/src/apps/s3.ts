/**
 * S3-compatible object storage app definition (SeaweedFS, Garage, MinIO, S3) using path-style URLs and AWS SigV4.
 * @module
 */

import { createHash } from 'node:crypto'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppHttp, AppRequest, AppResponse, AuthMethod, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { AwsV4Signer } from 'aws4fetch'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { readTextObjectData, toIsoDate } from '../protocols/dav.ts'

const XML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/gu, (match, dec?: string, hex?: string, named?: string) => {
    if (named !== undefined) return XML_NAMED_ENTITIES[named] ?? match
    const codePoint = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex ?? '', 16)
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return match
    return String.fromCodePoint(codePoint)
  })
}

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  entityDecoder: {
    setExternalEntities: () => undefined,
    addInputEntities: () => undefined,
    reset: () => undefined,
    setXmlVersion: () => undefined,
    decode: decodeXmlEntities,
  },
  isArray: name => name === 'Bucket' || name === 'Contents' || name === 'CommonPrefixes',
})

const S3ErrorXml = z.object({
  Error: z.object({
    Code: z.string().optional(),
  }).optional(),
})

const SIGNED_OUT_CODES = new Set([
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'ExpiredToken',
  'InvalidToken',
  'InvalidClientTokenId',
  'InvalidSecurity',
  'IncompleteSignature',
  'InvalidSignatureException',
  'MissingSecurityHeader',
  'AuthFailure',
])

const BucketEntry = z.object({
  Name: z.string(),
  CreationDate: z.string().optional(),
})

const ListBucketsXml = z.object({
  ListAllMyBucketsResult: z.object({
    Owner: z.union([
      z.literal(''),
      z.object({
        ID: z.string().optional(),
        DisplayName: z.string().optional(),
      }),
    ]).optional(),
    Buckets: z.union([
      z.literal(''),
      z.object({
        Bucket: z.array(BucketEntry).default([]),
      }),
    ]).optional(),
  }),
})

const ObjectEntry = z.object({
  Key: z.string(),
  LastModified: z.string().optional(),
  ETag: z.string().optional(),
  Size: z.string().optional(),
  StorageClass: z.string().optional(),
})

const PrefixEntry = z.object({
  Prefix: z.string(),
})

const ListObjectsV2Xml = z.object({
  ListBucketResult: z.object({
    Name: z.string().optional(),
    IsTruncated: z.string().optional(),
    NextContinuationToken: z.string().optional(),
    Contents: z.array(ObjectEntry).default([]),
    CommonPrefixes: z.array(PrefixEntry).default([]),
  }),
})

function parseXml<T>(schema: z.ZodType<T>, xml: string, status: number): T {
  let parsed: unknown
  try {
    parsed = xmlParser.parse(xml)
  } catch (error: unknown) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer', status })
  }
  const checked = schema.safeParse(parsed)
  if (!checked.success) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: checked.error, problem: 'bad-answer', status })
  }
  return checked.data
}

function s3ErrorCode(xml: string): string | undefined {
  if (xml.trim() === '') return undefined
  let parsed: unknown
  try {
    parsed = xmlParser.parse(xml)
  } catch (_parseError: unknown) {
    // Non-XML 403 bodies fall through to `forbidden`.
    return undefined
  }
  const checked = S3ErrorXml.safeParse(parsed)
  return checked.success ? checked.data.Error?.Code : undefined
}

async function sendS3(http: AppHttp, request: AppRequest): Promise<AppResponse> {
  const accept = request.accept?.includes(403) === true ? request.accept : [...(request.accept ?? []), 403]
  const response = await http.send({ ...request, accept })
  if (response.status !== 403 || request.accept?.includes(403) === true) return response
  const code = s3ErrorCode(response.text())
  if (code !== undefined && SIGNED_OUT_CODES.has(code)) {
    throw new IntegrationError('The sign-in is no longer valid (status 403)', 'INTEGRATION_FAILED', { problem: 'signed-out', status: 403 })
  }
  throw new IntegrationError('The account has no permission for this (status 403)', 'INTEGRATION_FAILED', { problem: 'forbidden', status: 403 })
}

const bucketName = z.string().regex(/^[a-zA-Z0-9._-]{1,63}$/u).describe('Bucket name')
const objectKey = z.string().min(1).describe('Object key inside the bucket')

const s3Auth: AuthMethod = {
  id: 'keys',
  label: { en: 'Access keys', zh: '访问密钥' },
  kind: 'fields',
  fields: [
    { key: 'accessKeyId', label: { en: 'Access key ID', zh: '访问密钥 ID' }, kind: 'text' },
    { key: 'secretAccessKey', label: { en: 'Secret access key', zh: '访问密钥' }, kind: 'secret' },
    { key: 'region', label: { en: 'Region', zh: '区域' }, kind: 'text', placeholder: 'us-east-1', required: false },
  ],
  help: {
    en: 'Create an S3 access key pair on your storage server (such as SeaweedFS or Garage) and enter the Access Key ID, Secret Access Key, and region.',
    zh: '在存储服务器（如 SeaweedFS 或 Garage）上创建 S3 访问密钥对，并填写访问密钥 ID、访问密钥和区域。',
  },
  async authorize(request, values) {
    const payloadHash = createHash('sha256').update(request.body ?? '').digest('hex')
    const headers: Record<string, string> = { ...request.headers, 'x-amz-content-sha256': payloadHash }
    const signer = new AwsV4Signer({
      method: request.method,
      url: request.url,
      headers,
      accessKeyId: values['accessKeyId'] ?? '',
      secretAccessKey: values['secretAccessKey'] ?? '',
      service: 's3',
      region: (values['region'] ?? '').trim() || 'us-east-1',
    })
    const signed = await signer.sign()
    const signedHeaders: Record<string, string> = {}
    signed.headers.forEach((value, name) => { signedHeaders[name.toLowerCase()] = value })
    return { ...request, url: signed.url.toString(), headers: signedHeaders }
  },
}

const s3Operations: readonly OperationDefinition[] = [
  operation({
    id: 'buckets.list',
    title: { en: 'List buckets', zh: '列出存储桶' },
    description: 'List buckets accessible to the account. Returns each bucket name and creation timestamp.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const response = await sendS3(http, { path: '', headers: { accept: 'application/xml' } })
      const parsed = parseXml(ListBucketsXml, response.text(), response.status)
      const buckets = typeof parsed.ListAllMyBucketsResult.Buckets === 'object' ? parsed.ListAllMyBucketsResult.Buckets.Bucket : []
      return {
        more: buckets.length > maxItems,
        data: buckets.slice(0, maxItems).map(bucket => ({
          name: bucket.Name,
          ...bucket.CreationDate === undefined ? {} : { created: bucket.CreationDate },
        })),
      }
    },
  }),
  operation({
    id: 'objects.list',
    title: { en: 'List objects', zh: '列出对象' },
    description: 'List objects in one bucket using ListObjectsV2, with optional prefix and delimiter. Returns keys, sizes, modified dates, and prefixes.',
    effect: 'read',
    input: z.strictObject({
      bucket: bucketName,
      prefix: z.string().optional().describe('Only keys starting with this prefix'),
      delimiter: z.string().optional().describe('Folder separator such as / to group common prefixes'),
    }),
    async run({ http, maxItems }, input) {
      const objects: Array<Record<string, string | number>> = []
      const prefixes: string[] = []
      let continuationToken: string | undefined
      let more = false
      for (;;) {
        const response = await sendS3(http, {
          path: '{bucket}',
          params: { bucket: input.bucket },
          query: {
            'list-type': 2,
            prefix: input.prefix,
            delimiter: input.delimiter,
            'max-keys': Math.min(1000, maxItems),
            'continuation-token': continuationToken,
          },
          headers: { accept: 'application/xml' },
        })
        const result = parseXml(ListObjectsV2Xml, response.text(), response.status).ListBucketResult
        for (const item of result.Contents) {
          const size = item.Size !== undefined && /^\d+$/u.test(item.Size) ? Number(item.Size) : undefined
          objects.push({
            key: item.Key,
            ...size === undefined ? {} : { size },
            ...item.LastModified === undefined ? {} : { modified: item.LastModified },
            ...item.ETag === undefined ? {} : { etag: item.ETag },
          })
        }
        for (const entry of result.CommonPrefixes) {
          if (!prefixes.includes(entry.Prefix)) prefixes.push(entry.Prefix)
        }
        const truncated = result.IsTruncated === 'true' && result.NextContinuationToken !== undefined && result.NextContinuationToken !== ''
        if (objects.length >= maxItems) {
          more = truncated || objects.length > maxItems
          break
        }
        if (!truncated || (result.Contents.length === 0 && result.CommonPrefixes.length === 0)) break
        continuationToken = result.NextContinuationToken
      }
      return {
        more,
        data: {
          bucket: input.bucket,
          objects: objects.slice(0, maxItems),
          ...prefixes.length === 0 ? {} : { prefixes },
        },
      }
    },
  }),
  operation({
    id: 'objects.info',
    title: { en: 'Inspect an object', zh: '查看对象信息' },
    description: 'Read metadata of one S3 object using HEAD without downloading its body. Returns size, content type, modified date, and etag.',
    effect: 'read',
    input: z.strictObject({ bucket: bucketName, key: objectKey }),
    async run({ http }, input) {
      const response = await sendS3(http, {
        method: 'HEAD',
        path: '{bucket}/{+key}',
        params: { bucket: input.bucket, key: input.key },
        headers: { accept: '*/*' },
      })
      const lengthHeader = response.headers['content-length']
      const size = lengthHeader !== undefined && /^\d+$/u.test(lengthHeader) ? Number(lengthHeader) : undefined
      const modified = toIsoDate(response.headers['last-modified'])
      const contentType = response.headers['content-type']
      const etag = response.headers['etag']
      return {
        data: {
          bucket: input.bucket,
          key: input.key,
          ...size === undefined ? {} : { size },
          ...contentType === undefined ? {} : { contentType },
          ...modified === undefined ? {} : { modified },
          ...etag === undefined ? {} : { etag },
        },
      }
    },
  }),
  operation({
    id: 'objects.read',
    title: { en: 'Read text object', zh: '读取文本对象' },
    description: 'Download one text object from an S3 bucket and return its clipped UTF-8 text along with size, content type, and metadata.',
    effect: 'read',
    input: z.strictObject({ bucket: bucketName, key: objectKey }),
    async run({ http }, input) {
      const response = await sendS3(http, {
        method: 'GET',
        path: '{bucket}/{+key}',
        params: { bucket: input.bucket, key: input.key },
        headers: { accept: '*/*' },
      })
      return {
        data: {
          bucket: input.bucket,
          key: input.key,
          ...readTextObjectData(response),
        },
      }
    },
  }),
  operation({
    id: 'objects.write',
    title: { en: 'Write text object', zh: '写入文本对象' },
    description: 'Upload or overwrite a text object in an S3 bucket. Returns the bucket, key, byte size, and etag.',
    effect: 'write',
    input: z.strictObject({
      bucket: bucketName,
      key: objectKey,
      content: z.string().describe('Full UTF-8 text content to store'),
      contentType: z.string().min(1).default('text/plain; charset=utf-8').describe('MIME type of the object'),
    }),
    preview: input => `Write object ${input.bucket}/${input.key} (${input.contentType})\n\n${input.content}`,
    async run({ http }, input) {
      const response = await sendS3(http, {
        method: 'PUT',
        path: '{bucket}/{+key}',
        params: { bucket: input.bucket, key: input.key },
        headers: { accept: '*/*' },
        body: { type: input.contentType, data: input.content },
      })
      const etag = response.headers['etag']
      return {
        data: {
          bucket: input.bucket,
          key: input.key,
          size: Buffer.byteLength(input.content, 'utf8'),
          ...etag === undefined ? {} : { etag },
        },
      }
    },
  }),
  operation({
    id: 'objects.delete',
    title: { en: 'Delete an object', zh: '删除对象' },
    description: 'Permanently delete an object from an S3 bucket.',
    effect: 'delete',
    input: z.strictObject({ bucket: bucketName, key: objectKey }),
    preview: input => `Delete object ${input.bucket}/${input.key}`,
    async run({ http }, input) {
      await sendS3(http, {
        method: 'DELETE',
        path: '{bucket}/{+key}',
        params: { bucket: input.bucket, key: input.key },
        headers: { accept: '*/*' },
      })
      return { data: { bucket: input.bucket, key: input.key, deleted: true } }
    },
  }),
]

const s3Presentation: AppPresentation = {
  accent: '#569a31',
  views: [
    {
      id: 'buckets',
      title: { en: 'Buckets', zh: '存储桶' },
      operation: 'buckets.list',
      input: {},
      empty: { en: 'No buckets yet', zh: '暂无存储桶' },
    },
  ],
  results: {
    'buckets.list': { kind: 'items', title: 'name', at: 'created' },
    'objects.list': { kind: 'files', rows: 'objects', name: 'key', size: 'size', at: 'modified' },
    'objects.info': {
      kind: 'table',
      columns: [
        { field: 'bucket', label: { en: 'Bucket', zh: '存储桶' } },
        { field: 'key', label: { en: 'Key', zh: '对象键' } },
        { field: 'size', label: { en: 'Size', zh: '大小' } },
        { field: 'contentType', label: { en: 'Type', zh: '类型' } },
        { field: 'modified', label: { en: 'Modified', zh: '修改时间' } },
      ],
    },
    'objects.read': { kind: 'document', title: 'key', text: 'text', format: 'plain' },
  },
  drafts: {
    'objects.write': { kind: 'entry', place: 'bucket', title: 'key', text: 'content', details: ['contentType'] },
  },
  scope: {
    title: { en: 'Buckets', zh: '存储桶' },
    operation: 'buckets.list',
    input: {},
    value: 'name',
    parameter: 'bucket',
  },
}

/** The S3-compatible storage app. */
export const s3 = defineApp({
  id: 's3',
  name: 'S3 Storage',
  summary: { en: 'Buckets and objects on S3-compatible storage such as SeaweedFS or Garage', zh: 'SeaweedFS、Garage 等 S3 兼容存储中的存储桶与对象' },
  family: 'files',
  cost: 'free',
  mark: 'amazons3',
  server: { kind: 'self-hosted', placeholder: 'https://s3.example.com' },
  auth: [s3Auth],
  operations: s3Operations,
  presentation: s3Presentation,
  examples: [
    { en: 'Inspect the latest files under logs/ in the backups bucket and summarize errors', zh: '查看 backups 存储桶 logs/ 下的最新文件并汇总错误' },
    { en: 'Compare object sizes and dates under snapshots/ in the archive bucket', zh: '对比 archive 存储桶中 snapshots/ 下各对象的大小和时间' },
    { en: 'Write today’s status summary to reports/2026-12-24.json in the archive bucket', zh: '把今日状态摘要写入 archive 存储桶的 reports/2026-12-24.json' },
  ],
  tested: 'VersityGW 1.12.0',
  async check({ connection, http }) {
    const response = await sendS3(http, { path: '', headers: { accept: 'application/xml' } })
    const parsed = parseXml(ListBucketsXml, response.text(), response.status).ListAllMyBucketsResult
    const buckets = typeof parsed.Buckets === 'object' ? parsed.Buckets.Bucket : []
    const ownerInfo = typeof parsed.Owner === 'object' ? parsed.Owner : undefined
    const owner = ownerInfo?.DisplayName?.trim() || ownerInfo?.ID?.trim() || new URL(connection.baseUrl).host
    return {
      account: owner,
      detail: { en: `${buckets.length} buckets`, zh: `${buckets.length} 个存储桶` },
    }
  },
})
