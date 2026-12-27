/**
 * English and Simplified Chinese messages shown to people on sign-in pages and in typed failures.
 * @module @moonweaveai/orsus-experimental-integrations/locales
 */

import type { LocalText } from './types.ts'

/** Simplified Chinese copy and key source. */
export const integrationsZh = {
  'page.title': 'Orsus 登录',
  'page.connected': '已登录。请关闭此页面并返回 Orsus。',
  'page.failed': '登录未完成。请关闭此页面，返回 Orsus 后重试。',
  'page.unknown': '此登录请求已失效。请关闭此页面，返回 Orsus 后重新开始。',
  'error.invalidScheme': '服务器地址必须以 https:// 或 http:// 开头。',
  'error.embeddedCredentials': '服务器地址不能包含用户名或密码。',
  'error.invalidHost': '服务器地址必须是有效的主机名或 IP 地址。',
  'error.metadataHost': '此地址属于本机云服务或链路本地网络，不能连接。',
  'error.leavesServer': '请求超出了已连接的服务器路径范围。',
  'error.redirectRefused': '服务器重定向到了其他地址；请直接将该地址填为服务器地址。',
  'error.bodyTooLarge': '服务器返回的内容超出了配置的大小限制。',
  'error.cancelled': '操作已取消。',
  'error.checkCancelled': '连接检查已取消。',
  'error.unreachable': '无法连接服务器。请检查服务器地址、网络连接和系统代理设置。',
  'error.timedOut': '服务器响应超时。请检查网络连接或稍后重试。',
  'error.signInCancelled': '登录已取消。',
  'error.signInExpired': '登录已超时，请重新开始。',
  'error.signInDenied': '服务器未允许此次登录。请重新开始并批准请求。',
  'error.signInRefused': '服务器拒绝了登录。请检查客户端 ID、客户端密钥及服务器上的回调地址。',
  'error.signInWrongIssuer': '回调来自其他登录服务器。请重新开始登录。',
  'error.signInIncomplete': '登录未能完成，请重新开始。',
  'error.signInUnreachable': '无法连接登录服务器。请检查服务器地址和网络连接。',
  'error.signInTooLarge': '登录服务器返回的内容过大。',
  'error.signInBadAnswer': '登录服务器返回了无法识别的格式。',
  'error.onlyOwnerReplacesValues': '只有连接此账号的成员才能更换其登录凭据。',
  'error.fillInFields': '请填写：{fields}',
  'error.signInRequired': '请先登录你的 Orsus 账号，再连接或修改外部应用。',
  'error.accountChanged': '当前登录的 Orsus 账号已切换，此连接属于另一个账号。',
  'error.approvalRequired': '“{operation}”需要有权使用此账号的成员针对此完整内容批准。',
  'error.approverNotAllowed': '只有有权使用“{label}”的成员才能批准其修改操作。',
  'error.scopeOnly': '智能体只能使用此账号的以下{title}：{parts}。{why}',
  'error.scopeName': '请将其中一项作为“{parameter}”。',
  'error.scopeChange': '“{operation}”不限于这些范围，因此未执行。请在支持的操作中将其中一项作为“{parameter}”。',
  'error.scopeAcross': '“{operation}”涉及整个账号，其结果无法限定范围。请使用支持“{parameter}”的操作。',
  'error.scopeUnscoped': '“{operation}”执行调用方自行编写的查询，无法限定在这些范围内，因此未执行。',
  'error.scopeElsewhere': '“{operation}”要处理的内容不在这些范围内，因此未执行。',
  'note.rowsOmittedOne': '已略去 1 条无法归属到所选范围的记录。',
  'note.rowsOmittedMany': '已略去 {count} 条无法归属到所选范围的记录。',
} as const

/** Locale keys of the integrations package. */
export type IntegrationLocaleKey = keyof typeof integrationsZh

/** English copy paired with {@link integrationsZh}. */
export const integrationsEn: Readonly<Record<IntegrationLocaleKey, string>> = {
  'page.title': 'Orsus sign-in',
  'page.connected': 'You are signed in. Close this page and return to Orsus.',
  'page.failed': 'The sign-in did not finish. Close this page, return to Orsus, and try again.',
  'page.unknown': 'This sign-in is not waiting any more. Close this page, return to Orsus, and start it again.',
  'error.invalidScheme': 'The server address needs to start with https:// or http://',
  'error.embeddedCredentials': 'The server address must not contain a user name or password',
  'error.invalidHost': 'The server address must name a valid host or IP address',
  'error.metadataHost': 'This address belongs to the machine\'s own cloud or link-local service and cannot be connected',
  'error.leavesServer': 'The request would leave the connected server',
  'error.redirectRefused': 'The server redirects to another address; enter that address as the server address',
  'error.bodyTooLarge': 'The answer of the server is larger than the configured limit',
  'error.cancelled': 'The call was cancelled',
  'error.checkCancelled': 'The check was cancelled',
  'error.unreachable': 'The server could not be reached. Check the server address, network connection, and system proxy.',
  'error.timedOut': 'The server took too long to respond. Check the network connection and try again.',
  'error.signInCancelled': 'The sign-in was cancelled.',
  'error.signInExpired': 'The sign-in expired. Start it again.',
  'error.signInDenied': 'The server did not allow the sign-in. Start it again and approve the request.',
  'error.signInRefused': 'The server refused the sign-in. Check the client ID, the client secret, and the redirect address of the application on the server.',
  'error.signInWrongIssuer': 'The answer came from another sign-in server. Start the sign-in again.',
  'error.signInIncomplete': 'The sign-in could not be completed. Start it again.',
  'error.signInUnreachable': 'The sign-in server could not be reached. Check the server address and the network.',
  'error.signInTooLarge': 'The answer of the sign-in server is too large',
  'error.signInBadAnswer': 'The sign-in server answered in an unknown format',
  'error.onlyOwnerReplacesValues': 'Only the person who connected this account can replace its sign-in values',
  'error.fillInFields': 'Fill in: {fields}',
  'error.signInRequired': 'Sign in to your Orsus account before connecting or changing an app',
  'error.accountChanged': 'The active Orsus account changed; this connection belongs to another account',
  'error.approvalRequired': '"{operation}" needs the approval of a member who may use this account for this exact content',
  'error.approverNotAllowed': 'Only a member who may use "{label}" can approve changes on it',
  'error.scopeOnly': 'Agents may use only these {title} of this account: {parts}. {why}',
  'error.scopeName': 'Use one of them as "{parameter}".',
  'error.scopeChange': '"{operation}" does not stay inside them, so it is not run. Name one as "{parameter}" where the operation takes it.',
  'error.scopeAcross': '"{operation}" reaches across the account and its answer cannot be limited. Use an operation that takes "{parameter}".',
  'error.scopeUnscoped': '"{operation}" runs what the caller writes, which cannot be limited to them, so it is not run.',
  'error.scopeElsewhere': 'What "{operation}" would touch is not inside them, so it is not run.',
  'note.rowsOmittedOne': '1 row that could not be attributed to the chosen parts was left out.',
  'note.rowsOmittedMany': '{count} rows that could not be attributed to the chosen parts were left out.',
}

function interpolate(template: string, params: Readonly<Record<string, string>> | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, key: string) => params[key] ?? '')
}

/**
 * Format a bilingual message from {@link integrationsEn} and {@link integrationsZh}.
 * @param key - message key.
 * @param params - placeholder values.
 * @returns English and Simplified Chinese text.
 */
export function localText(key: IntegrationLocaleKey, params?: Readonly<Record<string, string>>): LocalText {
  return {
    en: interpolate(integrationsEn[key], params),
    zh: interpolate(integrationsZh[key], params),
  }
}
