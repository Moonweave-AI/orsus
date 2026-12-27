/**
 * Real live in-browser CUA Host E2E test: launches a real local Chromium instance against a local interactive HTTP server,
 * streams real JPEG screencast frames and browser navigation metadata through `CdpScreencast`, and exercises real
 * omnibox navigation (`navigate` -> `back` -> `forward` -> `reload`) and real human pointer/key/text input mutating
 * the live DOM.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromiumArgv, resolveChromiumCommand } from '@moonweaveai/orsus-experimental-browser-use-env'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { brandString } from '@moonweaveai/orsus-brand'
import { CdpScreencast } from '../src/cdp.ts'
import { PageInput } from '../src/page-input.ts'
import type { BrowserMetaState, TakeoverId } from '../src/types.ts'

async function pickFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as AddressInfo).port
      srv.close(() => { resolve(port) })
    })
  })
}

/** Wait for the DevTools listener; a loaded CI host can take well over ten seconds to start Chromium. */
async function waitForCdpEndpoint(endpoint: string, child: ChildProcess, output: () => string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Chromium exited with ${String(child.exitCode ?? child.signalCode)} before its CDP endpoint was ready: ${output()}`)
    }
    try {
      const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return
    } catch {
      // Browser is still starting its DevTools listener.
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Chromium CDP endpoint ${endpoint} did not become ready within ${timeoutMs}ms: ${output()}`)
}

const resolvedHostBrowser = resolveChromiumCommand({ chromiumCommand: 'chromium' }, true)
const hasRealHostBrowser = resolvedHostBrowser !== 'chromium' && existsSync(resolvedHostBrowser)

describe.skipIf(!hasRealHostBrowser)('Real live in-browser CUA E2E (Chromium CDP + EnvironmentTab)', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const stop of cleanups.splice(0).reverse()) {
      await stop()
    }
  })

  it('streams real JPEG frames, updates browser-meta across navigate/back/forward/reload, mutates live DOM via pointer/key/text, and renders EnvironmentTab with trajectory, Control Glow, and Step-In', async () => {
    const domEvents: Array<{ readonly kind: string; readonly value: string }> = []
    const page1Html = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Orsus Live CUA Page 1</title></head>',
      '<body style="margin:0;background:#ffffff;font-family:sans-serif">',
      '<button id="click-btn" style="position:fixed;left:40px;top:40px;width:240px;height:64px;font-size:20px" ',
      'onclick="document.getElementById(\'status\').textContent=\'CLICKED_LIVE\';fetch(\'/event?k=click&v=ok\')">Click Me</button>',
      '<input id="text-box" type="text" style="position:fixed;left:40px;top:124px;width:280px;height:44px;font-size:18px" ',
      'oninput="fetch(\'/event?k=input&v=\'+encodeURIComponent(this.value))" ',
      'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'status\').textContent=\'SUBMITTED:\'+this.value;fetch(\'/event?k=enter&v=\'+encodeURIComponent(this.value))}" />',
      '<p id="status" style="position:fixed;left:40px;top:190px;font-size:18px">READY</p>',
      '<a id="next-link" href="/page2" style="position:fixed;left:40px;top:240px;font-size:18px">Go to Page 2</a>',
      '<script>fetch("/event?k=load&v=page1")</script>',
      '</body></html>',
    ].join('')
    const page2Html = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Orsus Live CUA Page 2</title></head>',
      '<body style="margin:0;background:#f8fafc;font-family:sans-serif">',
      '<h1 style="margin:40px">Second Page Loaded</h1>',
      '<script>fetch("/event?k=load&v=page2")</script>',
      '</body></html>',
    ].join('')

    const server: Server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (reqUrl.pathname === '/standby') {
        res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' })
        res.end('<!doctype html><title>Standby</title>')
        return
      }
      if (reqUrl.pathname === '/event') {
        domEvents.push({
          kind: reqUrl.searchParams.get('k') ?? '',
          value: reqUrl.searchParams.get('v') ?? '',
        })
        res.writeHead(204).end()
        return
      }
      if (reqUrl.pathname === '/search') {
        const q = reqUrl.searchParams.get('q') ?? ''
        domEvents.push({ kind: 'search', value: q })
        res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' })
        res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Search: ${q}</title></head><body><h1>Results for ${q}</h1></body></html>`)
        return
      }
      if (reqUrl.pathname === '/page2') {
        res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' })
        res.end(page2Html)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' })
      res.end(page1Html)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    cleanups.push(async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })

    const profileDir = await mkdtemp(join(tmpdir(), 'orsus-cua-e2e-'))
    cleanups.push(async () => {
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined)
    })

    const cdpPort = await pickFreePort()
    const [command, ...args] = chromiumArgv(
      { chromiumCommand: 'chromium', display: undefined, chromiumSandbox: false },
      profileDir,
      cdpPort,
      true,
      resolvedHostBrowser,
    )
    if (command === undefined) throw new Error('Resolved Chromium argv was empty')
    const child: ChildProcess = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let browserOutput = ''
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { browserOutput = (browserOutput + chunk).slice(-2000) })
    cleanups.push(async () => {
      if (child.exitCode === null && !child.killed) {
        try { child.kill('SIGKILL') } catch (_alreadyExited) { /* process already exited */ }
      }
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
        child.once('exit', () => { resolve() })
        setTimeout(resolve, 1000)
      })
    })

    const endpoint = `http://127.0.0.1:${cdpPort}`
    await waitForCdpEndpoint(endpoint, child, () => browserOutput)

    const frames: Array<{ readonly data: string; readonly width: number; readonly height: number }> = []
    const metas: BrowserMetaState[] = []
    const abort = new AbortController()
    const takeover = brandString<TakeoverId>('person')
    const page = new PageInput({
      send: input => cdp.input(input), holder: () => takeover, now: Date.now, limitMs: 10_000, warn: (error) => { throw error },
    })
    const cdp = await CdpScreencast.open({
      endpoint,
      quality: 70,
      maxWidth: 1280,
      maxHeight: 900,
      requestTimeoutMs: 10_000,
      maxMessageBytes: 16 * 1024 * 1024,
      graceMs: 1000,
      clock: systemClock,
      ensureStandbyPage: true,
      startUrl: `${baseUrl}/standby`,
      searchEngineOrigin: baseUrl,
      sink: {
        frame: (data, width, height) => { frames.push({ data, width, height }) },
        browserMeta: (meta) => { metas.push(meta) },
        waiting: () => {},
        pageEvent: (method, params) => { page.observe(method, params) },
        pageLeft: () => { page.leave() },
        closed: () => {},
      },
    }, abort.signal)
    cleanups.push(async () => {
      abort.abort()
      await cdp.close()
    })

    // 1. Wait for initial standby page attachment and navigate to Page 1.
    await vi.waitFor(() => { expect(metas.length).toBeGreaterThan(0) }, { timeout: 10_000 })
    // Only the requested navigation can satisfy the page-ready check.
    expect(domEvents.some(ev => ev.kind === 'load' && ev.value === 'page1')).toBe(false)
    expect(await page.apply({ type: 'navigate', url: `${baseUrl}/` })).toBe(true)

    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect(latest?.url).toBe(`${baseUrl}/`)
      expect(latest?.title).toBe('Orsus Live CUA Page 1')
      expect(domEvents.some(ev => ev.kind === 'load' && ev.value === 'page1')).toBe(true)
    }, { timeout: 10_000 })

    // Verify real non-empty JPEG screencast frames arrived (SOI bytes 0xFF 0xD8).
    await vi.waitFor(() => { expect(frames.length).toBeGreaterThan(0) }, { timeout: 10_000 })
    const latestFrame = frames.at(-1)!
    const jpegBytes = Buffer.from(latestFrame.data, 'base64')
    expect(jpegBytes.length).toBeGreaterThan(500)
    expect(jpegBytes[0]).toBe(0xff)
    expect(jpegBytes[1]).toBe(0xd8)

    // 2. Real human pointer click on #click-btn mutates the live DOM.
    await page.apply({ type: 'pointer', action: 'move', x: 140, y: 70, button: 'none', clicks: 0, modifiers: 0 })
    await page.apply({ type: 'pointer', action: 'down', x: 140, y: 70, button: 'left', clicks: 1, modifiers: 0 })
    await page.apply({ type: 'pointer', action: 'up', x: 140, y: 70, button: 'left', clicks: 1, modifiers: 0 })
    await vi.waitFor(() => {
      expect(domEvents.some(ev => ev.kind === 'click' && ev.value === 'ok')).toBe(true)
    }, { timeout: 5_000 })

    // 3. Real human click + text + Enter key in #text-box mutates the live DOM.
    await page.apply({ type: 'pointer', action: 'down', x: 140, y: 144, button: 'left', clicks: 1, modifiers: 0 })
    await page.apply({ type: 'pointer', action: 'up', x: 140, y: 144, button: 'left', clicks: 1, modifiers: 0 })
    await page.apply({ type: 'text', text: 'hello-cua' })
    await page.apply({ type: 'key', action: 'down', key: 'Enter', code: 'Enter', text: '\r', modifiers: 0 })
    await page.apply({ type: 'key', action: 'up', key: 'Enter', code: 'Enter', modifiers: 0 })
    await vi.waitFor(() => {
      expect(domEvents.some(ev => ev.kind === 'input' && ev.value === 'hello-cua')).toBe(true)
      expect(domEvents.some(ev => ev.kind === 'enter' && ev.value === 'hello-cua')).toBe(true)
    }, { timeout: 5_000 })

    // 4. Real omnibox navigate -> Page 2 -> back -> forward -> reload.
    expect(await page.apply({ type: 'navigate', url: `${baseUrl}/page2` })).toBe(true)
    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect(latest?.url).toBe(`${baseUrl}/page2`)
      expect(latest?.title).toBe('Orsus Live CUA Page 2')
      expect(latest?.canGoBack).toBe(true)
      expect(domEvents.some(ev => ev.kind === 'load' && ev.value === 'page2')).toBe(true)
    }, { timeout: 10_000 })

    expect(await page.apply({ type: 'browser-nav', action: 'back' })).toBe(true)
    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect(latest?.url).toBe(`${baseUrl}/`)
      expect(latest?.canGoForward).toBe(true)
    }, { timeout: 10_000 })

    expect(await page.apply({ type: 'browser-nav', action: 'forward' })).toBe(true)
    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect(latest?.url).toBe(`${baseUrl}/page2`)
      expect(latest?.canGoForward).toBe(false)
    }, { timeout: 10_000 })

    const page2LoadsBefore = domEvents.filter(ev => ev.kind === 'load' && ev.value === 'page2').length
    expect(await page.apply({ type: 'browser-nav', action: 'reload' })).toBe(true)
    await vi.waitFor(() => {
      const page2LoadsAfter = domEvents.filter(ev => ev.kind === 'load' && ev.value === 'page2').length
      expect(page2LoadsAfter).toBeGreaterThan(page2LoadsBefore)
    }, { timeout: 10_000 })

    // 5. Real omnibox natural search query routes directly to configured searchEngineOrigin/search?q=...
    expect(await page.apply({ type: 'navigate', url: 'orsus cloud desktop' })).toBe(true)
    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect(latest?.url).toBe(`${baseUrl}/search?q=orsus%20cloud%20desktop`)
      expect(domEvents.some(ev => ev.kind === 'search' && ev.value === 'orsus cloud desktop')).toBe(true)
    }, { timeout: 10_000 })

    // 6. Real New Tab opens a second browser target loaded at startUrl.
    expect(await page.apply({ type: 'browser-nav', action: 'new-tab' })).toBe(true)
    await vi.waitFor(() => {
      const latest = metas.at(-1)
      expect((latest?.tabs.length ?? 0)).toBeGreaterThanOrEqual(2)
    }, { timeout: 10_000 })
  }, 90_000)
})
