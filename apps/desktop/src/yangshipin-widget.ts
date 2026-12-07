/** Official Tencent verification runs in a separate application origin without Desktop or Host authority. */
import { randomBytes } from 'node:crypto'

/** Serve the single Yangshipin verification document on its isolated application hostname.
 * @param request - A Desktop protocol request, carrying only the local attempt nonce.
 * @returns An uncached verification page or an explicit invalid-route response; no account credentials or Host requests are exposed.
 */
export function serveYangshipinWidget(request: Request): Response {
  const url = new URL(request.url)
  if (url.protocol !== 'cantilune-app:' || url.hostname !== 'yangshipin-widget' || url.pathname !== '/challenge'
    || url.username || url.password || url.port || url.hash) {
    return new Response(null, { status: 404 })
  }
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
  const state = url.searchParams.get('state')
  if (url.searchParams.size !== 1 || !state || !/^yangshipin\.[A-Za-z0-9_-]{43}$/u.test(state)) {
    return new Response(null, { status: 400 })
  }
  const nonce = randomBytes(24).toString('base64url')
  const payload = JSON.stringify({ state })
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script nonce="${nonce}">
const request = ${payload};
const report = (kind, ticket, randStr) => parent.postMessage({ type: 'yangshipin-tencent', state: request.state, kind, ticket, randStr }, 'cantilune-app://app');
const script = document.createElement('script');
script.src = 'https://turing.captcha.qcloud.com/TCaptcha.js';
script.onerror = () => report('failed');
script.onload = () => {
  if (typeof window.TencentCaptcha !== 'function') return report('failed');
  try {
    const captcha = new window.TencentCaptcha('2041992472', result => {
      if (!result || result.ret !== 0 || (result.errorCode !== undefined && result.errorCode !== 0) || result.errorMessage
        || typeof result.ticket !== 'string' || !result.ticket || result.ticket.startsWith('trerror_')
        || typeof result.randstr !== 'string' || !result.randstr) return report('failed');
      report('verified', result.ticket, result.randstr);
    }, { needFeedBack: false });
    captcha.show();
  } catch (error) { report('failed'); }
};
document.head.appendChild(script);
</script></body></html>`
  const providers = 'https://turing.captcha.qcloud.com https://turing.captcha.gtimg.com'
  return new Response(request.method === 'HEAD' ? null : html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}' ${providers} 'unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; img-src data: ${providers}; connect-src ${providers}; frame-src ${providers}; base-uri 'none'; form-action 'none'; frame-ancestors cantilune-app://app`,
  } })
}
