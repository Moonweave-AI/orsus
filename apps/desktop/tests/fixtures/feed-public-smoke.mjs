/** Read public providers through the compiled Desktop service in a private Electron profile. */
import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const [, , implementation, userData, rawSelection] = process.argv
const selection = JSON.parse(rawSelection)
app.setPath('userData', userData)
app.setPath('sessionData', userData)
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})

async function run() {
  const { DesktopFeedBrowser } = await import(pathToFileURL(implementation).href)
  const browser = new DesktopFeedBrowser(() => undefined, {
    timeoutMs: 25_000, maxItems: 20, maxBytes: 2 * 1024 * 1024, maxReads: 1,
  })
  const owner = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  })
  owner.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await owner.loadURL('about:blank')
    const capability = browser.catalog().find(source => source.id === selection.id)
    assert.ok(capability?.publicFlows.includes(selection.flow), 'The test requires an explicitly public flow')
    const result = await browser.read(owner.webContents, selection.id, selection.flow, selection.input)
    assert.equal(result.status, 'ok', 'Public browser collection did not succeed')
    assert.ok(result.items.length > 0 && result.items.length <= 20)
    if (selection.rankLabel) {
      for (const [index, item] of result.items.entries()) {
        assert.equal(item.summary?.split('\n')[0], `${selection.rankLabel} · #${index + 1}`)
      }
    }
    const first = result.items[0]
    assert.ok(first.ref, 'Public collection must retain the item')
    const search = await browser.search(owner.webContents, {
      mode: 'collected', source: selection.id, flow: selection.flow, query: first.title.slice(0, 80), limit: 20,
    })
    assert.equal(search.status, 'ok')
    assert.ok(search.items.some(item => item.ref === first.ref), 'Collected search must return the retained identity')
    const detail = await browser.readItem(owner.webContents, first.ref)
    assert.equal(detail.status, 'ok')
    assert.equal(detail.hit.ref, first.ref)
    assert.equal(detail.hit.item.id, first.id)
    assert.ok(detail.content.kind === 'full' || (selection.summaryAccepted && detail.content.kind === 'summary'),
      'Detail must include the selected article or its publisher summary')
    assert.ok(detail.content.text.length > (selection.rankLabel ? 20 : 80))
    if (selection.checkAutomatic) {
      assert.ok(capability.autoFlows.includes(selection.flow), 'The feed must support Host collection')
      const automatic = await browser.collectForHost(selection.id, selection.flow, undefined, AbortSignal.timeout(25_000))
      assert.equal(automatic.status, 'ok', 'Automatic public browser collection did not succeed')
      assert.ok(automatic.items.length > 0 && automatic.items.length <= 20)
    }
    if (selection.query) {
      const native = await browser.search(owner.webContents, {
        mode: 'native', source: selection.id, query: selection.query, limit: 20,
      })
      assert.equal(native.status, 'ok')
      assert.ok(native.items.length > 0 && native.items.every(item => item.ref), 'Native search must retain real results')
    }
    console.log('FEED_PUBLIC_VERIFIED ' + selection.name)
  } finally {
    try { await browser.dispose() }
    finally { if (!owner.isDestroyed()) owner.destroy() }
  }
}

app.whenReady().then(run).then(() => { app.quit() }, error => {
  console.error(error)
  app.exit(1)
})
