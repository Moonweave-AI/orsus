/** Prelude's pinned browser SDK runs at a separate application origin without Host forwarding or IPC. */
import { randomBytes } from 'node:crypto'
import { serveWebDocument } from './web-document.ts'

const PARENT = 'cantilune-app://app'
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'unsafe-inline'; connect-src https://edge.prelude.dev data:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors cantilune-app://app"

/** Serve the owned SDK document and packaged public assets; requests never reach a Host endpoint.
 * @param request - Desktop protocol request for the isolated bereal-widget hostname.
 * @param webDist - Packaged Web assets containing the pinned Prelude SDK and its module worker.
 * @returns A nonce-scoped document, a static SDK asset, or an explicit invalid-route response.
 */
export async function serveBeRealWidget(request: Request, webDist: string): Promise<Response> {
  const url = new URL(request.url)
  if (url.protocol !== 'cantilune-app:' || url.hostname !== 'bereal-widget' || url.username || url.password || url.port || url.hash) return new Response(null, { status: 404 })
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
  if (url.pathname.startsWith('/assets/')) {
    if (url.search || !/^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|wasm)$/u.test(url.pathname)) {
      return new Response(null, { status: 404 })
    }
    const response = await serveWebDocument(request, webDist)
    const headers = new Headers(response.headers)
    headers.set('content-security-policy', POLICY)
    headers.set('cache-control', 'no-store')
    headers.set('referrer-policy', 'no-referrer')
    return new Response(response.body, { status: response.status, headers })
  }
  if (url.pathname !== '/challenge') return new Response(null, { status: 404 })
  const state = url.searchParams.get('state')
  if (url.searchParams.size !== 1 || !state || !/^bereal\.[A-Za-z0-9_-]{43}$/u.test(state)) return new Response(null, { status: 400 })
  const nonce = randomBytes(24).toString('base64url')
  const payload = JSON.stringify({ state, parent: PARENT })
  const markup = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script type="module" nonce="${nonce}">
const request = ${payload};
let started = false;
const report = (kind, validation) => parent.postMessage({ type: 'bereal-prelude', state: request.state, kind, validation }, request.parent);
addEventListener('message', async event => {
  if (started || event.source !== parent || event.origin !== request.parent) return;
  const config = event.data;
  if (!config || typeof config !== 'object' || config.type !== 'bereal-prelude-config' || config.state !== request.state
    || typeof config.sdkKey !== 'string' || !/^sdk_[A-Za-z0-9_-]{20,128}$/.test(config.sdkKey)) return;
  started = true;
  try {
    const { dispatchSignals } = await import('/assets/feed-prelude/signals.js');
    const validation = await dispatchSignals(config.sdkKey, { implementedFeatures: [] });
    if (typeof validation !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(validation)) return report('failed');
    report('signals', validation);
  } catch (error) { report('failed'); }
});
report('ready');
</script></body></html>`
  return new Response(request.method === 'HEAD' ? null : markup, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'content-security-policy': POLICY.replace("script-src 'self'", `script-src 'nonce-${nonce}' 'self'`),
  } })
}
