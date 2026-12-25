/**
 * Mail over IMAP and SMTP using `imapflow` and `nodemailer`. Both load with the first connection, so the catalogue also
 * starts on a host without the Node modules they need.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { assertServerHost, type HostResolver } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, AppDefinition, AppEvent, AuthValues, CheckResult, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import type { FetchMessageObject, ImapFlow, ImapFlowOptions, SearchObject } from 'imapflow'
import type { SendMailOptions, SMTPTransportOptions } from 'nodemailer'
import { z } from 'zod'
import { localizedAppError } from '../locales.ts'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const SAFE_EMAIL = /^[^\s<>@,;"()[\]\\]+@[^\s<>@,;"()[\]\\]+$/u
const HEADER_FORBIDDEN = /[\r\n\0]/u
const CONNECT_TIMEOUT_MS = 15_000
const SOCKET_TIMEOUT_MS = 30_000
const OPERATION_TIMEOUT_MS = 45_000
const LOGOUT_TIMEOUT_MS = 5_000
const MAX_MESSAGE_BYTES = 4_194_304

/** Optional bounds and resolver overrides for {@link createMailApp}. */
export interface MailAppOptions {
  /** Total deadline for one mail operation in milliseconds; defaults to 45 seconds. */
  readonly operationTimeoutMs?: number
  /** Custom DNS resolver for validating IMAP and SMTP host names in tests. */
  readonly resolveHost?: HostResolver
}

interface MailConfig {
  readonly imapHost: string
  readonly imapPort: number
  readonly smtpHost: string
  readonly smtpPort: number
  readonly user: string
  readonly password: string
  readonly useTls: boolean
}

function isLocalhost(host: string): boolean {
  return LOCAL_HOSTS.has(host.trim().toLowerCase().replace(/\.$/u, ''))
}

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  const trimmed = (raw ?? '').trim()
  if (trimmed === '') return fallback
  if (!/^\d+$/u.test(trimmed)) {
    throw new IntegrationError(`${name} must be a port number between 1 and 65535`, 'INTEGRATION_INVALID_INPUT')
  }
  const port = Number(trimmed)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new IntegrationError(`${name} must be a port number between 1 and 65535`, 'INTEGRATION_INVALID_INPUT')
  }
  return port
}

function parseTlsFlag(raw: string | undefined): boolean {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (normalized === '' || normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') return true
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') return false
  throw new IntegrationError('Use TLS must be true or false', 'INTEGRATION_INVALID_INPUT')
}

async function readConfig(context: AppContext, resolveHost?: HostResolver): Promise<MailConfig> {
  const imapHost = (context.secret('imapHost') ?? '').trim()
  const smtpHost = (context.secret('smtpHost') ?? '').trim()
  await assertServerHost(imapHost, resolveHost)
  await assertServerHost(smtpHost, resolveHost)
  const user = (context.secret('user') ?? '').trim()
  const password = context.secret('password') ?? ''
  if (user === '' || password === '') {
    throw new IntegrationError('Mail requires both user name and app password', 'INTEGRATION_INVALID_INPUT')
  }
  const useTls = parseTlsFlag(context.secret('tls'))
  if (!useTls && (!isLocalhost(imapHost) || !isLocalhost(smtpHost))) {
    throw localizedAppError('error.plainLocalhostOnly', 'INTEGRATION_INVALID_INPUT')
  }
  const imapPort = parsePort(context.secret('imapPort'), useTls ? 993 : 143, 'IMAP port')
  const smtpPort = parsePort(context.secret('smtpPort'), useTls ? 465 : 587, 'SMTP port')
  return { imapHost, imapPort, smtpHost, smtpPort, user, password, useTls }
}

function mailAddress(values: AuthValues): string {
  const host = (values['imapHost'] ?? '').trim()
  const port = (values['imapPort'] ?? '').trim()
  if (host === '') return 'mail'
  return port === '' ? host : `${host}:${port}`
}

function errorField(error: Error, key: string): unknown {
  return Object.hasOwn(error, key) ? Reflect.get(error, key) : undefined
}

function classifyMailError(error: unknown, signal: AbortSignal, uncertain: boolean): IntegrationError {
  if (error instanceof IntegrationError) return error
  if (signal.aborted) {
    return localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED', { uncertain })
  }
  if (error instanceof Error) {
    const code = errorField(error, 'code')
    const responseCode = errorField(error, 'responseCode')
    const responseStatus = errorField(error, 'responseStatus')
    const authenticationFailed = errorField(error, 'authenticationFailed')
    const serverResponseCode = errorField(error, 'serverResponseCode')
    const mailboxMissing = errorField(error, 'mailboxMissing')
    const msg = error.message.toLowerCase()
    if (
      authenticationFailed === true
      || code === 'EAUTH'
      || responseCode === 535
      || serverResponseCode === 'AUTHENTICATIONFAILED'
      || (responseStatus === 'NO' && (msg.includes('auth') || msg.includes('login') || msg.includes('credential')))
    ) {
      return new IntegrationError('The sign-in is no longer valid', 'INTEGRATION_FAILED', { problem: 'signed-out', status: 401 })
    }
    if (
      mailboxMissing === true
      || code === 'NotFound'
      || serverResponseCode === 'TRYCREATE'
      || serverResponseCode === 'NONEXISTENT'
    ) {
      return new IntegrationError('The server does not have this mailbox', 'INTEGRATION_FAILED', { problem: 'not-found', status: 404 })
    }
    if (
      code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'EHOSTUNREACH'
      || code === 'ECONNRESET' || code === 'ESOCKET' || code === 'NoConnection'
    ) {
      return localizedAppError('error.unreachable', 'INTEGRATION_FAILED', { problem: 'unreachable', uncertain })
    }
    if (responseStatus === 'NO' || responseStatus === 'BAD' || typeof responseCode === 'number') {
      return new IntegrationError('The server refused the request', 'INTEGRATION_FAILED', { problem: 'rejected', uncertain })
    }
  }
  return new IntegrationError('The mail server operation failed', 'INTEGRATION_FAILED', { problem: 'unreachable', uncertain })
}

async function withDeadline<T>(
  signal: AbortSignal,
  deadline: AbortSignal,
  uncertain: boolean,
  onCancel: () => void,
  work: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    onCancel()
    throw localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED', { uncertain })
  }
  if (deadline.aborted) {
    onCancel()
    throw localizedAppError('error.unreachable', 'INTEGRATION_FAILED', { problem: 'unreachable', uncertain })
  }
  const combined = AbortSignal.any([signal, deadline])
  const { promise: stopped, reject: rejectStopped } = Promise.withResolvers<never>()
  stopped.catch(() => undefined)
  const onAbort = (): void => {
    onCancel()
    rejectStopped(
      signal.aborted
        ? localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED', { uncertain })
        : localizedAppError('error.unreachable', 'INTEGRATION_FAILED', { problem: 'unreachable', uncertain }),
    )
  }
  combined.addEventListener('abort', onAbort, { once: true })
  const task = work()
  task.catch(() => undefined)
  try {
    return await Promise.race([task, stopped])
  } catch (error: unknown) {
    throw classifyMailError(error, signal, uncertain)
  } finally {
    combined.removeEventListener('abort', onAbort)
  }
}

function buildImapOptions(config: MailConfig): ImapFlowOptions {
  const implicitTls = config.useTls && config.imapPort === 993
  return {
    host: config.imapHost,
    port: config.imapPort,
    secure: implicitTls,
    ...implicitTls ? {} : { doSTARTTLS: config.useTls },
    auth: { user: config.user, pass: config.password },
    logger: false,
    logRaw: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    maxResponseSize: MAX_MESSAGE_BYTES * 2,
    tls: { rejectUnauthorized: true },
  }
}

function buildSmtpOptions(config: MailConfig): SMTPTransportOptions {
  const implicitTls = config.useTls && config.smtpPort === 465
  return {
    host: config.smtpHost,
    port: config.smtpPort,
    secure: implicitTls,
    ...config.useTls ? (implicitTls ? {} : { requireTLS: true }) : { ignoreTLS: true },
    auth: { user: config.user, pass: config.password },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    tls: { rejectUnauthorized: true },
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  }
}

async function withImap<T>(
  context: AppContext,
  uncertain: boolean,
  deadline: AbortSignal,
  resolveHost: HostResolver | undefined,
  work: (client: ImapFlow, config: MailConfig) => Promise<T>,
  resolvedConfig?: MailConfig,
): Promise<T> {
  const config = resolvedConfig ?? await readConfig(context, resolveHost)
  const { ImapFlow: ImapClient } = await import('imapflow')
  const client = new ImapClient(buildImapOptions(config))
  client.on('error', () => {
    // Surface failures through the active command promise instead of unhandled socket events.
  })
  let succeeded = false
  try {
    await withDeadline(context.signal, deadline, uncertain, () => { client.close() }, () => client.connect())
    const result = await withDeadline(context.signal, deadline, uncertain, () => { client.close() }, () => work(client, config))
    succeeded = true
    return result
  } finally {
    if (!succeeded || context.signal.aborted || deadline.aborted) {
      client.close()
    } else {
      const logoutDeadline = AbortSignal.any([deadline, AbortSignal.timeout(LOGOUT_TIMEOUT_MS)])
      try {
        await withDeadline(context.signal, logoutDeadline, false, () => { client.close() }, () => client.logout())
      } catch (_logoutError: unknown) {
        // Force-close when the server drops or stalls during LOGOUT.
        client.close()
      }
    }
  }
}

// ---- RFC 5322 message parsing & formatting ----

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/giu, ' ')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Decode bytes with the charset a part names; no charset, US-ASCII, and unknown names are read as UTF-8. */
function decodeCharset(bytes: Uint8Array, charset: string): string {
  const label = charset.trim().toLowerCase()
  // Senders label 8-bit UTF-8 as US-ASCII, which `TextDecoder` would read as windows-1252.
  let decoder = new TextDecoder()
  if (label !== '' && label !== 'us-ascii') {
    try {
      decoder = new TextDecoder(label)
    } catch (error: unknown) {
      // A `RangeError` names a charset `TextDecoder` does not have.
      void error
    }
  }
  return decoder.decode(bytes)
}

/** The message text holds one character per byte, so the bytes come back unchanged. */
function decodeQuotedPrintable(input: string): Buffer {
  const unfolded = input.replace(/=[ \t]*\r?\n/gu, '')
  const bytes: number[] = []
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/u.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(unfolded.charCodeAt(i))
    }
  }
  return Buffer.from(bytes)
}

function decodeTransfer(body: string, encoding: string): Buffer {
  const normalized = encoding.trim().toLowerCase()
  if (normalized === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/gu, ''), 'base64')
  if (normalized === 'quoted-printable') return decodeQuotedPrintable(body)
  return Buffer.from(body, 'latin1')
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const headers = new Map<string, string>()
  for (const line of headerBlock.replace(/\r?\n[ \t]+/gu, ' ').split(/\r?\n/u)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (!headers.has(key)) headers.set(key, value)
  }
  return headers
}

function extractBodyFromEntity(raw: string): { readonly plain?: string; readonly html?: string } {
  const separator = /\r?\n\r?\n/u.exec(raw)
  if (separator === null) return { plain: decodeCharset(Buffer.from(raw, 'latin1'), '').trim() }
  const headers = parseHeaders(raw.slice(0, separator.index))
  const body = raw.slice(separator.index + separator[0].length)
  const contentType = headers.get('content-type') ?? 'text/plain'
  const lowerType = contentType.toLowerCase()
  if (lowerType.startsWith('multipart/')) {
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/iu.exec(contentType)
    const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
    if (boundary === undefined) return {}
    let htmlFallback: string | undefined
    for (const part of body.split(`--${boundary}`).slice(1)) {
      if (part.startsWith('--')) break
      const extracted = extractBodyFromEntity(part.replace(/^\r?\n/u, '').replace(/\r?\n$/u, ''))
      if (extracted.plain !== undefined) return { plain: extracted.plain }
      if (htmlFallback === undefined && extracted.html !== undefined) htmlFallback = extracted.html
    }
    return htmlFallback === undefined ? {} : { html: htmlFallback }
  }
  const charset = /charset\s*=\s*(?:"([^"]*)"|([^\s;]+))/iu.exec(contentType)
  const bytes = decodeTransfer(body, headers.get('content-transfer-encoding') ?? '7bit')
  const decoded = decodeCharset(bytes, charset?.[1] ?? charset?.[2] ?? '').trim()
  if (lowerType.startsWith('text/html')) return { html: stripHtml(decoded) }
  if (lowerType.startsWith('text/plain')) return { plain: decoded }
  return {}
}

function extractPlainBody(source: Buffer | undefined): string {
  if (source === undefined || source.length === 0) return ''
  // One character per byte keeps every part's bytes until its charset is known.
  const extracted = extractBodyFromEntity(source.toString('latin1'))
  return (extracted.plain ?? extracted.html ?? '').replace(/\r\n/gu, '\n')
}

function formatDate(value: Date | string | undefined): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? '' : new Date(ms).toISOString()
  }
  return ''
}

function formatEnvelope(mailbox: string, fetched: FetchMessageObject) {
  const envelope = fetched.envelope
  const firstFrom = envelope?.from?.[0]
  const from = firstFrom?.address ?? firstFrom?.name ?? ''
  const to = (envelope?.to ?? []).flatMap(entry => entry.address !== undefined && entry.address !== '' ? [entry.address] : [])
  const cc = (envelope?.cc ?? []).flatMap(entry => entry.address !== undefined && entry.address !== '' ? [entry.address] : [])
  return {
    uid: fetched.uid,
    mailbox,
    messageId: envelope?.messageId ?? '',
    from,
    to,
    cc,
    subject: envelope?.subject ?? '',
    date: formatDate(envelope?.date ?? fetched.internalDate),
    seen: fetched.flags?.has('\\Seen') ?? false,
  }
}

function requireAddress(address: string): string {
  const trimmed = address.trim()
  if (!SAFE_EMAIL.test(trimmed)) {
    throw new IntegrationError('An email address must be a plain local@domain address', 'INTEGRATION_INVALID_INPUT')
  }
  return trimmed
}

function encodeHeader(name: string, value: string): string {
  if (HEADER_FORBIDDEN.test(value)) {
    throw new IntegrationError(`Header ${name} cannot contain line breaks`, 'INTEGRATION_INVALID_INPUT')
  }
  return /^[\x20-\x7e]*$/u.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function buildRfc822(from: string, draft: {
  readonly to: readonly string[]
  readonly cc: readonly string[]
  readonly subject: string
  readonly body: string
  readonly inReplyTo?: string | undefined
}): string {
  const base64Body = Buffer.from(draft.body, 'utf8').toString('base64').match(/.{1,76}/gu) ?? []
  const lines = [
    `From: ${requireAddress(from)}`,
    `To: ${draft.to.map(requireAddress).join(', ')}`,
    ...draft.cc.length === 0 ? [] : [`Cc: ${draft.cc.map(requireAddress).join(', ')}`],
    `Subject: ${encodeHeader('Subject', draft.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    ...draft.inReplyTo === undefined ? [] : [
      `In-Reply-To: ${encodeHeader('In-Reply-To', draft.inReplyTo)}`,
      `References: ${encodeHeader('References', draft.inReplyTo)}`,
    ],
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...base64Body,
  ]
  return `${lines.join('\r\n')}\r\n`
}

const EmailAddress = z.string().regex(SAFE_EMAIL, 'Plain local@domain email address')
const MailboxName = z.string().min(1).max(255).default('INBOX').describe('Mailbox folder name, such as INBOX or Sent')

const messageFields = {
  to: z.array(EmailAddress).min(1).describe('Recipient email addresses'),
  cc: z.array(EmailAddress).default([]).describe('Copy recipient email addresses'),
  subject: z.string().min(1).max(500).describe('Message subject line'),
  body: z.string().describe('Plain-text message body'),
  inReplyTo: z.string().min(1).optional().describe('Message-ID of the email being replied to'),
}

const DraftInput = z.strictObject({
  ...messageFields,
  mailbox: z.string().min(1).max(255).default('Drafts').describe('Mailbox folder for saved drafts'),
})

const SendInput = z.strictObject(messageFields)

function formatPreview(heading: string, input: {
  readonly to: readonly string[]
  readonly cc: readonly string[]
  readonly subject: string
  readonly body: string
  readonly inReplyTo?: string | undefined
}): string {
  const lines = [
    heading,
    `To: ${input.to.join(', ')}`,
    ...input.cc.length === 0 ? [] : [`Cc: ${input.cc.join(', ')}`],
    `Subject: ${input.subject}`,
    ...input.inReplyTo === undefined ? [] : [`In-Reply-To: ${input.inReplyTo}`],
    '',
    input.body,
  ]
  return lines.join('\n')
}

const MAIL_EVENT_FIELDS = {
  mailbox: { en: 'Mailbox', zh: '文件夹' },
  uid: { en: 'Message UID', zh: '邮件编号' },
  from: { en: 'Sender', zh: '发件人' },
  subject: { en: 'Subject', zh: '主题' },
  date: { en: 'Date', zh: '日期' },
  snippet: { en: 'Snippet', zh: '摘要' },
} as const satisfies Record<string, LocalText>

function parseCursor(cursor: string): { readonly uidValidity: string; readonly lastUid: number } | undefined {
  const match = /^(\d+):(\d+)$/u.exec(cursor.trim())
  if (match === null) return undefined
  return { uidValidity: match[1] ?? '', lastUid: Number(match[2]) }
}

async function checkMail(context: AppContext, operationTimeoutMs: number, resolveHost?: HostResolver): Promise<CheckResult> {
  const config = await readConfig(context, resolveHost)
  const deadline = AbortSignal.timeout(operationTimeoutMs)
  const messages = await withImap(context, false, deadline, resolveHost, async (client) => {
    const status = await client.status('INBOX', { messages: true, uidValidity: true })
    if (status === false || status.uidValidity === undefined) {
      throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
    }
    return status.messages ?? 0
  }, config)
  const { createTransport } = await import('nodemailer')
  const smtp = createTransport(buildSmtpOptions(config))
  try {
    await withDeadline(context.signal, deadline, false, () => { smtp.close() }, () => smtp.verify())
  } finally {
    smtp.close()
  }
  return {
    account: config.user,
    detail: { en: `${messages} messages in INBOX`, zh: `收件箱共 ${messages} 封邮件` },
  }
}

const SEEN_STATE: StateField = {
  field: 'seen',
  values: {
    false: { label: { en: 'Unread', zh: '未读' }, tone: 'active' },
    true: { label: { en: 'Read', zh: '已读' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#54bcab',
  views: [
    {
      id: 'unread',
      title: { en: 'Unread', zh: '未读邮件' },
      operation: 'messages.search',
      input: { mailbox: 'INBOX', unseen: true },
      empty: { en: 'No unread emails in Inbox', zh: '收件箱没有未读邮件' },
    },
    {
      id: 'inbox',
      title: { en: 'Inbox', zh: '收件箱' },
      operation: 'messages.search',
      input: { mailbox: 'INBOX' },
      empty: { en: 'Inbox is empty', zh: '收件箱为空' },
    },
    {
      id: 'folders',
      title: { en: 'Folders', zh: '文件夹' },
      operation: 'mailboxes.list',
      input: {},
      empty: { en: 'No folders', zh: '暂无文件夹' },
    },
  ],
  results: {
    'mailboxes.list': { kind: 'items', title: 'name', details: ['path', 'specialUse'] },
    'messages.search': { kind: 'items', title: 'subject', details: ['mailbox'], state: SEEN_STATE, person: 'from', at: 'date' },
    'messages.read': { kind: 'document', title: 'subject', text: 'body', format: 'plain' },
  },
  drafts: {
    'drafts.create': { kind: 'mail', to: 'to', subject: 'subject', text: 'body' },
    'messages.send': { kind: 'mail', to: 'to', subject: 'subject', text: 'body' },
  },
  scope: {
    title: { en: 'Folders', zh: '文件夹' },
    operation: 'mailboxes.list',
    input: {},
    value: 'path',
    label: 'name',
    parameter: 'mailbox',
  },
}

/**
 * Create the Mail (IMAP and SMTP) app definition with optional operation deadline bounds.
 * @param options - optional operation bounds.
 * @returns the Mail {@link AppDefinition}.
 */
export function createMailApp(options: MailAppOptions = {}): AppDefinition {
  const operationTimeoutMs = options.operationTimeoutMs ?? OPERATION_TIMEOUT_MS
  const { resolveHost } = options
  return defineApp({
    id: 'mail',
    name: 'Mail (IMAP / SMTP)',
    mark: 'generic:mail',
    summary: { en: 'Read, search, draft, and send email over IMAP and SMTP', zh: '通过 IMAP 与 SMTP 阅读、搜索、起草和发送邮件' },
    family: 'office',
    cost: 'free',
    server: { kind: 'fields', address: mailAddress },
    auth: [{
      id: 'credentials',
      label: { en: 'IMAP and SMTP', zh: 'IMAP 与 SMTP' },
      kind: 'fields',
      fields: [
        { key: 'imapHost', label: { en: 'IMAP host', zh: 'IMAP 服务器' }, kind: 'text', placeholder: 'imap.example.com' },
        { key: 'imapPort', label: { en: 'IMAP port', zh: 'IMAP 端口' }, kind: 'text', placeholder: '993', required: false },
        { key: 'smtpHost', label: { en: 'SMTP host', zh: 'SMTP 服务器' }, kind: 'text', placeholder: 'smtp.example.com' },
        { key: 'smtpPort', label: { en: 'SMTP port', zh: 'SMTP 端口' }, kind: 'text', placeholder: '465', required: false },
        { key: 'user', label: { en: 'Email or user name', zh: '邮箱或用户名' }, kind: 'text', placeholder: 'mia@example.com' },
        { key: 'password', label: { en: 'App password', zh: '应用密码' }, kind: 'secret' },
        { key: 'tls', label: { en: 'Use TLS', zh: '使用 TLS 加密' }, kind: 'text', placeholder: 'true', required: false },
      ],
      help: {
        en: 'Enter your IMAP and SMTP hosts, ports, user name, and an app password. Plain connections without TLS are only allowed to localhost.',
        zh: '填写 IMAP 与 SMTP 服务器地址、端口、用户名和应用密码。仅允许连接 localhost 时关闭 TLS 加密。',
      },
      authorize: request => request,
    }],
    operations: [
      operation({
        id: 'mailboxes.list',
        title: { en: 'List mailboxes', zh: '列出文件夹' },
        description: 'List available mailboxes on the IMAP server. Returns each folder path, display name, and special-use role.',
        effect: 'read',
        input: z.strictObject({}),
        async run(context) {
          return withImap(context, false, AbortSignal.timeout(operationTimeoutMs), resolveHost, async (client) => {
            const all = await client.list()
            const more = all.length > context.maxItems
            const data = all.slice(0, context.maxItems).map(box => ({
              path: box.path,
              name: box.name,
              specialUse: box.specialUse ?? '',
            }))
            return { more, data }
          })
        },
      }),
      operation({
        id: 'messages.search',
        title: { en: 'Search messages', zh: '搜索邮件' },
        description: 'Search messages in a mailbox by text, sender, subject, unread status, or start date. '
          + 'Returns newest matches with UID, sender, subject, and date.',
        effect: 'read',
        input: z.strictObject({
          mailbox: MailboxName,
          query: z.string().optional().describe('Text to match anywhere in the message'),
          from: z.string().optional().describe('Sender address or name substring'),
          subject: z.string().optional().describe('Subject substring'),
          unseen: z.boolean().optional().describe('When true, return only unread messages'),
          since: z.string().optional().describe('ISO date; return messages on or after this date'),
        }),
        async run(context, input) {
          const criteria: SearchObject = {}
          if (input.query !== undefined && input.query.trim() !== '') criteria.text = input.query.trim()
          if (input.from !== undefined && input.from.trim() !== '') criteria.header = { from: input.from.trim() }
          if (input.subject !== undefined && input.subject.trim() !== '') criteria.subject = input.subject.trim()
          if (input.unseen === true) criteria.seen = false
          if (input.since !== undefined) {
            const ms = Date.parse(input.since)
            if (Number.isNaN(ms)) throw new IntegrationError('since must be a valid ISO date', 'INTEGRATION_INVALID_INPUT')
            criteria.since = new Date(ms)
          }
          const searchObj: SearchObject = Object.keys(criteria).length === 0 ? { all: true } : criteria
          return withImap(context, false, AbortSignal.timeout(operationTimeoutMs), resolveHost, async (client) => {
            const lock = await client.getMailboxLock(input.mailbox, { readOnly: true })
            try {
              const matched = await client.search(searchObj, { uid: true })
              if (matched === false || matched === undefined || matched.length === 0) return { more: false, data: [] }
              const sorted = [...matched].sort((left, right) => right - left)
              const more = sorted.length > context.maxItems
              const uids = sorted.slice(0, context.maxItems)
              const fetched = await client.fetchAll(uids, { uid: true, envelope: true, internalDate: true, flags: true }, { uid: true })
              const rows = fetched
                .map(item => formatEnvelope(input.mailbox, item))
                .sort((left, right) => right.uid - left.uid)
              return { more, data: rows }
            } finally {
              lock.release()
            }
          })
        },
      }),
      operation({
        id: 'messages.read',
        title: { en: 'Read a message', zh: '阅读邮件' },
        description: 'Read one email message by mailbox and UID. Returns envelope headers and decoded plain-text body.',
        effect: 'read',
        input: z.strictObject({
          mailbox: MailboxName,
          uid: z.number().int().positive().describe('IMAP message UID'),
        }),
        async run(context, input) {
          return withImap(context, false, AbortSignal.timeout(operationTimeoutMs), resolveHost, async (client) => {
            const lock = await client.getMailboxLock(input.mailbox, { readOnly: true })
            try {
              const fetched = await client.fetchOne(
                String(input.uid),
                { uid: true, envelope: true, internalDate: true, flags: true, source: { maxLength: MAX_MESSAGE_BYTES } },
                { uid: true },
              )
              if (fetched === false || fetched.uid !== input.uid) {
                throw new IntegrationError('The server does not have this message', 'INTEGRATION_FAILED', { problem: 'not-found', status: 404 })
              }
              const envelope = formatEnvelope(input.mailbox, fetched)
              return { data: { ...envelope, body: clip(extractPlainBody(fetched.source), 20_000) } }
            } finally {
              lock.release()
            }
          })
        },
      }),
      operation({
        id: 'drafts.create',
        title: { en: 'Save a draft', zh: '保存草稿' },
        description: 'Append a new draft message with the Draft flag to the Drafts mailbox. Returns the mailbox name and assigned UID.',
        effect: 'write',
        input: DraftInput,
        preview: input => formatPreview(`Save draft in ${input.mailbox}`, input),
        async run(context, input) {
          return withImap(context, true, AbortSignal.timeout(operationTimeoutMs), resolveHost, async (client, config) => {
            const raw = buildRfc822(config.user, input)
            const appendDraft = async () => {
              try {
                return await client.append(input.mailbox, raw, ['\\Draft'])
              } catch (error: unknown) {
                const isTryCreate = error instanceof Error && errorField(error, 'serverResponseCode') === 'TRYCREATE'
                if (!isTryCreate || input.mailbox !== 'Drafts') throw error
                try {
                  await client.mailboxCreate(input.mailbox)
                } catch (createError: unknown) {
                  const rawText = createError instanceof Error
                    ? (errorField(createError, 'responseText') ?? createError.message)
                    : ''
                  const text = typeof rawText === 'string' ? rawText.toLowerCase() : ''
                  if (!text.includes('exist')) throw createError
                }
                return client.append(input.mailbox, raw, ['\\Draft'])
              }
            }
            const appended = await appendDraft()
            if (appended === false || appended.uid === undefined) {
              throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
            }
            return { data: { mailbox: input.mailbox, uid: appended.uid, subject: input.subject } }
          })
        },
      }),
      operation({
        id: 'messages.send',
        title: { en: 'Send an email', zh: '发送邮件' },
        description: 'Send a plain-text email through the configured SMTP server. Returns the message id and recipients.',
        effect: 'send',
        input: SendInput,
        preview: input => formatPreview('Send email', input),
        async run(context, input) {
          const config = await readConfig(context, resolveHost)
          const from = requireAddress(config.user)
          const to = input.to.map(requireAddress)
          const cc = input.cc.map(requireAddress)
          const mailOptions: SendMailOptions = {
            from,
            to,
            ...cc.length === 0 ? {} : { cc },
            subject: input.subject,
            text: input.body,
            ...input.inReplyTo === undefined ? {} : { inReplyTo: input.inReplyTo, references: input.inReplyTo },
          }
          const { createTransport } = await import('nodemailer')
          const smtp = createTransport(buildSmtpOptions(config))
          const deadline = AbortSignal.timeout(operationTimeoutMs)
          try {
            const info = await withDeadline(context.signal, deadline, true, () => { smtp.close() }, () => smtp.sendMail(mailOptions))
            if (Array.isArray(info.rejected) && info.rejected.length > 0) {
              throw new IntegrationError('The server refused one or more recipients', 'INTEGRATION_FAILED', { problem: 'rejected' })
            }
            return { data: { messageId: info.messageId, to, subject: input.subject } }
          } finally {
            smtp.close()
          }
        },
      }),
    ],
    events: {
      triggers: [{
        id: 'message.received',
        title: { en: 'A new email arrives', zh: '收到新邮件' },
        fields: MAIL_EVENT_FIELDS,
      }],
      async poll(context, cursor) {
        return withImap(context, false, AbortSignal.timeout(operationTimeoutMs), resolveHost, async (client) => {
          if (cursor === undefined) {
            const status = await client.status('INBOX', { uidValidity: true, uidNext: true })
            if (status === false || status.uidValidity === undefined || status.uidNext === undefined) {
              throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
            }
            const lastUid = Math.max(0, status.uidNext - 1)
            return { events: [], cursor: `${status.uidValidity}:${lastUid}` }
          }
          const parsed = parseCursor(cursor)
          const lock = await client.getMailboxLock('INBOX', { readOnly: true })
          try {
            const selected = client.mailbox
            if (selected === false) {
              throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
            }
            const currentValidity = String(selected.uidValidity)
            if (parsed === undefined || parsed.uidValidity !== currentValidity) {
              return { events: [], cursor: `${currentValidity}:${Math.max(0, selected.uidNext - 1)}` }
            }
            if (selected.exists === 0 || parsed.lastUid + 1 >= selected.uidNext) {
              return { events: [], cursor }
            }
            const matched = await client.search({ uid: `${parsed.lastUid + 1}:*` }, { uid: true })
            if (matched === false || matched === undefined || matched.length === 0) {
              return { events: [], cursor }
            }
            const uids = matched.filter(uid => uid > parsed.lastUid).sort((left, right) => left - right).slice(0, 100)
            if (uids.length === 0) return { events: [], cursor }
            const fetched = await client.fetchAll(
              uids,
              { uid: true, envelope: true, internalDate: true, flags: true, source: { maxLength: MAX_MESSAGE_BYTES } },
              { uid: true },
            )
            const sorted = [...fetched].sort((left, right) => left.uid - right.uid)
            const events: AppEvent[] = sorted.map((item) => {
              const env = formatEnvelope('INBOX', item)
              const snippet = clip(extractPlainBody(item.source).replace(/\s+/gu, ' ').trim(), 200)
              const parsedTime = env.date === '' ? Number.NaN : Date.parse(env.date)
              return {
                id: `message.received/INBOX/${currentValidity}/${env.uid}`,
                trigger: 'message.received',
                title: env.subject === '' ? '(no subject)' : env.subject,
                subject: env.from === '' ? `INBOX#${env.uid}` : env.from,
                at: Number.isNaN(parsedTime) ? Date.now() : parsedTime,
                ...env.from === '' ? {} : { actor: env.from },
                data: { mailbox: 'INBOX', uid: env.uid, from: env.from, subject: env.subject, date: env.date, snippet },
              }
            })
            const newestUid = sorted.at(-1)?.uid ?? parsed.lastUid
            return { events, cursor: `${currentValidity}:${newestUid}` }
          } finally {
            lock.release()
          }
        })
      },
    },
    presentation,
    examples: [
      { en: 'Find unread emails from finance this week', zh: '查找本周财务发来的未读邮件' },
      { en: 'Draft a reply to the latest invoice message in my inbox', zh: '为收件箱里最新的发票邮件起草回复' },
      { en: 'Watch my inbox for new shipping notices', zh: '关注收件箱里的最新物流通知' },
    ],
    tested: 'GreenMail 2.1.18',
    check: context => checkMail(context, operationTimeoutMs, resolveHost),
  })
}

/** The Mail (IMAP and SMTP) app. */
export const mail: AppDefinition = createMailApp()
