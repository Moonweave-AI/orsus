/**
 * Runs Google's official command line tool `google-colab-cli` for one Colab connection: fetches the pinned `uv`,
 * installs the hash-pinned tool into its own environment, keeps each sign-in in a private folder of the Orsus data
 * directory, and starts every command with an argument list, a time limit, and cancellation. Proxy variables come from
 * the Host's subprocess service.
 * @module @moonweaveai/orsus-experimental-integration-apps/colab-tool
 */

import { createHash, randomUUID } from 'node:crypto'
import { access, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { IntegrationError, type IntegrationErrorCode } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { IntegrationProblem } from '@moonweaveai/orsus-experimental-integrations/types'
import { COLAB_REQUIREMENTS, UV_ASSETS, UV_VERSION, type UvAsset } from './colab-pins.ts'

/** The part of the Host's subprocess service (`ctx.subprocess`) this tool uses. */
export interface ColabSubprocess {
  spawn(spec: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly stdio: {
      readonly stdin: 'ignore' | 'pipe' | { readonly data: string }
      readonly stdout: { readonly maxBytes: number }
      readonly stderr: 'pipe' | { readonly maxBytes: number }
    }
    readonly graceMs: number
    readonly signal?: AbortSignal
    readonly env?: NodeJS.ProcessEnv
  }): {
    readonly stdin: Writable | undefined
    readonly stderr: Readable | undefined
    readonly collected: {
      readonly stdout?: { readFrom(fromByte: number): { readonly text: string } }
      readonly stderr?: { readFrom(fromByte: number): { readonly text: string } }
    }
    readonly done: Promise<{ readonly exitCode: number | null }>
    terminate(): void
  }
}

/** What the tool needs from its Host; everything but `subprocess` has a default. */
export interface ColabToolOptions {
  readonly subprocess: () => ColabSubprocess | undefined
  /** Orsus data directory; `$ORSUS_HOME` or `~/.orsus` when omitted. */
  readonly home?: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly fetch?: typeof fetch
  readonly uvAssets?: Readonly<Record<string, UvAsset>>
  /** How long a sign-in page waits for its code. */
  readonly signInMs?: number
}

/** Failures with one thing to do; the interface translates the marker in front of the message. */
const FAILURES = {
  UNSUPPORTED: ['rejected', 'Google Colab cannot be connected on this kind of computer. Use a 64-bit Windows, macOS, or Linux computer.'],
  DOWNLOAD: ['unreachable', "Orsus could not download Google's Colab tool. Check the network or proxy, then try again."],
  NO_PYTHON: ['rejected', 'Orsus could not get Python 3.12. Install Python 3.12, then try again.'],
  NETWORK: ['unreachable', 'Google Colab could not be reached. Check the network or proxy, then try again.'],
  SIGNED_OUT: ['signed-out', 'The Google Colab sign-in has ended. Sign in again.'],
  BAD_CODE: ['signed-out', 'Google did not accept the code. Press Connect Colab and use a new code.'],
  DENIED: ['forbidden', 'Google refused access to Colab. Sign in again and tick every box Google shows.'],
  NO_CCU: ['rejected', 'No Colab compute units are left. Add units in Google Colab or start a CPU runtime.'],
  ACCELERATOR: ['rejected', 'Your Colab plan cannot use this accelerator. Choose T4 or CPU.'],
  CAPACITY: ['rejected', 'Colab has no free runtime of this kind right now, or you have too many. Stop one or try again later.'],
  GONE: ['not-found', 'Colab already stopped this runtime or took it back. Start a new one.'],
  STILL_RUNNING: ['rejected', 'Orsus stopped waiting, but the code may still be running in Colab. Check the runtime before running it again.'],
  UNREADABLE: ['bad-answer', "Google's Colab tool gave an answer Orsus cannot read. Try again."],
} as const satisfies Record<string, readonly [IntegrationProblem, string]>

/** Name of one failure. */
export type ColabFailure = keyof typeof FAILURES

/**
 * Build the error for a known Colab failure.
 * @param failure - failure name.
 * @param code - integration error code.
 * @returns the typed error; its message starts with `[ORSUS_COLAB_<name>]` and quotes nothing from a program.
 */
export function colabError(failure: ColabFailure, code: IntegrationErrorCode = 'INTEGRATION_FAILED'): IntegrationError {
  const [problem, message] = FAILURES[failure]
  return new IntegrationError(`[ORSUS_COLAB_${failure}] ${message}`, code, { problem })
}

const NETWORK_TEXT = new RegExp([
  'ProxyError', 'ConnectionError', 'Connection refused', 'ConnectTimeout', 'ReadTimeout', 'Max retries',
  'SSLError', 'getaddrinfo', 'Name or service', 'Network is unreachable', 'RemoteDisconnected', 'tunnel connection failed',
  'error sending request',
].join('|'), 'i')

/** Text the tool prints when it asks for a new sign-in. */
const ASKS_SIGN_IN = 'To authorize colab-cli'

/** What the tool writes to standard output, without a line end, before it reads the code. */
const ASKS_CODE = 'Enter the authorization code: '

/**
 * Name the failure behind the output of a command that did not succeed.
 * @param output - standard output and error together.
 * @returns the failure.
 */
export function classifyColabOutput(output: string): ColabFailure {
  if (output.includes(ASKS_SIGN_IN) || /invalid_grant|\b401\b|Unauthorized/i.test(output)) return 'SIGNED_OUT'
  if (/\b403\b|Forbidden|insufficient.*scope/i.test(output)) return 'DENIED'
  if (/Backend rejected accelerator/.test(output)) return 'ACCELERATOR'
  if (/precondition failed|while allocating|Allocation request .* timed out/.test(output)) return 'CAPACITY'
  if (/Session '.*' not found|appears to be lost/.test(output)) return 'GONE'
  if (NETWORK_TEXT.test(output)) return 'NETWORK'
  return 'UNREADABLE'
}

/** Folders and programs of the tool under one Orsus data directory. */
export interface ColabLayout {
  readonly root: string
  readonly uvDir: string
  readonly environment: string
  readonly python: string
  readonly installed: string
  readonly connection: (id: string) => string
  readonly pendingRoot: string
  readonly pending: (flow: string) => string
}

/**
 * Name the folders and files of the Colab tool under the Orsus data directory.
 * @param home - Orsus data directory.
 * @param platform - operating system whose path rules apply.
 * @returns where the tool lives.
 * @throws IntegrationError when an id could leave its folder.
 */
export function colabLayout(home: string, platform: NodeJS.Platform): ColabLayout {
  const path = platform === 'win32' ? win32 : posix
  const root = path.join(home, 'colab')
  const environment = path.join(root, `cli-${createHash('sha256').update(COLAB_REQUIREMENTS).digest('hex').slice(0, 12)}`)
  const named = (folder: string) => (id: string): string => {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw colabError('UNREADABLE', 'INTEGRATION_INVALID_INPUT')
    return path.join(root, folder, id)
  }
  return {
    root,
    uvDir: path.join(root, `uv-${UV_VERSION}`),
    environment,
    python: platform === 'win32' ? path.join(environment, 'Scripts', 'python.exe') : path.join(environment, 'bin', 'python'),
    installed: path.join(environment, 'installed'),
    connection: named('connections'),
    pendingRoot: path.join(root, 'pending'),
    pending: named('pending'),
  }
}

/** Output of one finished program. */
export interface ColabRun {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
}

/** A sign-in that waits for the code of Google's page. */
interface PendingSignIn {
  finish(code: string): Promise<ColabRun>
  cancel(): void
}

const GRACE_MS = 3_000
const OUTPUT_BYTES = 400_000
const INSTALL_MS = 600_000
/** Sign-ins that wait for a code at the same time; one more ends the oldest. */
const MAX_SIGN_INS = 8

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false)

/**
 * Environment of one `colab` command: every place the tool, its keyring, and Python write to is inside `folder`, and
 * a Google credential of the person's own shell is withheld.
 * @param folder - private folder of one sign-in.
 * @param platform - operating system whose path rules apply.
 * @returns variables laid over the scrubbed Host environment.
 */
export function colabEnvironment(folder: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const path = platform === 'win32' ? win32 : posix
  const data = path.join(folder, 'data')
  return {
    HOME: folder,
    USERPROFILE: folder,
    APPDATA: data,
    LOCALAPPDATA: data,
    XDG_DATA_HOME: data,
    XDG_CONFIG_HOME: path.join(folder, 'config'),
    PYTHON_KEYRING_BACKEND: 'keyrings.alt.file.PlaintextKeyring',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONPATH: undefined,
    PYTHONHOME: undefined,
    GOOGLE_APPLICATION_CREDENTIALS: undefined,
    COLAB_CLI_PUBLIC_API: undefined,
    COLAB_CLI_REQUEST_TIMEOUT: '300',
  }
}

/** Google's command line tool, installed once and run once per command. */
export class ColabTool {
  private readonly platform: NodeJS.Platform
  private readonly layout: ColabLayout
  private readonly pending = new Map<string, PendingSignIn>()
  private readonly closed = new AbortController()
  private installing: Promise<void> | undefined
  private swept = false

  /** @param options - Host services and test substitutes. */
  constructor(private readonly options: ColabToolOptions) {
    this.platform = options.platform ?? process.platform
    const home = options.home
      ?? (process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim() || undefined)
      ?? (this.platform === 'win32' ? win32 : posix).join(homedir(), '.orsus')
    this.layout = colabLayout(home, this.platform)
  }

  /**
   * Check for a stored sign-in without reading it.
   * @param connection - connection id.
   * @returns whether a sign-in is stored for it.
   */
  signedIn(connection: string): Promise<boolean> {
    const path = this.platform === 'win32' ? win32 : posix
    return exists(path.join(this.layout.connection(connection), 'data'))
  }

  /**
   * Run one command of the tool with the sign-in of a connection.
   * @param connection - connection id.
   * @param args - arguments after `colab`.
   * @param use - cancellation, time limit, and standard input.
   * @returns the output of a successful command.
   * @throws IntegrationError with the classified failure.
   */
  async colab(
    connection: string, args: readonly string[],
    use: { readonly signal: AbortSignal; readonly limitMs: number; readonly stdin?: string },
  ): Promise<ColabRun> {
    await this.install(use.signal)
    const folder = this.layout.connection(connection)
    const limit = AbortSignal.timeout(use.limitMs)
    const run = await this.run(
      [this.layout.python, '-m', 'colab_cli.cli', ...args], folder,
      { signal: AbortSignal.any([use.signal, limit, this.closed.signal]), env: colabEnvironment(folder, this.platform), stdin: use.stdin },
    )
    if (limit.aborted) throw colabError('NETWORK')
    use.signal.throwIfAborted()
    if (run.exitCode !== 0 || run.stderr.includes(ASKS_SIGN_IN)) {
      throw colabError(classifyColabOutput(`${run.stdout}\n${run.stderr}`))
    }
    return run
  }

  /**
   * Start a sign-in and keep the program waiting for the code.
   * @param signal - cancels the start, not the wait for the code.
   * @returns the id of the sign-in and Google's page.
   */
  async beginSignIn(signal: AbortSignal): Promise<{ readonly flow: string; readonly url: string }> {
    await this.install(signal)
    // Several members can sign in at the same time; folders of sign-ins that an earlier run of Orsus left are removed.
    if (!this.swept) {
      this.swept = true
      await rm(this.layout.pendingRoot, { recursive: true, force: true })
    }
    const flow = randomUUID()
    const folder = this.layout.pending(flow)
    await this.prepare(folder)
    const stop = new AbortController()
    const expiry = setTimeout(() => { stop.abort() }, this.options.signInMs ?? 600_000)
    expiry.unref()
    const child = this.subprocess().spawn({
      argv: [this.layout.python, '-m', 'colab_cli.cli', 'usage'],
      cwd: folder,
      stdio: { stdin: 'pipe', stdout: { maxBytes: OUTPUT_BYTES }, stderr: 'pipe' },
      graceMs: GRACE_MS,
      signal: AbortSignal.any([stop.signal, this.closed.signal]),
      env: colabEnvironment(folder, this.platform),
    })
    let errors = ''
    let announce = (_url: string): void => {}
    const announced = new Promise<string>((resolve) => { announce = resolve })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      errors = (errors + chunk).slice(-OUTPUT_BYTES)
      const url = /^\s*(https:\/\/accounts\.google\.com\/o\/oauth2\/\S+)\s*$/m.exec(errors)?.[1]
      if (url !== undefined) announce(url)
    })
    // A program that ends early also closes this pipe; the failure is read from its output.
    child.stdin?.on('error', () => {})
    // The process can end before its last output is read, so the pipe is drained first; a program it leaves behind may
    // hold the pipe open, hence the limit.
    const drained = child.stderr === undefined
      ? Promise.resolve()
      : finished(child.stderr)
    const ended = child.done.then(async (outcome): Promise<ColabRun> => {
      await Promise.race([drained.catch(() => {}), delay(GRACE_MS, undefined, { ref: false })])
      return { exitCode: outcome.exitCode, stdout: child.collected.stdout?.readFrom(0).text ?? '', stderr: errors }
    }).finally(() => { clearTimeout(expiry) })
    const cancelStart = (): void => { stop.abort() }
    signal.addEventListener('abort', cancelStart, { once: true })
    const first = await Promise.race([announced, ended]).finally(() => { signal.removeEventListener('abort', cancelStart) })
    if (typeof first !== 'string') {
      signal.throwIfAborted()
      throw colabError(classifyColabOutput(`${first.stdout}\n${first.stderr.replace(ASKS_SIGN_IN, '')}`))
    }
    if (this.pending.size >= MAX_SIGN_INS) this.pending.values().next().value?.cancel()
    this.pending.set(flow, {
      finish: (code) => {
        child.stdin?.end(`${code}\n`)
        return ended
      },
      cancel: () => { stop.abort() },
    })
    void ended.catch(() => {}).then(async () => {
      // An expired or ended program can take no code any more. A sign-in that is being finished has left the map.
      if (this.pending.delete(flow)) await rm(folder, { recursive: true, force: true })
    })
    return { flow, url: first }
  }

  /**
   * Give the waiting program the code and keep its sign-in for the connection.
   * @param flow - id from {@link beginSignIn}.
   * @param connection - connection id.
   * @param code - code Google showed.
   * @returns the output of the first command, `colab usage`, or `undefined` when no sign-in waits under this id.
   * @throws IntegrationError when Google refused the code or access.
   */
  async finishSignIn(flow: string, connection: string, code: string): Promise<ColabRun | undefined> {
    const waiting = this.pending.get(flow)
    if (waiting === undefined) return undefined
    this.pending.delete(flow)
    const run = await waiting.finish(code)
    const folder = this.layout.pending(flow)
    if (run.exitCode !== 0) {
      await rm(folder, { recursive: true, force: true })
      // The page is part of standard error, so only what followed the code says why it failed.
      const failure = classifyColabOutput(`${run.stdout}\n${run.stderr.replace(ASKS_SIGN_IN, '')}`)
      throw colabError(failure === 'DENIED' || failure === 'NETWORK' ? failure : 'BAD_CODE')
    }
    const target = this.layout.connection(connection)
    await rm(target, { recursive: true, force: true })
    await mkdir((this.platform === 'win32' ? win32 : posix).dirname(target), { recursive: true, mode: 0o700 })
    await rename(folder, target)
    return { ...run, stdout: run.stdout.replace(ASKS_CODE, '') }
  }

  /**
   * List the runtimes that this connection started.
   * @param connection - connection id.
   * @returns names of the runtimes the tool recorded, which survive a restart of Orsus.
   */
  async recorded(connection: string): Promise<readonly string[]> {
    const path = this.platform === 'win32' ? win32 : posix
    const file = path.join(this.layout.connection(connection), '.config', 'colab-cli', 'sessions.json')
    if (!await exists(file)) return []
    const text = (await readFile(file, 'utf8')).trim()
    if (text === '') return []
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? Object.keys(parsed) : []
  }

  /**
   * Sign a connection out: every file of its sign-in is deleted.
   * @param connection - connection id.
   */
  async forget(connection: string): Promise<void> {
    await rm(this.layout.connection(connection), { recursive: true, force: true })
  }

  /** End every waiting sign-in and running command. */
  dispose(): void {
    this.closed.abort()
    this.pending.clear()
  }

  /**
   * Download `uv` when it is missing and install the pinned tool once.
   * @param signal - stops the wait of this caller and the download.
   */
  async install(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (await exists(this.layout.installed)) return
    this.installing ??= this.installNow(AbortSignal.any([this.closed.signal, AbortSignal.timeout(INSTALL_MS)]))
      .finally(() => { this.installing = undefined })
    const abandoned = Promise.withResolvers<never>()
    const abandon = (): void => { abandoned.reject(signal.reason) }
    signal.addEventListener('abort', abandon, { once: true })
    try {
      await Promise.race([this.installing, abandoned.promise])
    } finally {
      signal.removeEventListener('abort', abandon)
    }
  }

  private async installNow(signal: AbortSignal): Promise<void> {
    const path = this.platform === 'win32' ? win32 : posix
    const uv = await this.uv(signal)
    const env: NodeJS.ProcessEnv = {
      UV_CACHE_DIR: path.join(this.layout.root, 'cache'),
      UV_PYTHON_INSTALL_DIR: path.join(this.layout.root, 'python'),
      // Windows tools often set a system trust store that a company proxy needs.
      UV_NATIVE_TLS: 'true',
    }
    await rm(this.layout.environment, { recursive: true, force: true })
    const venv = await this.run([uv, 'venv', '--no-config', '--python', '3.12', this.layout.environment], this.layout.root, { signal, env })
    if (venv.exitCode !== 0) throw colabError(NETWORK_TEXT.test(venv.stderr) ? 'DOWNLOAD' : 'NO_PYTHON')
    const requirements = path.join(this.layout.environment, 'requirements.txt')
    await writeFile(requirements, COLAB_REQUIREMENTS)
    const installed = await this.run(
      [uv, 'pip', 'install', '--no-config', '--require-hashes', '--only-binary', ':all:', '--python', this.layout.python, '-r', requirements],
      this.layout.root, { signal, env },
    )
    if (installed.exitCode !== 0) throw colabError('DOWNLOAD')
    await writeFile(this.layout.installed, '')
  }

  private async uv(signal: AbortSignal): Promise<string> {
    const path = this.platform === 'win32' ? win32 : posix
    const asset = (this.options.uvAssets ?? UV_ASSETS)[`${this.platform}-${this.options.arch ?? process.arch}`]
    if (asset === undefined) throw colabError('UNSUPPORTED')
    const binary = path.join(this.layout.uvDir, ...asset.binary.split('/'))
    if (await exists(binary)) return binary
    await mkdir(this.layout.uvDir, { recursive: true, mode: 0o700 })
    let bytes: Buffer
    try {
      const answer = await (this.options.fetch ?? fetch)(
        `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${asset.file}`, { signal },
      )
      if (!answer.ok) throw colabError('DOWNLOAD')
      bytes = Buffer.from(await answer.arrayBuffer())
    } catch (_networkFailure: unknown) {
      // The fetch error can quote a proxy address with a password, so it is not passed on.
      throw colabError('DOWNLOAD')
    }
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw colabError('DOWNLOAD')
    await writeFile(path.join(this.layout.uvDir, asset.file), bytes)
    // Windows ships bsdtar, which reads zip; a `tar` found on PATH there may not.
    const tar = this.platform === 'win32' ? win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    const unpacked = await this.run([tar, '-xf', asset.file], this.layout.uvDir, { signal })
    if (unpacked.exitCode !== 0 || !await exists(binary)) throw colabError('DOWNLOAD')
    if (this.platform !== 'win32') await chmod(binary, 0o700)
    return binary
  }

  /** Create a private folder whose settings keep the tool from checking for updates of itself. */
  private async prepare(folder: string): Promise<void> {
    const path = this.platform === 'win32' ? win32 : posix
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await chmod(folder, 0o700)
    const config = path.join(folder, '.config', 'colab-cli')
    await mkdir(config, { recursive: true, mode: 0o700 })
    await writeFile(path.join(config, 'settings.json'), JSON.stringify({ enable_update_check: false }), { mode: 0o600 })
  }

  private subprocess(): ColabSubprocess {
    const service = this.options.subprocess()
    if (service === undefined) throw colabError('UNSUPPORTED')
    return service
  }

  private async run(
    argv: readonly string[], cwd: string,
    use: { readonly signal: AbortSignal; readonly env?: NodeJS.ProcessEnv; readonly stdin?: string | undefined },
  ): Promise<ColabRun> {
    const child = this.subprocess().spawn({
      argv,
      cwd,
      stdio: {
        stdin: use.stdin === undefined ? 'ignore' : { data: use.stdin },
        stdout: { maxBytes: OUTPUT_BYTES },
        stderr: { maxBytes: OUTPUT_BYTES },
      },
      graceMs: GRACE_MS,
      signal: use.signal,
      ...use.env === undefined ? {} : { env: use.env },
    })
    let outcome: { readonly exitCode: number | null }
    try {
      outcome = await child.done
    } catch (_spawnFailure: unknown) {
      // A program that cannot start is reported as a failed one; its message can quote private paths.
      outcome = { exitCode: null }
    }
    return {
      exitCode: outcome.exitCode,
      stdout: child.collected.stdout?.readFrom(0).text ?? '',
      stderr: child.collected.stderr?.readFrom(0).text ?? '',
    }
  }
}
