/**
 * One signed-in SSH client that runs a server's preparation commands one after another and then becomes the
 * helper's own connection, so that a first connection signs in once.
 * @module @moonweaveai/orsus-ssh/session
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { PassThrough, type Readable } from 'node:stream'
import type { SshCommandExecutor, SshCommandOutput } from './probe.ts'
import { StartMarkerFilter } from './start-marker.ts'
import { decodeSshText, sshEnvironment } from './transport.ts'

/**
 * Longest sign-in in milliseconds, from the start of the client to the first line of the server's shell. A slow
 * network or a jump server needs this long, also for a command that signs in on its own.
 */
export const SSH_SIGN_IN_MS = 60_000
/** Longest wait in seconds for the server to answer at all (OpenSSH `ConnectTimeout`), so that a silent host is reported. */
export const SSH_CONNECT_TIMEOUT_SECONDS = 15
/** How long a signed-in client nobody uses is kept for the next step. */
const DEFAULT_IDLE_MS = 60_000
/** Longest silence of a running command before the server is taken to be stuck. */
const DEFAULT_STALL_MS = 30_000
const STDERR_TAIL_BYTES = 4096
const BASE64_LINE = 76

/** How the client of a session is started. */
export interface SshSessionSpawn {
  /** OpenSSH client. */
  readonly binary: string
  /** Client arguments ending with the destination, without a remote command. */
  readonly args: readonly string[]
  /** Environment of the client. */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Working directory of the client. */
  readonly cwd?: string | undefined
  /** Sign-in budget in milliseconds. */
  readonly signInMs?: number | undefined
}

/** A session handed to the helper transport: the live client and the output of the command it now runs. */
export interface SshHandedSession {
  /** The client, whose standard input belongs to the new owner. */
  readonly child: ChildProcessWithoutNullStreams
  /** Standard output from the first byte of the new command. */
  readonly output: Readable
  /** Resolves once the shell has printed the hand-off marker (or exited), so stdin writes reach the new command. */
  readonly started: Promise<undefined>
  /**
   * Why the new command's output never began, or `undefined` once the hand-off marker has arrived.
   * @returns diagnostic text before the marker arrives.
   */
  fault(): string | undefined
  /** @returns the last error output of the client. */
  diagnostics(): Buffer
}

/** A signed-in session that prepared the server and can carry the helper. */
export interface PreparedSshSession {
  /**
   * Run `command` in place of the server's shell and give the client away.
   * @param command - POSIX shell words of the program.
   * @returns the client and the program's output.
   */
  handOff(command: string): SshHandedSession
  /** End the client when nobody takes it. */
  close(): void
}

/** A POSIX shell on the server, reached by one client that stays signed in. */
export class SshSession implements PreparedSshSession {
  private queue: Promise<unknown> = Promise.resolve()
  private stderr: Buffer = Buffer.alloc(0)
  private readonly output = new PassThrough()
  private ended = false
  private busy = 0
  private pending = ''

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = Buffer.concat([this.stderr, chunk]).subarray(-STDERR_TAIL_BYTES)
    })
    child.stdin.on('error', () => {})
    const gone = (): void => {
      this.ended = true
      this.output.end()
    }
    child.once('close', gone)
    child.once('error', gone)
  }

  /**
   * Start the client and wait for the server's shell.
   * @param options - client, arguments, environment and sign-in budget.
   * @param signal - ends the attempt.
   * @returns the signed-in session.
   * @throws Error with the client's own words when the sign-in fails.
   */
  static async open(options: SshSessionSpawn, signal?: AbortSignal): Promise<SshSession> {
    signal?.throwIfAborted()
    const started = new StartMarkerFilter()
    const child = spawn(options.binary, [...options.args, `${started.print} exec /bin/sh -s`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: sshEnvironment(options.env),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    })
    const session = new SshSession(child)
    let failure: Error | undefined
    child.once('error', (error) => { failure = error })
    child.stdout.pipe(started).pipe(session.output)
    const signInMs = options.signInMs ?? SSH_SIGN_IN_MS
    let timer: NodeJS.Timeout | undefined
    let abort: (() => void) | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => { reject(new Error(`SSH sign-in timed out after ${String(signInMs)}ms`)) }, signInMs)
        abort = () => { reject(signal?.reason instanceof Error ? signal.reason : new Error('SSH sign-in cancelled')) }
        signal?.addEventListener('abort', abort, { once: true })
        void started.started.then(resolve)
        child.once('close', () => {
          const said = failure?.message ?? decodeSshText(session.stderr).trim()
          reject(new Error(said || started.fault() || 'SSH connection closed by the client'))
        })
      })
      return session
    } catch (error) {
      session.close()
      throw error
    } finally {
      clearTimeout(timer)
      if (abort !== undefined) signal?.removeEventListener('abort', abort)
    }
  }

  /** Whether the client still runs. */
  get alive(): boolean {
    return !this.ended && this.child.exitCode === null && !this.child.killed
  }

  /** Whether a command is running or waiting. */
  get inUse(): boolean {
    return this.busy > 0
  }

  /**
   * Run one script in a subshell of the session, after the ones asked for before it.
   * @param script - POSIX shell text.
   * @param options - longest silence and cancellation; either ends the session.
   * @returns what the script printed and its exit code.
   */
  run(script: string, options: {
    readonly stallMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  } = {}): Promise<SshCommandOutput> {
    this.busy++
    const next = this.queue.then(() => this.runNow(script, options.stallMs ?? DEFAULT_STALL_MS, options.signal))
      .finally(() => { this.busy-- })
    this.queue = next.catch(() => {})
    return next
  }

  private runNow(script: string, stallMs: number, signal?: AbortSignal): Promise<SshCommandOutput> {
    signal?.throwIfAborted()
    if (!this.alive) return Promise.reject(new Error(decodeSshText(this.stderr).trim() || 'SSH connection closed by the client'))
    const mark = `orsus-done-${randomBytes(12).toString('hex')}`
    const end = new RegExp(`\\n${mark} (\\d+)\\n`, 'u')
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let tail = ''
      let timer: NodeJS.Timeout | undefined
      let sent = 0
      let roundTripMs: number | undefined
      const finish = (act: () => void): void => {
        clearTimeout(timer)
        this.output.off('data', onData)
        this.output.off('end', onEnd)
        this.child.stderr.off('data', arm)
        signal?.removeEventListener('abort', onAbort)
        act()
      }
      const fail = (error: Error): void => {
        this.close()
        finish(() => { reject(error) })
      }
      const arm = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => { fail(new Error(`SSH command timed out after ${String(stallMs)}ms without an answer`)) }, stallMs)
      }
      const onData = (chunk: Buffer): void => {
        roundTripMs ??= Date.now() - sent
        arm()
        chunks.push(chunk)
        // The end line is short, so only the newest text is searched.
        tail = (tail + chunk.toString('latin1')).slice(-(chunk.length + mark.length + 16))
        const found = end.exec(tail)
        if (found === null) return
        const all = Buffer.concat(chunks)
        const stdout = all.subarray(0, all.lastIndexOf(`\n${mark} `)).toString('utf8')
        const exitCode = Number(found[1])
        finish(() => { resolve({ stdout, stderr: exitCode === 0 ? '' : stdout, exitCode, roundTripMs }) })
      }
      const onEnd = (): void => { fail(new Error(decodeSshText(this.stderr).trim() || 'SSH connection closed by the client')) }
      const onAbort = (): void => { fail(signal?.reason instanceof Error ? signal.reason : new Error('SSH command cancelled')) }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.child.stderr.on('data', arm)
      this.output.on('end', onEnd)
      this.output.on('data', onData)
      arm()
      sent = Date.now()
      this.child.stdin.write(`(\n${script}\n) </dev/null 2>&1\nprintf '\\n%s %s\\n' ${mark} "$?"\n`)
    })
  }

  /**
   * Have the shell run `script` on its way to the program of {@link handOff}, without a round trip of its own.
   * @param script - POSIX shell lines that print nothing on success.
   */
  before(script: string): void {
    this.pending += `${script}\n`
  }

  /**
   * Replace the server's shell with `command` and hand the client over. Nothing may be running.
   * @param command - POSIX shell words of the program.
   * @returns the client and the program's output.
   */
  handOff(command: string): SshHandedSession {
    const started = new StartMarkerFilter()
    // The last line is one line, so that the shell has read all of it before the new owner writes.
    this.child.stdin.write(`${this.pending}${started.print} exec ${command}\n`)
    this.output.pipe(started)
    this.ended = true
    const ready = new Promise<undefined>((resolve) => {
      const done = (): void => { resolve(undefined) }
      void started.started.then(done)
      this.child.once('close', done)
      this.child.once('error', done)
    })
    return {
      child: this.child,
      output: started,
      started: ready,
      fault: () => started.fault(),
      diagnostics: () => this.stderr,
    }
  }

  /** End the client. */
  close(): void {
    this.ended = true
    this.child.kill('SIGTERM')
  }
}

/** The command and standard input of one executor call as one script of the session. */
function scriptOf(command: string, stdin: string | undefined): string {
  if (stdin === undefined) return command
  if (command === '/bin/sh -s') return stdin
  return fedBy('base64 -d', ` | ${command}`, stdin)
}

/**
 * A shell command whose standard input is `text`, carried in the script itself.
 * @param command - reads base64 and decodes it, for example `base64 -d`.
 * @param rest - what follows on the command line, such as a pipe or `> file`.
 * @param text - the input.
 * @returns the command line and its here-document.
 */
export function fedBy(command: string, rest: string, text: string): string {
  const encoded = Buffer.from(text, 'utf8').toString('base64')
  const lines: string[] = []
  for (let at = 0; at < encoded.length; at += BASE64_LINE) lines.push(encoded.slice(at, at + BASE64_LINE))
  // `_` is no base64 character, so the data cannot end the here-document.
  return `${command} <<'ORSUS_STDIN'${rest}\n${lines.join('\n')}\nORSUS_STDIN`
}

/**
 * Signed-in sessions kept between the steps of connecting to a server: the check, the installation and the
 * helper share one sign-in. A session belongs to the key that names its destination and sign-in.
 */
export class SshSessionPool {
  private readonly sessions = new Map<string, Promise<SshSession>>()
  private readonly idle = new Map<string, NodeJS.Timeout>()
  private closed = false

  /**
   * @param idleMs - how long an unused session is kept.
   */
  constructor(private readonly idleMs: number = DEFAULT_IDLE_MS) {}

  /**
   * An executor whose commands run in the session of `key`.
   * @param key - destination and sign-in.
   * @param fallback - runs a transfer of bytes, which needs a client of its own.
   * @param prepare - options put before the client arguments when a new session is opened.
   * @returns an executor over the client arguments the caller built.
   */
  executor(key: string, fallback: SshCommandExecutor, prepare?: () => Promise<readonly string[]>): SshCommandExecutor {
    return async (binary, args, options) => {
      if (options.stdin instanceof Uint8Array) return fallback(binary, args, options)
      const command = args.at(-1) as string
      const extra = this.sessions.has(key) ? [] : await prepare?.() ?? []
      const session = await this.session(key, {
        binary, args: [...extra, ...args.slice(0, -1)], env: options.env, cwd: options.cwd,
      }, options.signal)
      try {
        return await session.run(scriptOf(command, options.stdin), { stallMs: options.timeoutMs, signal: options.signal })
      } finally {
        this.rest(key, session)
      }
    }
  }

  private async session(key: string, spawnOptions: SshSessionSpawn, signal?: AbortSignal): Promise<SshSession> {
    if (this.closed) throw new Error('SSH connection is closed')
    clearTimeout(this.idle.get(key))
    const kept = this.sessions.get(key)
    if (kept !== undefined) {
      const session = await kept.catch(() => undefined)
      if (session?.alive === true) return session
      if (this.sessions.get(key) === kept) this.sessions.delete(key)
      return this.session(key, spawnOptions, signal)
    }
    const opening = SshSession.open(spawnOptions, signal)
    this.sessions.set(key, opening)
    opening.catch(() => { if (this.sessions.get(key) === opening) this.sessions.delete(key) })
    return opening
  }

  private rest(key: string, session: SshSession): void {
    clearTimeout(this.idle.get(key))
    if (session.inUse) return
    const timer = setTimeout(() => { this.drop(key) }, this.idleMs)
    timer.unref()
    this.idle.set(key, timer)
  }

  /**
   * Whether a signed-in session of `key` is kept or being opened.
   * @param key - destination and sign-in.
   * @returns whether the next step needs no sign-in.
   */
  has(key: string): boolean {
    return this.sessions.has(key)
  }

  /**
   * Give the session of `key` away.
   * @param key - destination and sign-in.
   * @returns the idle session, or `undefined` when there is none to hand over.
   */
  async take(key: string): Promise<SshSession | undefined> {
    const kept = this.sessions.get(key)
    if (kept === undefined) return undefined
    const session = await kept.catch(() => undefined)
    if (session === undefined || !session.alive || session.inUse || this.sessions.get(key) !== kept) return undefined
    this.sessions.delete(key)
    clearTimeout(this.idle.get(key))
    return session
  }

  /**
   * End the sessions whose key starts with `prefix`.
   * @param prefix - a key, or the part every key of one host shares.
   */
  drop(prefix: string): void {
    for (const [key, opening] of this.sessions) {
      if (!key.startsWith(prefix)) continue
      this.sessions.delete(key)
      clearTimeout(this.idle.get(key))
      void opening.then((session) => { session.close() }, () => {})
    }
  }

  /** End every session and accept no more. */
  close(): void {
    this.closed = true
    this.drop('')
  }
}
