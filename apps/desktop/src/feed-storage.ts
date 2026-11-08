/** Browser-local identity probes for exact provider storage keys. */
import type { BrowserWindow } from 'electron'

/** Fingerprint auth-only localStorage keys in an inert document at their declared origin.
 * @param window - Dedicated sandboxed guest using the source's saved browser partition.
 * @param origin - Exact static HTTPS origin.
 * @param names - Every auth-only key required for the identity.
 * @param signal - Deadline and owner cancellation.
 * @returns An opaque identity or null when at least one key is absent.
 */
export async function fingerprintFeedStorage(window: BrowserWindow, origin: string, names: readonly string[],
  signal: AbortSignal): Promise<string | null> {
  const contents = window.webContents
  const debugger_ = contents.debugger
  const url = `${origin}/.well-known/cantilune-feed-storage-probe`
  const cancel = () => { if (!window.isDestroyed()) window.destroy() }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    await window.loadURL('about:blank')
    signal.throwIfAborted()
    debugger_.attach('1.3')
    await debugger_.sendCommand('Network.setBypassServiceWorker', { bypass: true })
    // Only the probe guest receives this response. Provider documents and service workers never run.
    await debugger_.sendCommand('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] })
    const state = { fulfilled: false }
    const receive = (_event: Electron.Event, method: string, params: unknown) => {
      if (method !== 'Fetch.requestPaused') return
      if (!params || typeof params !== 'object' || !('requestId' in params) || typeof params.requestId !== 'string'
        || !('request' in params) || !params.request || typeof params.request !== 'object'
        || !('url' in params.request) || params.request.url !== url || state.fulfilled) {
        cancel()
        return
      }
      state.fulfilled = true
      void debugger_.sendCommand('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/html; charset=utf-8' },
          { name: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'" },
          { name: 'Cache-Control', value: 'no-store' },
        ],
        body: Buffer.from('<!doctype html><title>Feed storage</title>').toString('base64'),
      }).catch((error: unknown) => { void error; cancel() })
    }
    debugger_.on('message', receive)
    try {
      await window.loadURL(url)
      signal.throwIfAborted()
      if (!state.fulfilled || contents.getURL() !== url) throw new Error('Unexpected feed storage document')
      const result: unknown = await contents.executeJavaScript(`(async () => {
        if (location.origin !== ${JSON.stringify(origin)}) return null
        const names = ${JSON.stringify(names)}
        const values = names.map(name => localStorage.getItem(name))
        if (values.some(value => value === null || !value.trim() || /^(?:null|undefined|"")$/.test(value.trim()))) return null
        const input = new TextEncoder().encode(JSON.stringify([location.origin, names, values]))
        const digest = await crypto.subtle.digest('SHA-256', input)
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      })()`)
      signal.throwIfAborted()
      if (result === null || typeof result === 'string' && /^[a-f0-9]{64}$/.test(result)) return result
      throw new Error('Invalid feed storage identity')
    } finally {
      debugger_.removeListener('message', receive)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}
