/** Localized browser result shared with the packaged sign-in view. Only static copy enters the page. */
import template from '../../../apps/desktop/renderer/auth-return.html'

const copy = {
  en: {
    connected: ['Feeds connected', 'Return to Orsus to finish setting up your feed.'],
    pending: ['Authorization received', 'Return to Orsus to finish connecting your account.'],
    denied: ['Authorization canceled', 'Your account hasn’t been connected. You can try again in Orsus.'],
    expired: ['This link has expired', 'Check the connection in Orsus. If needed, start again there.'],
    invalid: ['Unable to verify this link', 'Start a new connection from Orsus on the original device.'],
    failed: ['Couldn’t finish connecting', 'Check your connection in Orsus and try again.'],
    close: 'Close tab', return: 'Return to Orsus',
  },
  'zh-CN': {
    connected: ['信息源已连接', '回到 Orsus 完成设置'],
    pending: ['已收到授权', '回到 Orsus 完成账号连接'],
    denied: ['已取消授权', '账号尚未连接，你可以回到 Orsus 重试'],
    expired: ['链接已失效', '请回到 Orsus 查看连接状态，必要时重新授权'],
    invalid: ['无法验证此链接', '请在发起授权的设备上回到 Orsus，重新连接'],
    failed: ['未能完成连接', '请回到 Orsus 检查连接状态并重试'],
    close: '关闭标签页', return: '回到 Orsus',
  },
}

function preferredLanguage(header) {
  let best = 0
  let selected = 'en'
  for (const item of header.split(',')) {
    const match = /^\s*(zh|en)(?:-[\w-]+)?(?:\s*;\s*q=([01](?:\.\d+)?))?\s*$/i.exec(item)
    if (!match) continue
    const weight = Number(match[2] ?? 1)
    if (weight > best && weight <= 1) {
      best = weight
      selected = match[1].toLowerCase() === 'zh' ? 'zh-CN' : 'en'
    }
  }
  return selected
}

/**
 * Render a callback result without reflecting the request URL, provider fields or credentials.
 * @param {Request} request - Original browser request, used only for language negotiation.
 * @param {'connected'|'pending'|'denied'|'expired'|'invalid'|'failed'} result - Broker outcome.
 * @param {number} status - HTTP status of the authorization operation.
 * @returns {Response} A self-contained result page with a fixed application link.
 */
export function authorizationPage(request, result, status = 200) {
  const lang = preferredLanguage(request.headers.get('accept-language') ?? '')
  const strings = copy[lang]
  const [title, body] = strings[result]
  const nonce = crypto.randomUUID().replaceAll('-', '')
  const values = {
    title, body, lang, hint: '', nonce, close: strings.close, return: strings.return,
    outcome: result === 'connected' ? 'success' : result,
  }
  const html = template.replace(/{{([a-z]+)}}/g, (_, name) => values[name])
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-language': lang,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  })
}
