/**
 * Start a packaged Desktop app in a fresh profile and check that the operating system shows one of its windows,
 * and that a second launch keeps it instead of leaving only a process behind.
 *
 * On Windows it first runs the computer-use check of the packaged screen driver without a window, and fails when
 * the native parts do not load. Steps that need a signed-in desktop are only reported.
 *
 * Windows also starts it the way a hidden script does: there the first show command of a process is replaced by
 * the launcher's, so the window appears only when the app notices and repeats it.
 *
 * The check opens real windows and registers the `orsus:` protocol, so it belongs on a release runner.
 *
 * Usage:
 *   node apps/desktop/scripts/smoke-packaged-window.mjs [--target-dir <target>] [--app-path <path>]
 */

import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { resolvePackagedTargetLayout } from './cua-release-smoke.mjs'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

const run = promisify(execFile)
const WINDOW_DEADLINE_MS = 120_000
const SECOND_LAUNCH_DEADLINE_MS = 60_000
const OUTPUT_TAIL = 4_000

/**
 * Counts the on-screen windows of one process; reading them needs no screen-recording permission. The height leaves
 * out the menu bar and keeps the small preview that Stage Manager shows for an app in the background.
 */
const MACOS_WINDOWS = `ObjC.import('CoreGraphics'); ObjC.bindFunction('CFMakeCollectable', ['id', ['void *']]);
function run(argv) {
  const all = ObjC.deepUnwrap($.CFMakeCollectable($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
  return String(all.filter(w => String(w.kCGWindowOwnerPID) === argv[0] && w.kCGWindowLayer === 0 && w.kCGWindowBounds.Height > 100).length);
}`

/** @returns {Promise<boolean>} Whether the process owns a visible top-level window. */
async function showsWindow(pid) {
  if (process.platform === 'win32') {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${String(pid)}).MainWindowHandle.ToInt64()`], { timeout: 30_000, windowsHide: true })
    return Number(stdout.trim()) !== 0
  }
  const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', MACOS_WINDOWS, String(pid)], { timeout: 30_000 })
  return Number(stdout.trim()) > 0
}

function launch(executable, args, env, hidden) {
  const child = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: hidden })
  const launched = { child, output: '', exited: false }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => { launched.output = (launched.output + chunk).slice(-OUTPUT_TAIL) })
  }
  launched.exit = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => { launched.exited = true; resolve(signal ?? code) })
  })
  // Each caller observes the exit where it matters; an unobserved spawn failure surfaces through `exited`.
  launched.exit.catch(() => { launched.exited = true })
  return launched
}

async function endProcess({ child, exit, exited }) {
  if (exited) return
  if (process.platform === 'win32') {
    // taskkill also fails when one process of the tree ends by itself first; the wait below decides.
    await run('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 30_000 })
      .catch((error) => { console.warn(`window smoke: ${error.message}`) })
  } else child.kill('SIGTERM')
  const settled = await Promise.race([exit.then(() => true), delay(35_000, false, { ref: false })])
  if (!settled) child.kill('SIGKILL')
  // A surviving helper process can hold the pipes open, which would keep this script running.
  child.stdout.destroy()
  child.stderr.destroy()
  child.unref()
}

async function checkStart(executable, hidden) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-window-smoke-'))
  const env = {
    ...scrubWindowsSigningEnvironment(process.env),
    ORSUS_HOME: join(root, 'home'),
    ORSUS_DESKTOP_SEARXNG: '0',
    ORSUS_TELEMETRY_MODE: 'DISABLED',
  }
  delete env.ELECTRON_RUN_AS_NODE
  const args = [`--user-data-dir=${join(root, 'data')}`, '--use-mock-keychain']
  const label = hidden ? 'hidden launch' : 'ordinary launch'
  const startedAt = Date.now()
  const app = launch(executable, args, env, hidden)
  const waitForWindow = async (when) => {
    while (!app.exited) {
      if (await showsWindow(app.child.pid)) return
      if (Date.now() - startedAt > WINDOW_DEADLINE_MS) throw new Error(`window smoke: ${label} shows no window ${when}\n${app.output}`)
      await delay(500)
    }
    throw new Error(`window smoke: ${label} ended ${when}\n${app.output}`)
  }
  try {
    await waitForWindow('after the start')
    console.log(`window smoke: ${label} shows a window after ${String(Date.now() - startedAt)} ms`)
    const second = launch(executable, args, env, false)
    try {
      const ended = await Promise.race([second.exit.then(() => true), delay(SECOND_LAUNCH_DEADLINE_MS, false, { ref: false })])
      if (!ended) throw new Error(`window smoke: the second launch did not hand over to the running app\n${second.output}`)
    } finally { await endProcess(second) }
    await waitForWindow('after a second launch')
    console.log(`window smoke: ${label} keeps its window after a second launch`)
  } finally {
    await endProcess(app)
    // Windows can keep files of an ended process locked; the runner discards its temporary folder anyway.
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
      .catch((error) => { console.warn(`window smoke: temporary profile left at ${root}: ${error.message}`) })
  }
}

/** A load failure names files; the account name in their paths stays out of the log. */
function withoutUser(text) {
  return String(text ?? '').replace(/([\\/]Users[\\/])[^\\/'"]+/giu, '$1<user>').trim().slice(-2000)
}

/**
 * Load the packaged screen driver the way the Desktop Host does (bundled Node, unpacked files), run its check and
 * print the steps as JSON.
 */
async function checkScreenControl(resourcesPath) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-screen-smoke-'))
  const node = join(resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
  const driver = pathToFileURL(join(resourcesPath, 'app.asar.unpacked', 'orsus', 'node_modules', '@moonweaveai',
    'orsus-experimental-computer-use-host-screen', 'lib', 'index.js')).href
  const script = join(root, 'screen-check.mjs')
  await writeFile(script, `
    const screen = await import(${JSON.stringify(driver)})
    const config = screen.resolveConfig()
    const backend = screen.createWindowsHostScreenDriver(config)
    try {
      console.log(JSON.stringify(await screen.selfTestHostScreen(backend, config)))
    } finally {
      await backend.dispose()
    }
  `)
  try {
    const env = scrubWindowsSigningEnvironment(process.env)
    delete env.ELECTRON_RUN_AS_NODE
    // The release log is public: it gets step names and codes, never window titles or user names.
    const { stdout } = await run(node, ['--expose-internals', script], { env, timeout: 120_000, windowsHide: true })
      .catch((error) => {
        throw new Error(`window smoke: the screen check did not run (${String(error.code ?? error.signal)}): ${withoutUser(error.stderr)}`)
      })
    const steps = JSON.parse(stdout.trim().split('\n').at(-1))
    for (const step of steps) {
      console.log(`window smoke: screen control ${step.id}: ${step.ok ? 'ok' : step.code}`)
    }
    const load = steps.find(step => step.id === 'load')
    if (load === undefined || (!load.ok && load.code === 'HELPER_UNAVAILABLE')) {
      throw new Error(`window smoke: the packaged screen driver or koffi did not load: ${withoutUser(load?.detail) || 'no result'}`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const { values } = parseArgs({
  args: process.argv.slice(2).filter(arg => arg !== '--'),
  options: { 'target-dir': { type: 'string' }, 'app-path': { type: 'string' } },
  allowPositionals: false,
})
const layout = resolvePackagedTargetLayout({ targetDir: values['target-dir'], appPath: values['app-path'] })
if (layout.platform !== process.platform || process.platform === 'linux') {
  throw new Error(`window smoke: cannot check ${layout.targetDir} on ${process.platform}`)
}
const executable = process.platform === 'win32'
  ? join(layout.appPath, 'Orsus.exe')
  : join(layout.appPath, 'Contents', 'MacOS', 'Orsus')
if (process.platform === 'win32') await checkScreenControl(layout.resourcesPath)
await checkStart(executable, false)
if (process.platform === 'win32') await checkStart(executable, true)
