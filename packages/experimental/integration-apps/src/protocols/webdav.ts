/**
 * Shared WebDAV (RFC 4918) helpers and operations used by generic WebDAV and Nextcloud.
 * @module
 */

import type { AppScope, DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { requestUrl } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, AppRequest, CheckResult, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { readTextObjectData, toIsoDate, trimSlashes } from './dav.ts'

/** Path and params resolving a relative WebDAV path to a server request target. */
export interface WebdavTarget {
  /** Path template relative to the connection's base URL. */
  readonly path: string
  /** Placeholder values for `path`. */
  readonly params?: Readonly<Record<string, string | number>>
}

/** Resolves a relative file or folder path (empty for root) for one WebDAV app. */
export type WebdavResolver = (context: AppContext, relativePath: string) => WebdavTarget

/** One file or folder returned by a WebDAV `PROPFIND`. */
export interface WebdavItem {
  /** Path relative to the connection's WebDAV root. */
  readonly path: string
  /** Last segment of the path. */
  readonly name: string
  /** Whether the entry is a folder or a file. */
  readonly kind: 'file' | 'folder'
  /** Size in bytes when the server reports it. */
  readonly size?: number
  /** MIME media type when reported. */
  readonly contentType?: string
  /** Last modified time as an ISO 8601 string when reported. */
  readonly modified?: string
  /** Entity tag when reported. */
  readonly etag?: string
}

const PROPFIND_BODY = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<d:propfind xmlns:d="DAV:">',
  '  <d:prop>',
  '    <d:resourcetype/>',
  '    <d:getcontentlength/>',
  '    <d:getcontenttype/>',
  '    <d:getlastmodified/>',
  '    <d:getetag/>',
  '  </d:prop>',
  '</d:propfind>',
].join('\n')

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: name => name === 'response' || name === 'propstat',
})

const PropSchema = z.object({
  resourcetype: z.unknown().optional(),
  getcontentlength: z.string().optional(),
  getcontenttype: z.string().optional(),
  getlastmodified: z.string().optional(),
  getetag: z.string().optional(),
})

const PropstatSchema = z.object({
  status: z.string().optional(),
  prop: PropSchema.optional(),
})

const ResponseSchema = z.object({
  href: z.string(),
  propstat: z.array(PropstatSchema).default([]),
})

const MultistatusSchema = z.object({
  multistatus: z.object({
    response: z.array(ResponseSchema).default([]),
  }),
})

function decodePathname(pathname: string): string {
  return pathname.split('/').map((segment) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      return segment
    }
  }).join('/')
}

function isCollection(resourcetype: unknown): boolean {
  return typeof resourcetype === 'object' && resourcetype !== null && 'collection' in resourcetype
}

function selectProp(propstats: readonly z.infer<typeof PropstatSchema>[]): z.infer<typeof PropSchema> | undefined {
  const ok = propstats.find(item => item.status === undefined || /\b200\b/u.test(item.status))
  return (ok ?? propstats[0])?.prop
}

function stripRoot(entryPathname: string, rootPathname: string): string {
  const normEntry = decodePathname(entryPathname).replace(/\/+$/u, '')
  const normRoot = decodePathname(rootPathname).replace(/\/+$/u, '')
  if (normEntry === normRoot) return ''
  const prefix = normRoot === '' ? '/' : `${normRoot}/`
  const relative = normEntry.startsWith(prefix) ? normEntry.slice(prefix.length) : normEntry.replace(/^\/+/u, '')
  return trimSlashes(relative)
}

/**
 * Parse a WebDAV `207 Multi-Status` XML body into compact item records.
 * @param xml - raw XML body from the server.
 * @param status - HTTP status code for error reporting.
 * @param baseUrl - connection base URL for resolving relative hrefs.
 * @param rootPathname - pathname of the WebDAV root to strip from item paths.
 * @returns parsed items in server order.
 * @throws IntegrationError `INTEGRATION_BAD_ANSWER` when the body is not a valid WebDAV multistatus response.
 */
export function parseMultistatus(xml: string, status: number, baseUrl: string, rootPathname: string): readonly WebdavItem[] {
  let parsed: unknown
  try {
    parsed = xmlParser.parse(xml)
  } catch (error: unknown) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer', status })
  }
  const checked = MultistatusSchema.safeParse(parsed)
  if (!checked.success) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: checked.error, problem: 'bad-answer', status })
  }
  const items: WebdavItem[] = []
  for (const entry of checked.data.multistatus.response) {
    const prop = selectProp(entry.propstat)
    const hrefPath = URL.canParse(entry.href, `${baseUrl}/`) ? new URL(entry.href, `${baseUrl}/`).pathname : entry.href
    const path = stripRoot(hrefPath, rootPathname)
    const name = path === '' ? '' : (path.split('/').at(-1) ?? '')
    const kind: 'file' | 'folder' = isCollection(prop?.resourcetype) || entry.href.endsWith('/') ? 'folder' : 'file'
    const size = prop?.getcontentlength !== undefined && /^\d+$/u.test(prop.getcontentlength) ? Number(prop.getcontentlength) : undefined
    const contentType = prop?.getcontenttype !== undefined && prop.getcontenttype !== '' ? prop.getcontenttype : undefined
    const modified = toIsoDate(prop?.getlastmodified)
    const etag = prop?.getetag !== undefined && prop.getetag !== '' ? prop.getetag : undefined
    items.push({
      path,
      name,
      kind,
      ...size === undefined ? {} : { size },
      ...contentType === undefined ? {} : { contentType },
      ...modified === undefined ? {} : { modified },
      ...etag === undefined ? {} : { etag },
    })
  }
  return items
}

function assertSafePath(raw: string): string {
  const clean = trimSlashes(raw)
  if (clean !== '' && clean.split('/').some(part => part === '.' || part === '..')) {
    throw new IntegrationError('A valid relative file or folder path is required', 'INTEGRATION_INVALID_INPUT')
  }
  return clean
}

function withinFolder(folder: string | undefined, rawPath: string): string {
  const base = folder === undefined ? '' : assertSafePath(folder)
  const rel = assertSafePath(rawPath)
  if (base === '') return rel
  if (rel === '' || rel === base || rel.startsWith(`${base}/`)) return rel === '' ? base : rel
  return `${base}/${rel}`
}

function requireWithinFolder(folder: string | undefined, rawPath: string): string {
  const rel = assertSafePath(rawPath)
  if (rel === '') throw new IntegrationError('A file or folder path is required', 'INTEGRATION_INVALID_INPUT')
  return withinFolder(folder, rel)
}

function propfindRequest(target: WebdavTarget, depth: '0' | '1'): AppRequest {
  return {
    method: 'PROPFIND',
    path: target.path,
    ...target.params === undefined ? {} : { params: target.params },
    headers: { depth, accept: 'application/xml, text/xml' },
    body: { type: 'application/xml; charset=utf-8', data: PROPFIND_BODY },
  }
}

const optionalFolder = z.string().min(1).optional().describe('Optional folder scope; relative paths resolve inside this folder')
const optionalPath = z.string().default('').describe('Folder path relative to the root; empty lists the root folder')
const requiredPath = z.string().min(1).describe('File or folder path relative to the root')

function toRow(item: WebdavItem): Record<string, string | number> {
  return {
    path: item.path,
    name: item.name,
    kind: item.kind,
    ...item.size === undefined ? {} : { size: item.size },
    ...item.contentType === undefined ? {} : { contentType: item.contentType },
    ...item.modified === undefined ? {} : { modified: item.modified },
    ...item.etag === undefined ? {} : { etag: item.etag },
  }
}

/**
 * Check a WebDAV server with a root `PROPFIND` (`Depth: 0`).
 * @param context - connection and requests.
 * @param resolve - builds the root WebDAV target.
 * @returns the server host or `Server` header as account name.
 */
export async function webdavCheck(context: AppContext, resolve: WebdavResolver): Promise<CheckResult> {
  const root = resolve(context, '')
  const rootPathname = new URL(requestUrl(context.connection.baseUrl, root)).pathname
  const response = await context.http.send(propfindRequest(root, '0'))
  parseMultistatus(response.text(), response.status, context.connection.baseUrl, rootPathname)
  const server = response.headers['server']?.trim()
  const host = new URL(context.connection.baseUrl).host
  return { account: server !== undefined && server !== '' ? server : host }
}

/** Shared result views for the standard WebDAV read operations. */
export const webdavResults: Readonly<Record<string, ResultView>> = {
  'folders.list': { kind: 'files', name: 'name', folder: 'path', at: 'modified' },
  'files.list': { kind: 'files', name: 'name', folder: 'path', size: 'size', at: 'modified' },
  'files.info': {
    kind: 'table',
    columns: [
      { field: 'name', label: { en: 'Name', zh: '名称' } },
      { field: 'path', label: { en: 'Path', zh: '路径' } },
      { field: 'kind', label: { en: 'Kind', zh: '类型' } },
      { field: 'size', label: { en: 'Size', zh: '大小' } },
      { field: 'modified', label: { en: 'Modified', zh: '修改时间' } },
    ],
  },
  'files.read': { kind: 'document', title: 'path', text: 'text', format: 'plain' },
}

/** Shared draft views for WebDAV file and folder creation operations. */
export const webdavDrafts: Readonly<Record<string, DraftView>> = {
  'files.write': { kind: 'entry', place: 'folder', title: 'path', text: 'content', details: ['contentType'] },
  'folders.create': { kind: 'entry', place: 'folder', title: 'path' },
}

/** Shared folder scope limiting WebDAV operations by top-level or chosen folder path. */
export const webdavScope: AppScope = {
  title: { en: 'Folders', zh: '文件夹' },
  operation: 'folders.list',
  input: {},
  value: 'path',
  label: 'name',
  parameter: 'folder',
}

/**
 * Build standard RFC 4918 WebDAV file and folder operations for one resolver.
 * @param resolve - maps a relative path to a WebDAV request target.
 * @returns operations for listing, inspecting, reading, writing, creating folders, moving, and deleting.
 */
export function webdavOperations(resolve: WebdavResolver): readonly OperationDefinition[] {
  async function listChildren(context: AppContext, folder: string | undefined, rawPath: string): Promise<readonly WebdavItem[]> {
    const clean = withinFolder(folder, rawPath)
    const rootPathname = new URL(requestUrl(context.connection.baseUrl, resolve(context, ''))).pathname
    const response = await context.http.send(propfindRequest(resolve(context, clean), '1'))
    const all = parseMultistatus(response.text(), response.status, context.connection.baseUrl, rootPathname)
    return all.filter(item => item.path !== clean)
  }

  return [
    operation({
      id: 'folders.list',
      title: { en: 'List folders', zh: '列出子文件夹' },
      description: 'List folders inside a WebDAV folder (the root folder when omitted). Returns each folder path, name, and last modified date.',
      effect: 'read',
      input: z.strictObject({ folder: optionalFolder, path: optionalPath }),
      async run(context, input) {
        const folders = (await listChildren(context, input.folder, input.path)).filter(item => item.kind === 'folder')
        return { more: folders.length > context.maxItems, data: folders.slice(0, context.maxItems).map(toRow) }
      },
    }),
    operation({
      id: 'files.list',
      title: { en: 'List folder', zh: '列出文件夹' },
      description: 'List files and folders inside a WebDAV folder. Returns path, name, kind, size, content type, and last modified date.',
      effect: 'read',
      input: z.strictObject({ folder: optionalFolder, path: optionalPath }),
      async run(context, input) {
        const children = await listChildren(context, input.folder, input.path)
        return { more: children.length > context.maxItems, data: children.slice(0, context.maxItems).map(toRow) }
      },
    }),
    operation({
      id: 'files.info',
      title: { en: 'Inspect file or folder', zh: '查看文件信息' },
      description: 'Read metadata for one WebDAV file or folder without downloading its body. Returns path, kind, size, content type, etag, and modified date.',
      effect: 'read',
      input: z.strictObject({ folder: optionalFolder, path: requiredPath }),
      async run(context, input) {
        const clean = requireWithinFolder(input.folder, input.path)
        const rootPathname = new URL(requestUrl(context.connection.baseUrl, resolve(context, ''))).pathname
        const response = await context.http.send(propfindRequest(resolve(context, clean), '0'))
        const items = parseMultistatus(response.text(), response.status, context.connection.baseUrl, rootPathname)
        const item = items[0]
        if (item === undefined) {
          throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
        }
        return { data: toRow(item) }
      },
    }),
    operation({
      id: 'files.read',
      title: { en: 'Read text file', zh: '读取文本文件' },
      description: 'Download one text file from WebDAV and return its clipped UTF-8 text along with size, content type, and modified date.',
      effect: 'read',
      input: z.strictObject({ folder: optionalFolder, path: requiredPath }),
      async run(context, input) {
        const clean = requireWithinFolder(input.folder, input.path)
        const target = resolve(context, clean)
        const response = await context.http.send({
          method: 'GET',
          path: target.path,
          ...target.params === undefined ? {} : { params: target.params },
          headers: { accept: '*/*' },
        })
        return { data: { path: clean, ...readTextObjectData(response) } }
      },
    }),
    operation({
      id: 'files.write',
      title: { en: 'Write text file', zh: '写入文本文件' },
      description: 'Create or replace a text file on the WebDAV server. Returns the path, byte size, and etag if provided.',
      effect: 'write',
      input: z.strictObject({
        folder: optionalFolder,
        path: requiredPath,
        content: z.string().describe('Full UTF-8 text content to write'),
        contentType: z.string().min(1).default('text/plain; charset=utf-8').describe('MIME type of the file'),
      }),
      preview: input => `Write file ${requireWithinFolder(input.folder, input.path)} (${input.contentType})\n\n${input.content}`,
      async run(context, input) {
        const clean = requireWithinFolder(input.folder, input.path)
        const target = resolve(context, clean)
        const response = await context.http.send({
          method: 'PUT',
          path: target.path,
          ...target.params === undefined ? {} : { params: target.params },
          headers: { accept: '*/*' },
          body: { type: input.contentType, data: input.content },
        })
        const etag = response.headers['etag']
        return {
          data: {
            path: clean,
            size: Buffer.byteLength(input.content, 'utf8'),
            ...etag === undefined ? {} : { etag },
          },
        }
      },
    }),
    operation({
      id: 'folders.create',
      title: { en: 'Create folder', zh: '新建文件夹' },
      description: 'Create a new folder on the WebDAV server using MKCOL. Returns the created folder path.',
      effect: 'write',
      input: z.strictObject({ folder: optionalFolder, path: requiredPath }),
      preview: input => `Create folder ${requireWithinFolder(input.folder, input.path)}`,
      async run(context, input) {
        const clean = requireWithinFolder(input.folder, input.path)
        const target = resolve(context, clean)
        await context.http.send({
          method: 'MKCOL',
          path: target.path,
          ...target.params === undefined ? {} : { params: target.params },
          headers: { accept: '*/*' },
        })
        return { data: { path: clean, created: true } }
      },
    }),
    operation({
      id: 'files.move',
      title: { en: 'Move or rename', zh: '移动或重命名' },
      description: 'Move or rename a file or folder on the WebDAV server. Fails if the target exists unless overwrite is true.',
      effect: 'write',
      input: z.strictObject({
        folder: optionalFolder,
        from: requiredPath.describe('Current path of the file or folder'),
        to: requiredPath.describe('New path of the file or folder'),
        overwrite: z.boolean().default(false).describe('Replace an existing destination when true'),
      }),
      preview: input => `Move ${requireWithinFolder(input.folder, input.from)} to ${requireWithinFolder(input.folder, input.to)}${input.overwrite ? ' (overwrite existing)' : ''}`,
      async run(context, input) {
        const from = requireWithinFolder(input.folder, input.from)
        const to = requireWithinFolder(input.folder, input.to)
        const source = resolve(context, from)
        const destination = requestUrl(context.connection.baseUrl, resolve(context, to))
        await context.http.send({
          method: 'MOVE',
          path: source.path,
          ...source.params === undefined ? {} : { params: source.params },
          headers: { destination, overwrite: input.overwrite ? 'T' : 'F', accept: '*/*' },
        })
        return { data: { from, to } }
      },
    }),
    operation({
      id: 'files.delete',
      title: { en: 'Delete file or folder', zh: '删除文件或文件夹' },
      description: 'Permanently delete a file or folder on the WebDAV server. Deleting a folder removes everything inside it.',
      effect: 'delete',
      input: z.strictObject({ folder: optionalFolder, path: requiredPath }),
      preview: input => `Delete ${requireWithinFolder(input.folder, input.path)}`,
      async run(context, input) {
        const clean = requireWithinFolder(input.folder, input.path)
        const target = resolve(context, clean)
        await context.http.send({
          method: 'DELETE',
          path: target.path,
          ...target.params === undefined ? {} : { params: target.params },
          headers: { accept: '*/*' },
        })
        return { data: { path: clean, deleted: true } }
      },
    }),
  ]
}
