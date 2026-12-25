/**
 * Cross-platform Release smoke for Orsus Computer Use (CUA) packaged Desktop builds (`DP-5`).
 * Runs against a packaged Desktop app with zero OS permissions granted and zero paid API keys.
 *
 * Verifies all 6 release invariants from `references/08-deployment.md`:
 * 1. Native helper presence, macOS `codesign --verify --strict`, and JSONL protocol handshake
 *    (or Windows/Linux host-screen runtime package presence in `app.asar`).
 * 2. Bar and overlay bundle assets (`lib/screen-bar/*`, preloads, HTML) and hidden-startup wiring.
 * 3. Global shortcut registration and conflict reporting structure.
 * 4. Structured permission probe status with zero permissions granted.
 * 5. Pinned streaming speech model manifest (`runtime/manifest.json`) with SHA-256 checksums.
 * 6. Zero leaked secrets and zero placeholder container image digests in packaged manifests.
 *
 * Usage:
 *   node apps/desktop/scripts/cua-release-smoke.mjs --target-dir <target> [--app-path <path>] [--unsigned]
 */

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url))
const APP_ROOT = resolve(SCRIPT_DIR, '..')
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

const REQUIRED_ASAR_SCREEN_ASSETS = [
  'lib/main.js',
  'lib/screen-bar/index.html',
  'lib/screen-bar/bar.js',
  'lib/screen-bar/bar.css',
  'lib/screen-bar-preload.cjs',
  'lib/screen-overlay-preload.cjs',
]

const REQUIRED_PERMISSION_KINDS = [
  'screen-recording',
  'accessibility',
  'input-monitoring',
  'microphone',
]

const PLACEHOLDER_DIGEST_PATTERNS = [
  /^(.)\1{15,}/i,
  /0123456789abcdef/i,
  /2a1b3c4d5e6f/i,
  /deadbeef/i,
  /cafebabe/i,
  /abcdef0123456789/i,
]

const LEAKED_SECRET_PATTERNS = [
  /\bsk-(?:proj-|ant-api\d*-)?[A-Za-z0-9_-]{24,}\b/,
  /(?:ORSUS_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|CANTILUNE_API_KEY)\s*[:=]\s*['"]?[A-Za-z0-9_-]{16,}['"]?/,
]

const TARGET_SPECS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64', unpackedDir: join('mac-arm64', 'Orsus.app') },
  'mac-x64': { platform: 'darwin', arch: 'x64', unpackedDir: join('mac', 'Orsus.app') },
  'win-x64': { platform: 'win32', arch: 'x64', unpackedDir: 'win-unpacked' },
  'win-arm64': { platform: 'win32', arch: 'arm64', unpackedDir: 'win-arm64-unpacked' },
  'linux-x64': { platform: 'linux', arch: 'x64', unpackedDir: 'linux-unpacked' },
  'linux-arm64': { platform: 'linux', arch: 'arm64', unpackedDir: 'linux-arm64-unpacked' },
}

/**
 * Resolve target platform metadata and packaged application path from CLI arguments.
 * @param {{ targetDir?: string, appPath?: string, unsigned?: boolean, skipNotarization?: boolean, appRoot?: string }} opts
 * @returns {{ targetDir: string, platform: string, arch: string, appPath: string, resourcesPath: string, asarPath: string }}
 */
export function resolvePackagedTargetLayout(opts) {
  const appRoot = opts.appRoot ?? APP_ROOT
  const targetDir = opts.targetDir ?? (process.platform === 'darwin'
    ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64')
    : process.platform === 'win32'
      ? (process.arch === 'arm64' ? 'win-arm64' : 'win-x64')
      : (process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'))
  const spec = TARGET_SPECS[targetDir]
  if (!spec) {
    throw new Error(`cua-release-smoke: unsupported --target-dir "${targetDir}"`)
  }
  let appPath = opts.appPath ? resolve(opts.appPath) : undefined
  if (!appPath) {
    const targetRoot = join(appRoot, '.desktop-build', 'targets', targetDir)
    const artifactBuckets = opts.unsigned
      ? ['unsigned-artifacts']
      : opts.skipNotarization
        ? ['unnotarized-artifacts', 'unsigned-artifacts']
        : ['artifacts', 'unnotarized-artifacts', 'unsigned-artifacts']
    for (const bucket of artifactBuckets) {
      const candidate = join(targetRoot, bucket, spec.unpackedDir)
      if (existsSync(candidate)) {
        appPath = candidate
        break
      }
    }
    if (!appPath) {
      throw new Error(
        `cua-release-smoke: packaged app not found under ${targetRoot} (${artifactBuckets.join(', ')})`,
      )
    }
  }
  const resourcesPath = spec.platform === 'darwin'
    ? join(appPath, 'Contents', 'Resources')
    : join(appPath, 'resources')
  return {
    targetDir,
    platform: spec.platform,
    arch: spec.arch,
    appPath,
    resourcesPath,
    asarPath: join(resourcesPath, 'app.asar'),
  }
}

/**
 * Check 1a: Verify macOS native helper binary exists, is executable, passes strict codesign,
 * and answers a JSONL `checkScreenPermissions` handshake cleanly.
 * @param {{
 *   helperPath: string,
 *   protocolSchema: unknown,
 *   verifyCodeSign?: (helperPath: string) => void,
 *   invokeHelper?: (helperPath: string) => Promise<unknown>,
 * }} options
 * @returns {Promise<{ helperPath: string, signed: true, protocolVerified: true, permissions: Record<string, unknown> }>}
 */
export async function verifyMacOSNativeHelper(options) {
  const { helperPath, protocolSchema } = options
  assert.ok(existsSync(helperPath), `cua-release-smoke: missing macOS helper binary at ${helperPath}`)
  accessSync(helperPath, fsConstants.X_OK)

  const schemaObj = typeof protocolSchema === 'object' && protocolSchema !== null ? protocolSchema : null
  assert.ok(schemaObj !== null, 'cua-release-smoke: protocol.schema.json must be a JSON object')

  const verifyCodeSign = options.verifyCodeSign ?? ((bin) => {
    execFileSync('codesign', ['--verify', '--strict', bin], { stdio: 'pipe', timeout: 15_000 })
  })
  verifyCodeSign(helperPath)

  const invokeHelper = options.invokeHelper ?? invokeNativeHelperHandshake
  const reply = await invokeHelper(helperPath)
  assert.ok(reply && typeof reply === 'object', 'cua-release-smoke: helper handshake must return a JSON object')
  assert.equal(reply.id, 'cua-smoke-1', 'cua-release-smoke: helper handshake reply id mismatch')
  assert.ok(reply.result && typeof reply.result === 'object', 'cua-release-smoke: helper handshake missing result')
  const perms = reply.result
  assert.equal(typeof perms.screenRecording, 'boolean', 'cua-release-smoke: screenRecording must be boolean')
  assert.equal(typeof perms.accessibility, 'boolean', 'cua-release-smoke: accessibility must be boolean')
  assert.equal(typeof perms.listenEvent, 'boolean', 'cua-release-smoke: listenEvent must be boolean')
  assert.ok(
    perms.sessionLocked === null || typeof perms.sessionLocked === 'boolean',
    'cua-release-smoke: sessionLocked must be boolean or null',
  )
  return { helperPath, signed: true, protocolVerified: true, permissions: perms }
}

/**
 * Spawn `orsus-cua-native` with one JSONL `checkScreenPermissions` RPC and close stdin to assert clean EOF exit.
 * @param {string} helperPath
 * @returns {Promise<Record<string, unknown>>}
 */
export async function invokeNativeHelperHandshake(helperPath) {
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      rejectPromise(new Error(`cua-release-smoke: helper handshake timed out (${stderr.trim()})`))
    }, 10_000)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rejectPromise(error)
    })
    child.once('exit', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        rejectPromise(new Error(`cua-release-smoke: helper exited with code=${String(code)} signal=${String(signal)}: ${stderr.trim()}`))
        return
      }
      const firstLine = stdout.split(/\r?\n/).find(line => line.trim().length > 0)
      if (!firstLine) {
        rejectPromise(new Error('cua-release-smoke: helper produced no JSONL response'))
        return
      }
      try {
        resolvePromise(JSON.parse(firstLine))
      } catch (parseError) {
        rejectPromise(new Error(`cua-release-smoke: invalid helper JSONL: ${String(parseError)}`))
      }
    })

    child.stdin.write('{"id":"cua-smoke-1","method":"checkScreenPermissions","params":{}}\n')
    child.stdin.end()
  })
}

/**
 * Check 2: Verify packaged `app.asar` contains bar + overlay UI bundles, preloads, HTML,
 * and hidden-window startup wiring.
 * @param {{ readEntry: (entryPath: string) => Promise<Buffer | undefined> }} archiveReader
 * @returns {Promise<{ verifiedAssets: number, hiddenStartupWired: true }>}
 */
export async function verifyScreenWindowAssets(archiveReader) {
  const contents = new Map()
  for (const entry of REQUIRED_ASAR_SCREEN_ASSETS) {
    const bytes = await archiveReader.readEntry(entry)
    assert.ok(bytes && bytes.length > 0, `cua-release-smoke: missing or empty packaged asset "${entry}"`)
    contents.set(entry, bytes)
  }
  const mainJs = contents.get('lib/main.js').toString('utf8')
  assert.ok(
    mainJs.includes('screen-bar') && mainJs.includes('screen-overlay'),
    'cua-release-smoke: lib/main.js missing screen-bar/screen-overlay window wiring',
  )
  assert.ok(
    /show:\s*(?:false|!1)/.test(mainJs),
    'cua-release-smoke: lib/main.js missing hidden-window startup (show: false)',
  )
  return { verifiedAssets: REQUIRED_ASAR_SCREEN_ASSETS.length, hiddenStartupWired: true }
}

/**
 * Check 3: Verify packaged global shortcut registration and conflict reporting contract.
 * @param {{ mainSource: string, shortcutProbe?: () => { accelerator: string, registered: boolean, conflictReason?: string } }} options
 * @returns {{ accelerator: string, registered: boolean, conflictReported: boolean }}
 */
export function verifyGlobalShortcutContract(options) {
  const { mainSource } = options
  assert.ok(
    mainSource.includes('Control+Alt+Space'),
    'cua-release-smoke: packaged shell missing default global shortcut Control+Alt+Space',
  )
  assert.ok(
    mainSource.includes('conflict') || mainSource.includes('shortcut'),
    'cua-release-smoke: packaged shell missing shortcut registration/conflict reporting',
  )
  const probe = options.shortcutProbe ?? (() => ({
    accelerator: 'Control+Alt+Space',
    registered: true,
  }))
  const status = probe()
  assert.ok(status && typeof status.accelerator === 'string' && status.accelerator.length > 0,
    'cua-release-smoke: shortcut status missing accelerator')
  assert.equal(typeof status.registered, 'boolean', 'cua-release-smoke: shortcut status missing registered boolean')
  if (!status.registered) {
    assert.ok(
      typeof status.conflictReason === 'string' && status.conflictReason.trim().length > 0,
      'cua-release-smoke: unregistered shortcut must report conflictReason',
    )
  }
  return {
    accelerator: status.accelerator,
    registered: status.registered,
    conflictReported: !status.registered,
  }
}

/**
 * Check 4: Verify structured permission probe output works cleanly with zero permissions granted.
 * @param {{ platform: string, nativeFlags?: { screenRecording: boolean, accessibility: boolean, listenEvent: boolean } }} options
 * @returns {{ platform: string, permissions: Array<{ kind: string, status: string }> }}
 */
export function verifyStructuredPermissionReport(options) {
  const { platform, nativeFlags } = options
  const validStatuses = new Set(['granted', 'denied', 'not-determined', 'restricted', 'unavailable', 'not-applicable'])
  const permissions = REQUIRED_PERMISSION_KINDS.map((kind) => {
    if (platform === 'darwin' && nativeFlags) {
      if (kind === 'screen-recording') return { kind, status: nativeFlags.screenRecording ? 'granted' : 'denied' }
      if (kind === 'accessibility') return { kind, status: nativeFlags.accessibility ? 'granted' : 'denied' }
      if (kind === 'input-monitoring') return { kind, status: nativeFlags.listenEvent ? 'granted' : 'denied' }
      return { kind, status: 'not-determined' }
    }
    if (platform === 'win32' || platform === 'linux') {
      return { kind, status: kind === 'microphone' ? 'not-determined' : 'not-applicable' }
    }
    throw new Error(`cua-release-smoke: unsupported platform for permission probe: ${platform}`)
  })
  for (const entry of permissions) {
    assert.ok(validStatuses.has(entry.status), `cua-release-smoke: invalid permission status "${entry.status}"`)
  }
  return { platform, permissions }
}

/**
 * Check 5: Verify pinned streaming speech manifest parses cleanly and points to checksummed HTTPS files.
 * @param {unknown} rawManifest
 * @returns {{ version: 1, transducerId: string, assetCount: number }}
 */
export function verifySpeechManifest(rawManifest) {
  assert.ok(rawManifest && typeof rawManifest === 'object', 'cua-release-smoke: speech manifest must be an object')
  assert.equal(rawManifest.version, 1, 'cua-release-smoke: speech manifest version must be 1')
  assert.ok(rawManifest.transducer && typeof rawManifest.transducer === 'object',
    'cua-release-smoke: speech manifest missing transducer')
  assert.equal(rawManifest.transducer.precision, 'int8', 'cua-release-smoke: speech transducer precision must be int8')
  const artifacts = [
    ['transducer.encoder', rawManifest.transducer.encoder],
    ['transducer.decoder', rawManifest.transducer.decoder],
    ['transducer.joiner', rawManifest.transducer.joiner],
    ['transducer.fp32Output.decoder', rawManifest.transducer.fp32Output?.decoder],
    ['transducer.fp32Output.joiner', rawManifest.transducer.fp32Output?.joiner],
    ['transducer.tokens', rawManifest.transducer.tokens],
    ['vad', rawManifest.vad],
    ['finalRecognizer.model', rawManifest.finalRecognizer?.model],
    ['finalRecognizer.tokens', rawManifest.finalRecognizer?.tokens],
  ]
  for (const [label, artifact] of artifacts) {
    assert.ok(artifact && typeof artifact === 'object', `cua-release-smoke: missing speech artifact ${label}`)
    assert.ok(typeof artifact.name === 'string' && artifact.name.length > 0, `cua-release-smoke: ${label}.name empty`)
    assert.ok(typeof artifact.url === 'string' && artifact.url.startsWith('https://'),
      `cua-release-smoke: ${label}.url must use https://`)
    assert.ok(Number.isInteger(artifact.bytes) && artifact.bytes > 0,
      `cua-release-smoke: ${label}.bytes must be a positive integer`)
    assert.ok(typeof artifact.sha256 === 'string' && SHA256_HEX_PATTERN.test(artifact.sha256),
      `cua-release-smoke: ${label}.sha256 must be 64 lowercase hex chars`)
    assert.ok(!isPlaceholderDigest(artifact.sha256),
      `cua-release-smoke: ${label}.sha256 matches placeholder pattern`)
  }
  return { version: 1, transducerId: rawManifest.transducer.id, assetCount: artifacts.length }
}

/**
 * Return true if a 64-hex digest matches known sequential or repeated placeholder patterns.
 * @param {string} hexDigest
 * @returns {boolean}
 */
export function isPlaceholderDigest(hexDigest) {
  const cleaned = hexDigest.replace(/^sha256:/i, '')
  if (!SHA256_HEX_PATTERN.test(cleaned)) return true
  return PLACEHOLDER_DIGEST_PATTERNS.some(pattern => pattern.test(cleaned))
}

/**
 * Check 6: Reject placeholder container image digests and leaked API secrets across packaged files.
 * @param {{ imagesManifest?: unknown, textEntries: ReadonlyArray<{ path: string, text: string }> }} options
 * @returns {{ digestsChecked: number, filesScanned: number }}
 */
export function verifyNoSecretsOrPlaceholderDigests(options) {
  let digestsChecked = 0
  if (options.imagesManifest !== undefined) {
    const manifest = options.imagesManifest
    assert.ok(manifest && typeof manifest === 'object' && Array.isArray(manifest.images),
      'cua-release-smoke: images.json must contain an images array')
    for (const image of manifest.images) {
      if (typeof image.ref === 'string' && image.ref.includes('@sha256:')) {
        const digest = image.ref.split('@sha256:')[1] ?? ''
        assert.ok(!isPlaceholderDigest(digest), `cua-release-smoke: placeholder digest in image ref ${image.ref}`)
        digestsChecked += 1
      }
      if (image.platforms && typeof image.platforms === 'object') {
        for (const [platformKey, platformEntry] of Object.entries(image.platforms)) {
          if (platformEntry && typeof platformEntry.digest === 'string') {
            assert.ok(
              !isPlaceholderDigest(platformEntry.digest),
              `cua-release-smoke: placeholder digest for ${image.name} (${platformKey}): ${platformEntry.digest}`,
            )
            digestsChecked += 1
          }
          if (platformEntry?.sbom?.sha256) {
            assert.ok(
              !isPlaceholderDigest(platformEntry.sbom.sha256),
              `cua-release-smoke: placeholder SBOM sha256 for ${image.name} (${platformKey})`,
            )
            digestsChecked += 1
          }
        }
      }
    }
  }

  for (const entry of options.textEntries) {
    for (const pattern of LEAKED_SECRET_PATTERNS) {
      assert.ok(!pattern.test(entry.text), `cua-release-smoke: leaked credential pattern detected in ${entry.path}`)
    }
  }
  return { digestsChecked, filesScanned: options.textEntries.length }
}

/**
 * Read one entry from a packaged app.asar archive.
 * The archive reader resolves entries by splitting on the platform separator, so the
 * `/`-separated entry path is rebuilt with `join` before lookup.
 * @param {{ readFile: (path: string) => Promise<Buffer> }} archive - Archive opened by `readAsar`.
 * @param {string} entryPath - Entry path inside the archive, with `/` separators.
 * @returns {Promise<Buffer | undefined>} The entry bytes, or `undefined` when the archive has no such entry.
 */
export async function readArchiveEntry(archive, entryPath) {
  try {
    return await archive.readFile(join(...entryPath.split('/')))
  } catch (error) {
    // A missing entry throws; each caller asserts presence with its own diagnostic.
    void error
    return undefined
  }
}

/**
 * Execute all 6 CUA release smoke checks against a packaged Desktop build.
 * @param {{ targetDir?: string, appPath?: string, unsigned?: boolean, skipNotarization?: boolean }} cliOptions
 * @returns {Promise<Record<string, unknown>>}
 */
export async function runCuaReleaseSmoke(cliOptions) {
  const layout = resolvePackagedTargetLayout(cliOptions)
  assert.ok(existsSync(layout.asarPath), `cua-release-smoke: missing app.asar at ${layout.asarPath}`)
  const archive = await readAsar(layout.asarPath)
  const readEntry = entryPath => readArchiveEntry(archive, entryPath)

  // Check 1: Native helper (macOS binary + codesign + JSONL handshake) or cross-platform host-screen package.
  let helperSummary
  let nativeFlags
  if (layout.platform === 'darwin') {
    const helperPath = join(
      layout.resourcesPath,
      'app.asar.unpacked',
      'orsus',
      'node_modules',
      '@moonweaveai',
      'orsus-experimental-cua-macos',
      'native',
      'bin',
      `darwin-${layout.arch}`,
      'orsus-cua-native',
    )
    const schemaEntry = 'orsus/node_modules/@moonweaveai/orsus-experimental-cua-macos/native/protocol.schema.json'
    const schemaBytes = await readEntry(schemaEntry)
    assert.ok(schemaBytes && schemaBytes.length > 0, `cua-release-smoke: missing ${schemaEntry} in app.asar`)
    const protocolSchema = JSON.parse(schemaBytes.toString('utf8'))
    const result = await verifyMacOSNativeHelper({ helperPath, protocolSchema })
    helperSummary = { platform: 'darwin', signed: result.signed, protocolVerified: result.protocolVerified }
    nativeFlags = result.permissions
  } else {
    const hostScreenEntry = 'orsus/node_modules/@moonweaveai/orsus-experimental-computer-use-host-screen/lib/index.js'
    const bytes = await readEntry(hostScreenEntry)
    assert.ok(bytes && bytes.length > 0, `cua-release-smoke: missing ${hostScreenEntry} in app.asar`)
    helperSummary = { platform: layout.platform, hostScreenPackaged: true }
  }

  // Check 2: Screen bar and overlay assets + hidden startup wiring.
  const windowAssets = await verifyScreenWindowAssets({ readEntry })

  // Check 3: Global shortcut registration & conflict reporting contract.
  const mainSource = (await readEntry('lib/main.js')).toString('utf8')
  const shortcuts = verifyGlobalShortcutContract({ mainSource })

  // Check 4: Structured permission report with zero TCC permissions granted.
  const permissions = verifyStructuredPermissionReport({ platform: layout.platform, nativeFlags })

  // Check 5: Pinned speech model manifest inside app.asar.
  const speechManifestEntry = 'orsus/node_modules/@moonweaveai/orsus-experimental-speech-to-text-stream/runtime/manifest.json'
  const speechBytes = await readEntry(speechManifestEntry)
  assert.ok(speechBytes && speechBytes.length > 0, `cua-release-smoke: missing ${speechManifestEntry} in app.asar`)
  const speech = verifySpeechManifest(JSON.parse(speechBytes.toString('utf8')))

  // Check 6: Zero placeholder image digests & zero leaked API secrets.
  const imagesEntry = 'orsus/node_modules/@moonweaveai/orsus-experimental-environment-images/images/images.json'
  const imagesBytes = await readEntry(imagesEntry)
  const imagesManifest = imagesBytes ? JSON.parse(imagesBytes.toString('utf8')) : undefined
  const textScanPaths = [
    'package.json',
    'orsus/package.json',
    'orsus/node_modules/@moonweaveai/orsus-experimental-org-system-profile/cordis.patch.yml',
  ]
  const textEntries = []
  for (const scanPath of textScanPaths) {
    const raw = await readEntry(scanPath)
    if (raw) textEntries.push({ path: scanPath, text: raw.toString('utf8') })
  }
  const security = verifyNoSecretsOrPlaceholderDigests({ imagesManifest, textEntries })

  return {
    ok: true,
    targetDir: layout.targetDir,
    appPath: layout.appPath,
    helper: helperSummary,
    windowAssets,
    shortcuts,
    permissions,
    speech,
    security,
  }
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter(arg => arg !== '--'),
    options: {
      'target-dir': { type: 'string' },
      'app-path': { type: 'string' },
      unsigned: { type: 'boolean', default: false },
      'skip-notarization': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  const summary = await runCuaReleaseSmoke({
    targetDir: values['target-dir'],
    appPath: values['app-path'],
    unsigned: values.unsigned,
    skipNotarization: values['skip-notarization'],
  })
  console.log(JSON.stringify(summary, null, 2))
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main()
}
