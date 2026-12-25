/** Validate the assembled application, including the feed worker and native Office conversion. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { desktopArtifactOutput, desktopTargetPlatform, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { desktopNodeEnvironment } from '../src/node-environment.ts'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { startDesktopSearxng } from '../src/searxng-service.ts'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { resolveMacOSSigningEnvironment } from './desktop-release-environment.mjs'
import { verifyMessageRuntime } from './message-runtime-payload.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({
  args: process.argv.slice(2).filter(arg => arg !== '--'),
  options: {
    unsigned: { type: 'boolean', default: false },
    'skip-notarization': { type: 'boolean', default: false },
    'fast-smoke': { type: 'boolean', default: false },
  },
  allowPositionals: false,
})
const target = resolveDesktopBuildTarget()
const { platform, arch } = desktopTargetPlatform(target)
const windows = platform === 'win32'
const darwin = platform === 'darwin'
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const application = windows
  ? join(artifacts, arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked')
  : darwin
    ? join(artifacts, arch === 'arm64' ? 'mac-arm64' : 'mac', 'Orsus.app', 'Contents')
    : join(artifacts, arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked')
const resources = join(application, darwin ? 'Resources' : 'resources')
const executable = windows ? join(application, 'Orsus.exe') : darwin ? join(application, 'MacOS', 'Orsus') : join(application, 'orsus')
const archivePath = join(resources, 'app.asar')
const descriptor = await verifyDesktopRuntime(paths.orsus, readDesktopRuntime(paths.orsus).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(application)
if (darwin) await verifyMessageRuntime(join(resources, 'runtime', 'messages'), arch,
  values.unsigned ? undefined : resolveMacOSSigningEnvironment(process.env))
const archive = await readAsar(archivePath)
const messagesProfile = join('orsus', 'node_modules', '@moonweaveai', 'orsus-experimental-messages-profile', 'cordis.patch.yml')
if ((await archive.readFile(messagesProfile)).length === 0) {
  throw new Error('desktop messages: empty optional profile patch')
}
if (darwin) {
  const preparation = join('node_modules', '@moonweaveai', 'orsus-experimental-messages', 'native', 'qq')
  for (const file of ['prepare_macos.py', 'entry.cjs']) {
    const path = join(preparation, file)
    const bytes = await readFile(join(`${archivePath}.unpacked`, 'orsus', path))
    if (bytes.length === 0 || !bytes.equals(await readFile(join(paths.orsus, path)))) {
      throw new Error(`desktop messages: QQ preparation file changed during packaging: ${file}`)
    }
  }
}
for (const entry of [
  'lib/feed-worker.js',
  'node_modules/@jackwener/opencli/package.json',
  'node_modules/@wppconnect/wa-js/LICENSE',
  'node_modules/@wppconnect/wa-js/dist/wppconnect-wa.js',
  'node_modules/@wppconnect/wa-js/dist/wppconnect-wa.js.LICENSE.txt',
  'node_modules/@moonweaveai/orsus-feed-collector/lib/types/desktop-provider.js',
  'node_modules/@moonweaveai/orsus-http-proxy/lib/index.js',
  'node_modules/@moonweaveai/orsus-llm/lib/index.js',
  'node_modules/@moonweaveai/orsus-timeout/lib/index.js',
  'node_modules/@moonweaveai/orsus-web/lib/index.js',
]) {
  if ((await archive.readFile(join(...entry.split('/')))).length === 0) {
    throw new Error(`desktop package: empty bundled feed file ${entry}`)
  }
}
// Exercise feed dependencies and worker startup without a browser or provider request.
await promisify(execFile)(executable, ['--input-type=module', '--eval', `
  import { readFile, realpath } from 'node:fs/promises'
  import { once } from 'node:events'
  import { createRequire } from 'node:module'
  import { dirname, isAbsolute, join, relative, sep } from 'node:path'
  import { pathToFileURL } from 'node:url'
  import { Worker } from 'node:worker_threads'
  const entry = pathToFileURL(process.argv[1])
  const sdk = await readFile(createRequire(entry).resolve('@wppconnect/wa-js'), 'utf8')
  if (!sdk.includes('self.WPP=')) throw new Error('Invalid packaged WhatsApp Web SDK')
  const archivePath = await realpath(dirname(dirname(process.argv[1])))
  const collectorPath = join(archivePath, 'node_modules', '@moonweaveai', 'orsus-feed-collector', 'package.json')
  const require = createRequire(pathToFileURL(collectorPath))
  const manifestPath = require.resolve('postal-mime/package.json')
  const manifestLocation = relative(archivePath, manifestPath)
  if (!manifestLocation || isAbsolute(manifestLocation) || manifestLocation.split(sep)[0] === '..') {
    throw new Error('Packaged feed worker resolved the MIME parser outside the archive')
  }
  const manifest = require(manifestPath)
  if (manifest.version !== require(collectorPath).dependencies['postal-mime']) {
    throw new Error('Unexpected packaged MIME parser version')
  }
  if (!(await readFile(join(dirname(manifestPath), 'LICENSE.txt'), 'utf8')).trim()) {
    throw new Error('Empty packaged MIME parser license')
  }
  const { default: PostalMime } = await import(pathToFileURL(join(dirname(manifestPath), manifest.exports['.'].import)).href)
  const parsed = await PostalMime.parse([
    'From: smoke@example.test', 'Subject: Packaged MIME', 'Content-Type: text/plain; charset=UTF-8', '', 'Packaged body',
  ].join(String.fromCharCode(13, 10)))
  if (parsed.subject !== 'Packaged MIME' || parsed.text?.trim() !== 'Packaged body') {
    throw new Error('Packaged MIME parser did not decode the fixture')
  }
  const rssManifestPath = require.resolve('feedsmith/package.json')
  const rssManifestLocation = relative(archivePath, rssManifestPath)
  if (!rssManifestLocation || isAbsolute(rssManifestLocation) || rssManifestLocation.split(sep)[0] === '..') {
    throw new Error('Packaged feed worker resolved the RSS parser outside the archive')
  }
  const rssEntry = require(rssManifestPath).exports['.'].import.default
  const { parseFeed } = await import(pathToFileURL(join(dirname(rssManifestPath), rssEntry)).href)
  const rss = parseFeed('<rss version="2.0"><channel><title>Archive fixture</title><link>https://example.test/</link><description>RSS fixture</description>'
    + '<item><title>Packaged RSS</title><link>https://example.test/item</link></item></channel></rss>')
  if (rss.format !== 'rss' || rss.feed.items?.[0]?.title !== 'Packaged RSS') {
    throw new Error('Packaged RSS parser did not decode the fixture')
  }
  const worker = new Worker(entry, {
    execArgv: [],
    workerData: { source: '', operation: 'F1', maxItems: 1, maxBytes: 1024, timeoutMs: 1000 },
  })
  const [result] = await once(worker, 'message')
  if (result?.status !== 'failed') throw new Error('Unexpected packaged feed worker response')
`, join(archivePath, 'lib/feed-worker.js')], {
  env: desktopNodeEnvironment(executable, undefined, { ...scrubWindowsSigningEnvironment(process.env), NODE_OPTIONS: '', NODE_PATH: '' }),
  timeout: 15_000,
  windowsHide: true,
})
const searxngScratch = await mkdtemp(join(tmpdir(), 'orsus-searxng-smoke-'))
const previousSearxngToggle = process.env.ORSUS_DESKTOP_SEARXNG
delete process.env.ORSUS_DESKTOP_SEARXNG
try {
  const searxng = await startDesktopSearxng({
    home: join(searxngScratch, 'home'),
    dataDirectory: join(searxngScratch, 'data'),
    primaryRuntime: join(resources, 'runtime', 'primary-runtime'),
    port: 0,
  })
  try {
    const configResponse = await fetch(`${searxng.origin}/config`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!configResponse.ok) {
      throw new Error(`desktop package: packaged SearXNG /config returned HTTP ${String(configResponse.status)}`)
    }
    const configBody = await configResponse.json() as { engines?: unknown }
    if (!Array.isArray(configBody.engines) || configBody.engines.length === 0) {
      throw new Error('desktop package: packaged SearXNG /config returned no engines')
    }
    console.log(`desktop package: packaged SearXNG smoke passed at ${searxng.origin}`)
  } finally {
    await searxng.stop()
  }
} finally {
  if (previousSearxngToggle === undefined) delete process.env.ORSUS_DESKTOP_SEARXNG
  else process.env.ORSUS_DESKTOP_SEARXNG = previousSearxngToggle
  await rm(searxngScratch, { recursive: true, force: true })
}
await smokePreparedRuntime(join(archivePath, 'orsus'), executable, join(resources, 'runtime'), descriptor, { fast: values['fast-smoke'] })
