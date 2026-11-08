/** Exercise an account identity in the same Electron partition across process restarts. */
import { app, BrowserWindow, session } from 'electron'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const [, , implementation, userData, phase] = process.argv
const origin = 'https://feed-probe.invalid'
app.setPath('userData', userData)
app.on('window-all-closed', () => {})

async function run() {
  const { fingerprintFeedStorage } = await import(pathToFileURL(implementation).href)
  const partition = session.fromPartition('persist:feed-storage-smoke')
  const guest = () => new BrowserWindow({
    show: false,
    webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const probe = () => fingerprintFeedStorage(guest(), origin, ['auth-key'], AbortSignal.timeout(5000))
  const seed = async value => {
    const window = guest()
    try {
      await window.loadURL('about:blank')
      const inspector = window.webContents.debugger
      inspector.attach('1.3')
      await inspector.sendCommand('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] })
      inspector.on('message', (_event, method, detail) => {
        if (method === 'Fetch.requestPaused') {
          void inspector.sendCommand('Fetch.fulfillRequest', {
            requestId: detail.requestId, responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
            body: Buffer.from('<!doctype html>').toString('base64'),
          }).catch(error => { console.error(error); window.destroy() })
        }
      })
      await window.loadURL(origin)
      await window.webContents.executeJavaScript(`localStorage.setItem('auth-key', ${JSON.stringify(value)})`)
    } finally {
      if (!window.isDestroyed()) window.destroy()
    }
  }

  if (phase === 'seed') {
    assert.equal(await probe(), null)
    await seed('fixture-account-a')
    partition.flushStorageData()
  }
  const identity = await probe()
  assert.match(identity, /^[a-f0-9]{64}$/)
  if (phase === 'restart') {
    await seed('fixture-account-b')
    assert.notEqual(await probe(), identity)
    await partition.clearData()
    assert.equal(await probe(), null)
  }
  console.log(`FEED_STORAGE_IDENTITY ${identity}`)
}

app.whenReady().then(run).then(() => { app.quit() }, error => {
  console.error(error)
  app.exit(1)
})
