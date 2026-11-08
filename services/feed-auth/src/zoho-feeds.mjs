/** Authorized mail reads from the US Zoho OAuth registration. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const MAIL = 'https://mail.zoho.com/api/accounts'
const LONG = /^[0-9]{1,20}$/
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}$/

function reviveId(key, value, context) {
  if (!['accountId', 'folderId', 'messageId'].includes(key)) return value
  if (typeof value === 'number') {
    const digits = context?.source ?? (Number.isSafeInteger(value) ? String(value) : '')
    return LONG.test(digits) ? digits : undefined
  }
  return value
}

function zohoData(value) {
  const status = Number(value?.status?.code)
  if (status === 200) return value.data
  throw new Response(null, { status: [401, 403, 404, 429].includes(status) ? status : 502 })
}

function zohoItem(account, message) {
  if (!LONG.test(message?.folderId ?? '') || !LONG.test(message?.messageId ?? '')) throw invalidWorkspaceResponse()
  const received = Number(message.receivedTime ?? message.receivedtime)
  const date = Number.isFinite(received) && Math.abs(received) <= 8.64e15 ? new Date(received).toISOString() : undefined
  const item = workspaceItem(`zoho:${account}:${message.folderId}:${message.messageId}`, message.subject || '(No subject)', undefined, date)
  if (typeof message.summary === 'string' && message.summary.trim()) item.summary = message.summary.slice(0, 1024)
  return item
}

function mailRequest(token, fetcher) {
  return workspaceRequest(token, fetcher, { authorization: 'Zoho-oauthtoken ' + token }, reviveId)
}

async function zohoAccount(request) {
  const rows = workspaceRows(zohoData(await request(new URL(MAIL))), 30)
  const primary = rows.filter(row => row?.type === 'ZOHO_ACCOUNT' && row?.enabled !== false)
  const selected = primary.length === 1 ? primary[0] : undefined
  if (!selected) throw new Response(null, { status: primary.length ? 409 : 403 })
  if (!LONG.test(selected.accountId ?? '')) throw invalidWorkspaceResponse()
  return selected
}

/**
 * Identify the authenticated native Zoho mailbox.
 * @param {string} token - Zoho account grant.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<string>} Native mailbox address or stable account ID.
 */
export async function zohoAccountName(token, fetcher) {
  const account = await zohoAccount(mailRequest(token, fetcher))
  return account.mailboxAddress || account.primaryEmailAddress || account.accountId
}

async function searchMessages(request, endpoint, searchKey) {
  return workspaceRows(zohoData(await request(workspaceUrl(endpoint + '/messages/search', {
    searchKey, limit: '30', receivedTime: String(Date.now()),
  }))))
}

/**
 * Read exact-sender or flagged mail, search a phrase, or open one message body.
 * @param {'read'|'search'|'detail'} operation - Requested operation.
 * @param {string | undefined} value - Sender, search phrase, or retained native ID.
 * @param {string | undefined} flow - Mail flow for a regular read.
 * @param {string} token - Current Zoho mail grant.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Mail items.
 */
export async function readZoho(operation, value, flow, token, fetcher) {
  const detail = operation === 'detail' ? /^zoho:([0-9]{1,20}):([0-9]{1,20}):([0-9]{1,20})$/.exec(value) : undefined
  if ((operation === 'detail' && !detail) || (operation === 'search' && /["\\]|::/.test(value))
    || (operation === 'read' && (flow === 'F6' ? value !== undefined
      : (flow !== 'F2' && flow !== 'F5') || !EMAIL.test(value ?? '')))) {
    throw new Response(null, { status: 400 })
  }
  const request = mailRequest(token, fetcher)
  const { accountId } = await zohoAccount(request)
  const endpoint = MAIL + '/' + accountId
  if (detail) {
    const [, owner, folder, id] = detail
    if (owner !== accountId) throw new Response(null, { status: 404 })
    const body = zohoData(await request(workspaceUrl(endpoint + '/folders/' + folder + '/messages/' + id + '/content', { includeBlockContent: 'true' })))
    if (body?.messageId !== id || typeof body?.content !== 'string') throw invalidWorkspaceResponse()
    const content = [body.content, typeof body.blockContent === 'string' ? body.blockContent : ''].filter(Boolean).join('\n')
    return [workspaceItem(value, 'Zoho Mail', undefined, undefined, content, 'html')]
  }
  if (operation === 'search') return (await searchMessages(request, endpoint, 'entire:"' + value + '"')).map(row => zohoItem(accountId, row))
  if (flow === 'F2' || flow === 'F5') {
    const rows = await searchMessages(request, endpoint, 'sender:' + value)
    return rows.filter(row => typeof row?.fromAddress === 'string' && row.fromAddress.toLowerCase() === value.toLowerCase()).map(row => zohoItem(accountId, row))
  }
  const rows = workspaceRows(zohoData(await request(workspaceUrl(endpoint + '/messages/view', {
    flaggedMails: 'true', limit: '30',
  }))))
  return rows.filter(row => ['1', '2', '3', 'info', 'important', 'followup'].includes(String(row?.flagid)))
    .map(row => zohoItem(accountId, row))
}
