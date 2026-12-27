/**
 * OpenSSH HelperTransport carrying administrative RPC and forwarded streams across
 * macOS, Linux, and Windows clients.
 * @module @moonweaveai/orsus-ssh/transport
 */

import { isUtf8 } from 'node:buffer'
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net'
import { finished } from 'node:stream'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { PendingOperations, RemoteHelperTransportError, STREAM_BRIDGE_COMMAND, awaitConnected } from '@moonweaveai/orsus-remote-helper'
import type { HelperChannel, HelperLaunch, HelperTransport, SshStreamEndpoint } from '@moonweaveai/orsus-remote-helper'
import { createAskpassSession, type SshAskpassSession, type SshSecretResolver } from './askpass.ts'
import { classifySshFailure } from './ssh-problem.ts'
import { StartMarkerFilter } from './start-marker.ts'

/** Supported OpenSSH `StrictHostKeyChecking` policies. */
export type SshStrictHostKeyChecking = 'yes' | 'accept-new'

/** Common OpenSSH connection options shared by transport, probing, and helper bootstrap. */
export interface SshConnectionOptions {
  /** OpenSSH host alias, hostname, or IP address. */
  readonly host: string
  /** Optional SSH username (`-l`). */
  readonly username?: string | undefined
  /** Optional SSH port (`-p`, 1..65535). */
  readonly port?: number | undefined
  /** Optional private key path (`-i`, paired with `IdentitiesOnly=yes`). */
  readonly identityFile?: string | undefined
  /**
   * Sign-in the person chose. `'password'` uses password and keyboard-interactive once and no key;
   * `'key'` uses public key only. Without it OpenSSH and its configuration decide.
   */
  readonly authentication?: 'password' | 'key' | undefined
  /** Absolute deployment-owned host key file. Isolates OpenSSH configuration and requires strict direct connections. */
  readonly knownHostsFile?: string | undefined
  /** Optional ProxyJump bastion specification (`-J`). */
  readonly proxyJump?: string | undefined
  /** Host key verification policy; defaults to `'yes'`. */
  readonly strictHostKeyChecking?: SshStrictHostKeyChecking | undefined
  /** Whether to forward the local SSH agent (`ForwardAgent=yes`); defaults to `false`. */
  readonly forwardAgent?: boolean | undefined
  /** Seconds between SSH keepalive probes (`ServerAliveInterval`); defaults to `10`. */
  readonly keepaliveSeconds?: number | undefined
  /** Maximum missed keepalive probes (`ServerAliveCountMax`); defaults to `3`. */
  readonly keepaliveCountMax?: number | undefined
  /**
   * OpenSSH client config file passed as `-F`; without it the client reads the person's own configuration.
   * Ignored with `knownHostsFile`, which reads no configuration.
   */
  readonly sshConfigFile?: string | undefined
  /** Lazy secret provider for `SSH_ASKPASS` passphrase or password authentication. */
  readonly resolveSecret?: SshSecretResolver | undefined
  /** Client platform override for cross-platform argv construction; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Explicit OpenSSH client executable override; defaults to `'ssh.exe'` on Windows and `'ssh'` elsewhere. */
  readonly sshBinary?: string | undefined
}

/** Validated deployment settings required by {@link SshTransport}. */
export interface SshTransportConfig extends SshConnectionOptions {
  /** Explicit script or self-contained executable invocation. */
  readonly launch: HelperLaunch
  /** Absolute path to the installed, bundled helper entry. */
  readonly helper: string
  /** Control-command and termination deadline in milliseconds. */
  readonly requestTimeoutMs: number
}

/** Parameters accepted by {@link buildSshArgs}. */
export interface SshArgOptions extends SshConnectionOptions {
  /** Remote shell command appended after the host destination. */
  readonly remoteCommand?: string | undefined
  /** ControlMaster Unix socket path used on POSIX clients; ignored on Windows (`win32`). */
  readonly controlPath?: string | undefined
  /** Whether `SSH_ASKPASS` is active, disabling `BatchMode=yes`. */
  readonly useAskpass?: boolean | undefined
  /** Disable TTY allocation (`-T`); defaults to `true`. */
  readonly disableTty?: boolean | undefined
  /** Connect timeout in seconds (`ConnectTimeout`); optional. */
  readonly connectTimeoutSeconds?: number | undefined
}

const STDERR_TAIL_BYTES = 4096

/**
 * Decode OpenSSH error output. Windows writes system error texts in the console code page, which on a
 * Chinese system is GBK rather than UTF-8. Each line is judged alone, since a server's UTF-8 text reaches
 * the same stream.
 * @param bytes - captured standard error.
 * @returns the decoded text.
 */
export function decodeSshText(bytes: Buffer): string {
  let text = ''
  for (let start = 0; start < bytes.length;) {
    // The line feed byte is never part of a longer character in either encoding.
    const end = bytes.indexOf(0x0a, start) + 1 || bytes.length
    const line = bytes.subarray(start, end)
    text += new TextDecoder(isUtf8(line) ? 'utf-8' : 'gbk').decode(line)
    start = end
  }
  return text
}

const HOST_SAFE = /^[a-zA-Z0-9][a-zA-Z0-9_.:@-]*$/
const USERNAME_SAFE = /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/
const PROXY_JUMP_SAFE = /^[a-zA-Z0-9_][a-zA-Z0-9_.:@,-]*$/

/**
 * Quote one argument for a POSIX `/bin/sh` remote command line.
 * @param value - raw argument text.
 * @returns single-quoted POSIX shell literal.
 */
export function quotePosixShellArg(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * Resolve the OpenSSH client binary name for a target platform.
 * @param platform - client OS platform; defaults to `process.platform`.
 * @param override - optional explicit binary override.
 * @returns `'ssh.exe'` on `win32`, `'ssh'` on POSIX, or the validated override.
 */
export function sshBinaryForPlatform(platform: NodeJS.Platform = process.platform, override?: string): string {
  if (override !== undefined) {
    const trimmed = override.trim()
    if (trimmed.length === 0 || /[\r\n\0]/u.test(trimmed)) {
      throw new Error('SSH binary override must be a non-empty path without control characters')
    }
    return trimmed
  }
  return platform === 'win32' ? 'ssh.exe' : 'ssh'
}

/**
 * Validate OpenSSH connection fields to prevent option injection and control-character smuggling.
 * @param options - connection options to check.
 */
export function validateSshConnectionOptions(options: SshConnectionOptions): void {
  if (!HOST_SAFE.test(options.host)) {
    throw new Error(`Invalid SSH host "${options.host}": must not start with "-" or contain whitespace`)
  }
  if (options.username !== undefined && !USERNAME_SAFE.test(options.username)) {
    throw new Error(`Invalid SSH username "${options.username}"`)
  }
  if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
    throw new Error(`Invalid SSH port ${String(options.port)}: expected an integer from 1 to 65535`)
  }
  if (options.identityFile !== undefined) {
    if (options.identityFile.length === 0 || options.identityFile.startsWith('-') || /[\r\n\0]/u.test(options.identityFile)) {
      throw new Error('Invalid SSH identityFile path')
    }
  }
  if (options.knownHostsFile !== undefined) {
    const windows = (options.platform ?? process.platform) === 'win32'
    const path = options.knownHostsFile
    if (!(windows ? win32 : posix).isAbsolute(path) || /[\r\n\0"\t%$]/u.test(path) || (!windows && path.includes('\\'))) {
      throw new Error('Invalid SSH knownHostsFile. Supply one absolute path without expansions.')
    }
    if (options.strictHostKeyChecking === 'accept-new' || options.proxyJump !== undefined) {
      throw new Error('SSH knownHostsFile requires strict host verification and a direct connection.')
    }
  }
  if (options.proxyJump !== undefined && !PROXY_JUMP_SAFE.test(options.proxyJump)) {
    throw new Error(`Invalid SSH ProxyJump "${options.proxyJump}"`)
  }
  if (options.keepaliveSeconds !== undefined
    && (!Number.isInteger(options.keepaliveSeconds) || options.keepaliveSeconds < 1 || options.keepaliveSeconds > 3600)) {
    throw new Error('Invalid SSH keepaliveSeconds: expected an integer from 1 to 3600')
  }
  if (options.keepaliveCountMax !== undefined
    && (!Number.isInteger(options.keepaliveCountMax) || options.keepaliveCountMax < 1 || options.keepaliveCountMax > 100)) {
    throw new Error('Invalid SSH keepaliveCountMax: expected an integer from 1 to 100')
  }
}

/**
 * Build the remote shell command line that launches the installed or bootstrapped helper.
 * @param launch - explicit script or executable launch descriptor.
 * @param helper - absolute remote path to the helper entry.
 * @param extraArgs - optional trailing arguments passed to the helper (for example `stream-bridge <path>`).
 * @returns a POSIX-quoted command string ready for OpenSSH execution.
 */
export function buildSshHelperCommand(
  launch: HelperLaunch,
  helper: string,
  extraArgs: readonly string[] = [],
): string {
  const suffix = extraArgs.length === 0 ? '' : ` ${extraArgs.map(quotePosixShellArg).join(' ')}`
  switch (launch.kind) {
    case 'node-script':
      return `${[launch.node, '--disable-sigusr1', helper].map(quotePosixShellArg).join(' ')}${suffix}`
    case 'executable':
      return `NODE_OPTIONS='--disable-sigusr1' ${quotePosixShellArg(helper)}${suffix}`
    /* v8 ignore next -- Config parsing admits only these two launch kinds. */
    default:
      return assertNever(launch)
  }
}

/**
 * Construct validated OpenSSH CLI arguments for macOS, Linux, and Windows clients.
 * Windows omits POSIX ControlMaster (`-M`, `-S`, `ControlPersist=no`) because OpenSSH on
 * Windows does not support Unix-socket control multiplexing.
 * @param options - connection, security, multiplexing, and remote-command options.
 * @returns argument vector suitable for `spawn` or `execFile` without a shell.
 */
export function buildSshArgs(options: SshArgOptions): string[] {
  validateSshConnectionOptions(options)
  const platform = options.platform ?? process.platform
  const isWindows = platform === 'win32'
  const args: string[] = []
  if (options.knownHostsFile !== undefined) {
    const path = isWindows ? options.knownHostsFile.replaceAll('\\', '/') : options.knownHostsFile
    args.push(
      '-F', 'none',
      '-o', `UserKnownHostsFile="${path}"`,
      '-o', 'GlobalKnownHostsFile=none',
      '-o', 'UpdateHostKeys=no',
    )
  } else {
    if (options.sshConfigFile !== undefined) args.push('-F', options.sshConfigFile)
    // A `RemoteCommand` of the person's host entry would refuse the command given here.
    args.push('-o', 'RemoteCommand=none')
  }
  if (options.disableTty !== false) args.push('-T')
  if (!isWindows && options.controlPath !== undefined) {
    args.push('-M', '-S', options.controlPath, '-o', 'ControlPersist=no')
  }
  if (options.useAskpass !== true) {
    args.push('-o', 'BatchMode=yes')
  }
  const strict = options.strictHostKeyChecking ?? 'yes'
  const forwardAgent = options.forwardAgent === true ? 'yes' : 'no'
  const keepalive = options.keepaliveSeconds ?? 10
  const keepaliveCount = options.keepaliveCountMax ?? 3
  args.push(
    '-o', 'PermitLocalCommand=no',
    '-o', `StrictHostKeyChecking=${strict}`,
    '-o', `ForwardAgent=${forwardAgent}`,
    '-o', 'ClearAllForwardings=yes',
    '-o', `ServerAliveInterval=${keepalive}`,
    '-o', `ServerAliveCountMax=${keepaliveCount}`,
  )
  if (options.connectTimeoutSeconds !== undefined) {
    args.push('-o', `ConnectTimeout=${options.connectTimeoutSeconds}`)
  }
  if (options.username !== undefined) {
    args.push('-l', options.username)
  }
  if (options.port !== undefined) {
    args.push('-p', String(options.port))
  }
  if (options.identityFile !== undefined) {
    args.push('-i', options.identityFile, '-o', 'IdentitiesOnly=yes')
  }
  if (options.authentication === 'password') {
    args.push(
      '-o', 'PreferredAuthentications=password,keyboard-interactive',
      '-o', 'PubkeyAuthentication=no',
      '-o', 'NumberOfPasswordPrompts=1',
    )
  } else if (options.authentication === 'key') {
    args.push('-o', 'PreferredAuthentications=publickey')
  }
  if (options.proxyJump !== undefined) {
    args.push('-J', options.proxyJump)
  }
  args.push(options.host)
  if (options.remoteCommand !== undefined) {
    args.push(options.remoteCommand)
  }
  return args
}

/** OpenSSH carrier implementing {@link HelperTransport} across macOS, Linux, and Windows. */
export class SshTransport implements HelperTransport {
  /** Transport kind identifier registered for OpenSSH connections. */
  readonly kind = 'ssh'
  private childProcess: ChildProcessWithoutNullStreams | undefined
  private childClosed: Promise<void> | undefined
  private directory: string | undefined
  private askpass: SshAskpassSession | undefined
  private closed = false
  private readonly lifetime = new AbortController()
  private readonly operations = new PendingOperations()
  private readonly rawSockets = new Set<Socket>()
  private readonly bridgeProcesses = new Set<ChildProcessWithoutNullStreams>()
  private readonly bridgeExits = new Map<ChildProcessWithoutNullStreams, Promise<void>>()
  private nextSocket = 0
  private channelClosing: Promise<void> | undefined
  private transportClosing: Promise<void> | undefined
  private detachOpenAbort: (() => void) | undefined
  private readonly platform: NodeJS.Platform
  private readonly sshBinary: string

  /**
   * Create an OpenSSH transport for one helper session.
   * @param config - validated SSH target, helper launch, and timeout configuration.
   */
  constructor(private readonly config: SshTransportConfig) {
    validateSshConnectionOptions(config)
    this.platform = config.platform ?? process.platform
    this.sshBinary = sshBinaryForPlatform(this.platform, config.sshBinary)
  }

  /** Spawned OpenSSH master process, exposed for diagnostic teardown tests once open. */
  get child(): ChildProcessWithoutNullStreams | undefined {
    return this.childProcess
  }

  /**
   * Create the private control directory, spawn the OpenSSH client, and return its live {@link HelperChannel}.
   * @param signal - lifetime cancellation signal aborting startup and pending control commands.
   * @returns the live channel carrying framed RPC stdio and forwarded stream dialing.
   */
  async open(signal?: AbortSignal): Promise<HelperChannel> {
    if (signal !== undefined) {
      const onAbort = (): void => {
        this.closed = true
        this.lifetime.abort(signal.reason)
      }
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.detachOpenAbort = () => { signal.removeEventListener('abort', onAbort) }
      }
    }
    const isWindows = this.platform === 'win32'
    if (!isWindows) {
      this.directory = await mkdtemp('/tmp/orsus-ssh-')
    } else if (this.config.resolveSecret !== undefined) {
      this.directory = await mkdtemp(join(tmpdir(), 'orsus-ssh-'))
    }
    if (this.closed || signal?.aborted) throw new Error('SSH connection closed before startup')

    if (this.config.resolveSecret !== undefined) {
      this.askpass = await createAskpassSession(this.config.resolveSecret, {
        platform: this.platform,
        connection: this.config,
        ...(this.directory === undefined ? {} : { directory: this.directory }),
      })
      if (this.isClosed() || signal?.aborted) throw new Error('SSH connection closed before startup')
    }

    // Marks where the helper's frames begin, after whatever the account's start-up files print.
    const output = new StartMarkerFilter()
    const command = `${output.print} ${buildSshHelperCommand(this.config.launch, this.config.helper)}`
    const args = buildSshArgs({
      ...this.config,
      platform: this.platform,
      controlPath: isWindows ? undefined : this.controlPath(),
      useAskpass: this.askpass !== undefined,
      remoteCommand: command,
    })
    const spawnEnv = this.askpass === undefined ? undefined : { ...process.env, ...this.askpass.env }
    const child = spawn(this.sshBinary, [...this.askpass?.args ?? [], ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(spawnEnv === undefined ? {} : { env: spawnEnv }),
    })
    this.childProcess = child
    this.childClosed = new Promise((resolve) => { child.once('close', () => { resolve() }) })
    // The last output of the client names why a connection ended.
    let diagnostics: Buffer = Buffer.alloc(0)
    child.stderr.on('data', (chunk: Buffer) => {
      diagnostics = Buffer.concat([diagnostics, chunk]).subarray(-STDERR_TAIL_BYTES)
    })
    const closeListeners = new Set<(error: Error) => void>()
    const notifyClose = (error: Error): void => {
      for (const listener of [...closeListeners]) {
        try {
          listener(error)
        } catch (listenerError) {
          console.warn('ssh close listener failed', listenerError)
        }
      }
    }
    child.once('error', (error) => { notifyClose(error) })
    // A failure the client names itself, such as a refused sign-in, needs no explanation about the helper.
    const startupFault = (): string | undefined =>
      classifySshFailure(decodeSshText(diagnostics)) === 'other' ? output.fault() : undefined
    child.once('close', () => {
      const said = decodeSshText(diagnostics).trim()
      notifyClose(new RemoteHelperTransportError(
        `SSH helper disconnected; remote outcomes and cleanup are unknown${said === '' ? '' : `\n${said}`}`,
        'TRANSPORT_DISCONNECTED',
      ))
      output.end()
    })
    // The reader sees the end only after the close, so that the failure it reports names the client's reason.
    child.stdout.pipe(output, { end: false })
    return {
      startupFault,
      // OpenSSH can confirm the local listener before sshd decides whether to admit the stream.
      streamResetHint: isWindows ? undefined
        : 'Check helper availability and ask the server administrator to verify Unix socket forwarding for this account (AllowStreamLocalForwarding, DisableForwarding and key restrictions).',
      input: output,
      output: child.stdin,
      openStream: (endpoint, streamSignal) => this.track(this.openForwardedStream(endpoint, streamSignal)),
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => { closeListeners.delete(listener) }
      },
      close: () => this.closeChannel(),
    }
  }

  /**
   * Release the SSH client, await all forwarding control commands, and remove temporary state.
   * @returns after all transport-owned processes and temporary paths have settled.
   */
  close(): Promise<void> {
    this.transportClosing ??= this.closeOnce()
    return this.transportClosing
  }

  private async closeChannel(): Promise<void> {
    this.channelClosing ??= (async () => {
      this.closed = true
      this.lifetime.abort(new Error('SSH connection is closing'))
      this.detachOpenAbort?.()
      this.detachOpenAbort = undefined
      for (const socket of [...this.rawSockets].reverse()) socket.destroy()
      const exits = [...this.bridgeExits.values(), ...(this.childClosed === undefined ? [] : [this.childClosed])]
      for (const bridge of [...this.bridgeProcesses]) bridge.kill('SIGTERM')
      this.childProcess?.kill('SIGTERM')
      const force = setTimeout(() => {
        this.childProcess?.kill('SIGKILL')
        for (const bridge of [...this.bridgeProcesses]) bridge.kill('SIGKILL')
      }, this.config.requestTimeoutMs)
      try { await Promise.all(exits) } finally { clearTimeout(force) }
    })()
    return this.channelClosing
  }

  private async closeOnce(): Promise<void> {
    try {
      await this.closeChannel()
    } finally {
      await this.operations.drain()
      await this.askpass?.close().catch(() => {})
      this.askpass = undefined
      if (this.directory !== undefined) await rm(this.directory, { recursive: true, force: true })
    }
  }

  private async openForwardedStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    combined.throwIfAborted()
    // OpenSSH splits -L specs on ':'; the helper-root prefix is checked by the client, which knows the root.
    if (!endpoint.path.startsWith('/') || /[:\r\n\0]/u.test(endpoint.path)) {
      throw new Error('SSH helper returned an invalid stream path')
    }
    if (this.platform === 'win32') {
      return this.openWindowsBridgeStream(endpoint, combined)
    }
    const local = join(this.directory as string, `s${this.nextSocket++}`)
    const forward = `${local}:${endpoint.path}`
    const cancelForward = async (): Promise<void> => {
      // An unavailable master already removed its forwarding listeners.
      if (!this.closed) await this.controlCommand(['-O', 'cancel', '-L', forward]).catch(() => {})
      await rm(local, { force: true })
    }
    try {
      await this.controlCommand(['-O', 'forward', '-o', 'ExitOnForwardFailure=yes', '-L', forward], combined)
    } catch (error) { await cancelForward(); throw error }
    combined.throwIfAborted()
    const socket = createConnection({ path: local, allowHalfOpen: true })
    this.rawSockets.add(socket)
    socket.once('close', () => {
      this.rawSockets.delete(socket)
      void this.track(cancelForward()).catch(() => {})
    })
    return awaitConnected(socket, combined, 'SSH connection closed before stream establishment')
  }

  /**
   * Dial a helper stream on Windows via an independent `ssh.exe` `stream-bridge` channel
   * bridged over a private loopback socket pair, avoiding unsupported Unix ControlMaster sockets.
   */
  private async openWindowsBridgeStream(endpoint: SshStreamEndpoint, signal: AbortSignal): Promise<Socket> {
    signal.throwIfAborted()
    const received = new StartMarkerFilter()
    const command = `${received.print} ${buildSshHelperCommand(this.config.launch, this.config.helper, [STREAM_BRIDGE_COMMAND, endpoint.path])}`
    const args = buildSshArgs({
      ...this.config,
      platform: this.platform,
      useAskpass: this.askpass !== undefined,
      remoteCommand: command,
    })
    const spawnEnv = this.askpass === undefined ? undefined : { ...process.env, ...this.askpass.env }
    const bridge = spawn(this.sshBinary, [...this.askpass?.args ?? [], ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(spawnEnv === undefined ? {} : { env: spawnEnv }),
    })
    // A bridge that cannot start or loses a pipe also closes, and its close ends the stream.
    const awaitClose = (): void => {}
    bridge.on('error', awaitClose)
    bridge.stdin.on('error', awaitClose)
    bridge.stdout.on('error', awaitClose)
    bridge.stderr.resume()
    this.bridgeProcesses.add(bridge)
    let bridgeClosed = false
    this.bridgeExits.set(bridge, new Promise<void>((resolve) => {
      bridge.once('close', () => {
        bridgeClosed = true
        this.bridgeProcesses.delete(bridge)
        this.bridgeExits.delete(bridge)
        resolve()
      })
    }))

    const server = createServer({ allowHalfOpen: true }, (peer) => {
      server.close()
      if (bridgeClosed) {
        peer.destroy()
        return
      }
      bridge.stdout.pipe(received).pipe(peer)
      peer.pipe(bridge.stdin)
      const teardown = (): void => {
        peer.destroy()
        bridge.kill('SIGTERM')
      }
      bridge.once('error', teardown)
      received.once('error', teardown)
      bridge.once('close', () => {
        peer.unpipe(bridge.stdin)
        peer.resume() // Unread input would keep the stream open after its bridge is gone.
        // Bytes still in the filter are delivered before the stream ends.
        finished(received, () => { peer.end() })
        received.end()
      })
      peer.once('error', teardown)
      peer.once('close', () => { bridge.kill('SIGTERM') })
    })

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      const { port } = server.address() as AddressInfo
      const socket = createConnection({ host: '127.0.0.1', port, allowHalfOpen: true })
      this.rawSockets.add(socket)
      socket.once('close', () => {
        this.rawSockets.delete(socket)
        server.close()
        bridge.kill('SIGTERM')
      })
      return await awaitConnected(socket, signal, 'SSH connection closed before stream establishment')
    } catch (error) {
      server.close()
      bridge.kill('SIGTERM')
      throw error
    }
  }

  private controlPath(): string {
    return join(this.directory as string, 'master')
  }

  private isClosed(): boolean {
    return this.closed
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    return this.operations.track(operation)
  }

  private async controlCommand(args: string[], signal?: AbortSignal): Promise<void> {
    const signals = [this.lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)]
    if (signal !== undefined) signals.push(signal)
    const combined = AbortSignal.any(signals)
    combined.throwIfAborted()
    const result = Promise.withResolvers<undefined>()
    // The master is named by its socket. A configuration read here would add the host's own forwardings to the request.
    const command = execFile(this.sshBinary, ['-F', 'none', '-S', this.controlPath(), ...args, this.config.host], {
      signal: combined, maxBuffer: 64 * 1024, windowsHide: true,
    }, (error) => { if (error === null) result.resolve(undefined); else result.reject(error) })
    const closed = new Promise<void>((resolve) => { command.once('close', () => { resolve() }) })
    let force: NodeJS.Timeout | undefined
    const escalate = (): void => {
      force = setTimeout(() => { command.kill('SIGKILL') }, this.config.requestTimeoutMs)
      force.unref()
    }
    combined.addEventListener('abort', escalate, { once: true })
    try { await result.promise }
    finally {
      await closed
      combined.removeEventListener('abort', escalate)
      if (force !== undefined) clearTimeout(force)
    }
  }
}
