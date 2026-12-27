/**
 * Unit and integration tests for cross-platform OpenSSH argv construction,
 * ephemeral askpass secret delivery, host health probing, automatic helper
 * bootstrap (including live Node ESM helper execution), POSIX fallback, and
 * auto-reconnect backoff state transitions.
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import {
  RemoteHelperService,
  SSH_PROTOCOL_VERSION,
  SshRpcPeer,
  authenticateStream,
  deleteResultSchema,
  helloSchema,
  mkdirResultSchema,
  preparedSchema,
  renameResultSchema,
  targetSchema,
  writeBytesResultSchema,
  type HelperHello,
  type SshStreamEndpoint,
} from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import {
  PosixSshFallbackConnection,
  REMOTE_NODE_HELPER_HASH,
  REMOTE_NODE_HELPER_SOURCE,
  ReconnectingRemoteHelperConnection,
  SshTransport,
  bootstrapRemoteHelper,
  buildSshArgs,
  computeReconnectDelayMs,
  createAskpassSession,
  execSshCommand,
  probeHost,
  sshBinaryForPlatform,
  validateSshConnectionOptions,
  type ManagedRemoteHelperSession,
  type SshCommandExecutor,
  type SshConnectionStateChange,
} from '../src/index.ts'

const execFileAsync = promisify(execFile)

/** Waits until a program is gone; one that is left running is stopped here, so that it does not outlive the test. */
const programGone = async (pid: number): Promise<void> => {
  try {
    await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow('ESRCH') }, 3000)
  } catch (stillRuns: unknown) {
    process.kill(pid, 'SIGKILL')
    throw stillRuns
  }
}

describe('cross-platform OpenSSH argument construction', () => {
  it('builds POSIX argv with ControlMaster, -J, -i, -p, -l, StrictHostKeyChecking, ForwardAgent, and keepalive', () => {
    expect(sshBinaryForPlatform('linux')).toBe('ssh')
    expect(sshBinaryForPlatform('darwin')).toBe('ssh')
    expect(sshBinaryForPlatform('win32')).toBe('ssh.exe')

    const args = buildSshArgs({
      host: 'gpu.example.internal',
      username: 'alice',
      port: 2222,
      identityFile: '/home/alice/.ssh/id_ed25519',
      proxyJump: 'bastion@jump.example.internal:2200',
      strictHostKeyChecking: 'accept-new',
      forwardAgent: true,
      keepaliveSeconds: 15,
      keepaliveCountMax: 4,
      controlPath: '/tmp/orsus-ssh/control.sock',
      platform: 'linux',
    })

    expect(args).toContain('-M')
    expect(args).toContain('-S')
    expect(args).toContain('/tmp/orsus-ssh/control.sock')
    expect(args).toContain('ControlPersist=no')
    expect(args).toContain('BatchMode=yes')
    expect(args).toContain('StrictHostKeyChecking=accept-new')
    expect(args).toContain('ForwardAgent=yes')
    expect(args).toContain('ServerAliveInterval=15')
    expect(args).toContain('ServerAliveCountMax=4')
    expect(args).toContain('IdentitiesOnly=yes')
    expect(args).toContain('-l')
    expect(args).toContain('alice')
    expect(args).toContain('-p')
    expect(args).toContain('2222')
    expect(args).toContain('-i')
    expect(args).toContain('/home/alice/.ssh/id_ed25519')
    expect(args).toContain('-J')
    expect(args).toContain('bastion@jump.example.internal:2200')
    expect(args.at(-1)).toBe('gpu.example.internal')
  })

  it('omits POSIX ControlMaster options on win32 and omits BatchMode=yes when askpass is enabled', () => {
    const args = buildSshArgs({
      host: 'prod.example.internal',
      username: 'bob',
      port: 2201,
      identityFile: 'C:\\Users\\bob\\.ssh\\id_ed25519',
      proxyJump: 'bastion.example.internal',
      controlPath: '/ignored/on/windows.sock',
      useAskpass: true,
      platform: 'win32',
    })

    expect(args).not.toContain('-M')
    expect(args).not.toContain('-S')
    expect(args).not.toContain('ControlPersist=no')
    expect(args).not.toContain('BatchMode=yes')
    expect(args).toContain('StrictHostKeyChecking=yes')
    expect(args).toContain('-J')
    expect(args).toContain('bastion.example.internal')
    expect(args).toContain('-i')
    expect(args).toContain('C:\\Users\\bob\\.ssh\\id_ed25519')
    expect(args).toContain('-p')
    expect(args).toContain('2201')
    expect(args.at(-1)).toBe('prod.example.internal')
  })

  it('rejects unsafe option values before spawning OpenSSH', () => {
    expect(() => { validateSshConnectionOptions({ host: '-oProxyCommand=evil' }) }).toThrow('Invalid SSH host')
    expect(() => { validateSshConnectionOptions({ host: 'good', username: '-root' }) }).toThrow('username')
    expect(() => { validateSshConnectionOptions({ host: 'good', port: 0 }) }).toThrow('port')
    expect(() => { validateSshConnectionOptions({ host: 'good', port: 70000 }) }).toThrow('port')
    expect(() => { validateSshConnectionOptions({ host: 'good', proxyJump: '-Jevil' }) }).toThrow('ProxyJump')
    expect(() => { validateSshConnectionOptions({ host: 'good', identityFile: '-i/etc/passwd' }) }).toThrow('identityFile')
  })
})

describe.skipIf(process.platform === 'win32')('ephemeral SSH_ASKPASS IPC delivery', () => {
  it('delivers the resolved secret lazily over a private socket without putting the secret in env', async () => {
    const resolveSecret = vi.fn(async () => 'super-secret-passphrase-123')
    const session = await createAskpassSession(resolveSecret)
    onTestFinished(async () => { await session.close() })

    expect(JSON.stringify(session.env)).not.toContain('super-secret-passphrase-123')
    const askpassScript = session.env.SSH_ASKPASS ?? ''
    expect(askpassScript).toBeTruthy()
    expect(session.env.SSH_ASKPASS_REQUIRE).toBe('force')
    expect(resolveSecret).not.toHaveBeenCalled()

    const { stdout } = await execFileAsync(askpassScript, ['Enter passphrase:'], {
      env: { ...process.env, ...session.env },
    })
    expect(stdout).toBe('super-secret-passphrase-123\n')
    expect(resolveSecret).toHaveBeenCalledTimes(1)
  })
})

describe('SSH host health probe', () => {
  it('parses remote OS, Node availability, and helper presence from a healthy host', async () => {
    const executor: SshCommandExecutor = vi.fn(async (_binary, args) => {
      expect(args).toContain('-J')
      expect(args).toContain('jump.example')
      return {
        exitCode: 0,
        stdout: 'orsus-ok\nLinux x86_64\norsus-node v24.1.0 /usr/bin/node\norsus-helper-ok\n',
        stderr: '',
      }
    })

    const result = await probeHost({
      host: 'gpu.example',
      username: 'ubuntu',
      port: 2222,
      proxyJump: 'jump.example',
      helperPath: '/opt/orsus/helper',
      platform: 'linux',
    }, undefined, executor)

    expect(result).toMatchObject({
      ok: true,
      remoteOs: 'Linux x86_64',
      hasNode: true,
      nodePath: '/usr/bin/node',
      hasHelper: true,
    })
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
  })

  it('reports unreachable hosts and missing Node cleanly without throwing', async () => {
    const unreachable: SshCommandExecutor = async () => ({
      exitCode: 255,
      stdout: '',
      stderr: 'ssh: connect to host bad.example port 22: Connection refused',
    })
    const failed = await probeHost({ host: 'bad.example' }, undefined, unreachable)
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('Connection refused')

    const noNode: SshCommandExecutor = async () => ({
      exitCode: 0,
      stdout: 'orsus-ok\nLinux aarch64\n\n',
      stderr: '',
    })
    const minimal = await probeHost({ host: 'alpine.example' }, undefined, noNode)
    expect(minimal).toMatchObject({ ok: true, remoteOs: 'Linux aarch64', hasNode: false, hasHelper: false })
  })
})

describe('automatic remote helper bootstrap', () => {
  it('selects pre-installed helper when verified, uploads Node helper when absent, and falls back to POSIX without Node', async () => {
    const preinstalledExec: SshCommandExecutor = async () => ({
      exitCode: 0,
      stdout: 'orsus-ok\nLinux x86_64\norsus-node v24.1.0 /usr/bin/node\norsus-helper-ok\n',
      stderr: '',
    })
    const installed = await bootstrapRemoteHelper({
      host: 'host-a',
      remoteWorkdir: '/srv/work',
      helperPath: '/opt/orsus/helper',
      helperHash: 'b'.repeat(64),
    }, undefined, preinstalledExec)
    expect(installed.mode).toBe('installed')
    if (installed.mode === 'installed') {
      expect(installed.helper).toBe('/opt/orsus/helper')
      expect(installed.helperHash).toBe('b'.repeat(64))
    }

    const calls: { args: readonly string[]; stdin?: string | Uint8Array | undefined }[] = []
    const nodeUploadExec: SshCommandExecutor = async (_bin, args, opts) => {
      calls.push({ args, stdin: opts.stdin })
      if (calls.length === 1) {
        return { exitCode: 0, stdout: 'orsus-ok\nLinux x86_64\norsus-node v24.1.0 /usr/local/bin/node\n', stderr: '' }
      }
      return { exitCode: 0, stdout: `/home/alice/.orsus/helper-${REMOTE_NODE_HELPER_HASH.slice(0, 16)}.mjs\n`, stderr: '' }
    }
    const bootstrapped = await bootstrapRemoteHelper({
      host: 'host-b',
      remoteWorkdir: '/home/alice/project',
    }, undefined, nodeUploadExec)
    expect(bootstrapped.mode).toBe('bootstrapped-node')
    if (bootstrapped.mode === 'bootstrapped-node') {
      expect(bootstrapped.helper).toBe(`/home/alice/.orsus/helper-${REMOTE_NODE_HELPER_HASH.slice(0, 16)}.mjs`)
      expect(bootstrapped.helperHash).toBe(REMOTE_NODE_HELPER_HASH)
      expect(bootstrapped.launch).toEqual({ kind: 'node-script', node: '/usr/local/bin/node' })
    }
    expect(calls[1]?.stdin).toBe(REMOTE_NODE_HELPER_SOURCE)

    const uploads: string[] = []
    const withWorker = await bootstrapRemoteHelper({ host: 'host-b', ptcBootstrap: 'export {}' }, undefined, async (_bin, args, opts) => {
      if (typeof opts.stdin === 'string' && args.at(-1) !== '/bin/sh -s') uploads.push(opts.stdin)
      const name = /\$dir\/([\w-]+\.mjs)/u.exec(args.at(-1) ?? '')?.[1]
      return { exitCode: 0, stderr: '', stdout: name === undefined ? 'orsus-ok\nLinux x86_64\norsus-node v24.1.0 /usr/local/bin/node\n' : `/home/alice/.cache/orsus/${name}\n` }
    })
    const workerHash = createHash('sha256').update('export {}').digest('hex')
    expect(uploads).toEqual([REMOTE_NODE_HELPER_SOURCE, 'export {}'])
    expect(withWorker).toMatchObject({
      mode: 'bootstrapped-node',
      launch: {
        kind: 'node-script',
        node: '/usr/local/bin/node',
        bootstrapPath: `/home/alice/.cache/orsus/ptc-worker-${workerHash.slice(0, 16)}.mjs`,
        bootstrapHash: workerHash,
      },
    })

    const installedScript = async (node: string) => {
      const target = { host: 'host-a', remoteWorkdir: '/srv/work', helperPath: '/opt/orsus/helper.mjs', helperHash: 'b'.repeat(64) }
      return (await bootstrapRemoteHelper(target, undefined, async () => ({
        exitCode: 0, stdout: `orsus-ok\nLinux x86_64\n${node === '' ? '' : `orsus-node v24.1.0 ${node}`}\norsus-helper-ok\n`, stderr: '',
      })))
    }
    expect(await installedScript('/usr/local/bin/node')).toMatchObject({
      mode: 'installed', launch: { kind: 'node-script', node: '/usr/local/bin/node' },
    })
    expect(await installedScript('')).toMatchObject({ mode: 'installed', launch: { kind: 'node-script', node: '/usr/bin/node' } })

    await expect(bootstrapRemoteHelper({ host: 'host-b', remoteWorkdir: '/home/alice' }, undefined, async (_bin, args) => ({
      exitCode: 0, stderr: '', stdout: args.at(-1) === '/bin/sh -s' ? 'orsus-ok\nLinux x86_64\norsus-node v24.1.0 /usr/local/bin/node\n' : 'Welcome\n',
    }))).rejects.toThrow('did not return an absolute remote script path')

    const posixOnlyExec: SshCommandExecutor = async () => ({
      exitCode: 0,
      stdout: 'orsus-ok\nLinux armv7l\n\n',
      stderr: '',
    })
    const fallback = await bootstrapRemoteHelper({
      host: 'host-c',
      remoteWorkdir: '/workspace',
    }, undefined, posixOnlyExec)
    expect(fallback.mode).toBe('posix-fallback')
    if (fallback.mode === 'posix-fallback') {
      expect(fallback.connection).toBeInstanceOf(PosixSshFallbackConnection)
      await fallback.connection.dispose()
    }
  })

  it.skipIf(process.platform === 'win32')('runs the uploaded REMOTE_NODE_HELPER_SOURCE live over SshRpcPeer with full CRUD', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orsus-boot-helper-')))
    const work = join(dir, 'work')
    const script = join(dir, 'helper.mjs')
    await writeFile(script, REMOTE_NODE_HELPER_SOURCE, 'utf8')
    const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] })
    const peer = new SshRpcPeer(child.stdout, child.stdin, 4 * 1024 * 1024, 16, async () => null)
    onTestFinished(async () => {
      peer.close()
      child.kill('SIGTERM')
      await rm(dir, { recursive: true, force: true })
    })

    const hello = await peer.request(
      'hello',
      { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 },
      z.looseObject({ protocol: z.number(), hash: z.string() }),
    )
    expect(hello).toMatchObject({ protocol: SSH_PROTOCOL_VERSION, hash: REMOTE_NODE_HELPER_HASH })

    const policy = { mode: 'workspace-write', workspaceRoot: dir }
    const subTarget = await peer.request('fs.resolve', { path: 'work/sub' }, targetSchema)
    const mk = await peer.request('fs.mkdir', { target: subTarget, recursive: true, policy }, mkdirResultSchema)
    expect(mk.target.targetKey).toContain('work/sub')

    const fileTarget = await peer.request('fs.resolve', { path: 'work/sub/data.bin' }, targetSchema)
    const raw = Buffer.from([9, 8, 7, 6])
    const wb = await peer.request(
      'fs.writeBytes',
      { target: fileTarget, data: raw.toString('base64'), policy },
      writeBytesResultSchema,
    )
    expect(wb).toMatchObject({ operation: 'create', bytes: 4 })
    const readB64 = await peer.request('fs.readBytes', { target: fileTarget, maxBytes: 1024 }, z.string())
    expect(Buffer.from(readB64, 'base64')).toEqual(raw)

    const movedTarget = await peer.request('fs.resolve', { path: 'work/moved.bin' }, targetSchema)
    const renamed = await peer.request('fs.rename', { from: fileTarget, to: movedTarget, policy }, renameResultSchema)
    expect(renamed.target.targetKey).toBe(join(work, 'moved.bin'))

    const del = await peer.request('fs.delete', { target: movedTarget, recursive: false, policy }, deleteResultSchema)
    expect(del).toEqual({ deleted: true })

    await expect(peer.request('fs.delete', {
      target: { targetKey: dir, displayPath: '.' },
      recursive: true,
      policy,
    }, deleteResultSchema)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })

    await peer.request('close', {}, z.null())
  })
})

describe.skipIf(process.platform === 'win32')('processes of the uploaded helper', () => {
  async function started(env: NodeJS.ProcessEnv = process.env, source = REMOTE_NODE_HELPER_SOURCE) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orsus-boot-control-')))
    const script = join(dir, 'helper.mjs')
    await writeFile(script, source, 'utf8')
    const child = spawn(process.execPath, [script], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const peer = new SshRpcPeer(child.stdout, child.stdin, 4 * 1024 * 1024, 16, async () => null)
    onTestFinished(async () => {
      peer.close()
      child.kill('SIGTERM')
      await rm(dir, { recursive: true, force: true })
    })
    const collected = { stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 }, control: 'pipe' } }
    const prepare = async (argv: readonly string[], streams: Record<string, unknown> = collected) => await peer.request('process.prepare', {
      argv, cwd: dir, env: {}, graceMs: 1000, ...streams,
    }, preparedSchema)
    const connect = async (name: string, endpoint: SshStreamEndpoint): Promise<TLSSocket> => {
      const socket = await authenticateStream(createConnection({ path: endpoint.path, allowHalfOpen: true }), endpoint.capability, 5000)
      return name === 'control' ? socket : socket.resume()
    }
    return { dir, peer, prepare, connect, child, script }
  }

  it('reports the digest of the PTC worker and connects a child to its control channel', async () => {
    const { dir, peer, prepare, connect } = await started()
    const bootstrapPath = join(dir, 'worker.mjs')
    const worker = `import { Socket } from 'node:net'
      const channel = new Socket({ fd: 7, readable: true, writable: true })
      channel.once('data', (chunk) => { channel.end(process.env.ORSUS_SUBPROCESS_CONTROL + ':' + chunk) })`
    await writeFile(bootstrapPath, worker, 'utf8')
    const hello = await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000, bootstrapPath }, helloSchema)
    expect(hello.bootstrapHash).toBe(createHash('sha256').update(worker).digest('hex'))

    const { id, streams } = await prepare([process.execPath, bootstrapPath])
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => [name, await connect(name, endpoint)] as const)))
    await peer.request('process.start', { id }, z.object({}))
    const received = once(sockets.control!, 'data')
    sockets.control!.resume().write('ping')
    expect(String((await received)[0])).toBe('pipe:ping')
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('refuses a program that cannot start and keeps serving', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare([join(dir, 'missing')])
    const sockets = await Promise.all(Object.entries(streams).map(([name, endpoint]) => connect(name, endpoint)))
    await expect(peer.request('process.start', { id }, z.object({}))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await peer.request('heartbeat', {}, z.null())).toBeNull()
    for (const socket of sockets) socket.destroy()
  })

  const pipes = { stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } }
  const outcomeSchema = z.looseObject({ outcome: z.object({ exitCode: z.number().nullable(), signal: z.string().nullable() }) })

  it.each([
    ['stops reading its input', 'exec 0<&-; sleep 0.2; exit 4', 'stdin', { exitCode: 4, signal: null }],
    ['writes to an output that the client closed', 'while :; do echo line; done', 'stdout', { exitCode: null, signal: 'SIGPIPE' }],
  ] as const)('keeps serving when a command %s', async (_case, script, stream, outcome) => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare(['/bin/sh', '-c', script], pipes)
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => {
        const socket = await connect(name, endpoint)
        socket.on('error', () => {})
        return [name, socket] as const
      })))
    await peer.request('process.start', { id }, z.object({}))
    if (stream === 'stdin') sockets.stdin!.write(Buffer.alloc(4 * 1024 * 1024))
    else {
      await once(sockets.stdout!, 'data')
      sockets.stdout!.destroy()
    }
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome })
    expect(await peer.request('heartbeat', {}, z.null())).toBeNull()
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('refuses a terminal program that cannot start and keeps serving', async () => {
    const { dir, peer, prepare, connect } = await started({ ...process.env, PATH: '/nonexistent' })
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare([join(dir, 'missing')], { terminal: { cols: 80, rows: 24 } })
    const terminal = await connect('terminal', streams.terminal!)
    await expect(peer.request('process.start', { id }, z.object({}))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await peer.request('heartbeat', {}, z.null())).toBeNull()
    terminal.destroy()
  })

  it('closes the streams of a program that could not start', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare([join(dir, 'missing')], pipes)
    const sockets = await Promise.all(Object.entries(streams).map(([name, endpoint]) => connect(name, endpoint)))
    const closed = Promise.all(sockets.map(socket => once(socket.resume(), 'end')))
    await expect(peer.request('process.start', { id }, z.object({}))).rejects.toMatchObject({ code: 'ENOENT' })
    await closed
    for (const socket of sockets) socket.destroy()
  })

  it('does not run a command that was stopped while it was starting', async () => {
    const { dir, peer, prepare } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id } = await prepare(['/usr/bin/touch', join(dir, 'ran')], pipes)
    const start = expect(peer.request('process.start', { id }, z.object({}))).rejects.toThrow('SSH stream reservation closed')
    await peer.request('process.terminate', { id }, z.null())
    await start
    await expect(peer.request('process.start', { id }, z.object({}))).rejects.toThrow('Unknown process id')
    await expect(realpath(join(dir, 'ran'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a command as stopped once it and everything it started have ended', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const ignoring = 'trap "" TERM; while :; do sleep 0.05; done'
    const { id, streams } = await prepare(['/bin/sh', '-c', `(${ignoring}) & echo $!; ${ignoring}`], { ...pipes, graceMs: 300 })
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => [name, await connect(name, endpoint)] as const)))
    const pid = once(sockets.stdout!, 'data')
    await peer.request('process.start', { id }, z.object({}))
    const background = Number(String((await pid)[0]))
    expect(process.kill(background, 0)).toBe(true)
    await peer.request('process.terminate', { id }, z.null())
    expect(() => process.kill(background, 0)).toThrow('ESRCH')
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('ends with its connection although a prepared command was never connected', async () => {
    const { dir, peer, prepare, child } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    await prepare(['/bin/echo'], pipes)
    const exited = once(child, 'exit')
    child.stdin.end()
    expect((await exited)[0]).toBe(0)
  })

  it('delivers the last bytes of a stream to a slow reader before its bridge ends', async () => {
    const { dir, script } = await started()
    const path = join(dir, 'stdout')
    const bytes = 3 * 1024 * 1024
    const server = createServer((socket) => { socket.end(Buffer.alloc(bytes, 'x')) })
    onTestFinished(() => { server.close() })
    await new Promise<void>((resolve) => { server.listen(path, resolve) })
    const bridge = spawn(process.execPath, [script, 'stream-bridge', path], { stdio: ['pipe', 'pipe', 'pipe'] })
    const exited = once(bridge, 'close')
    bridge.stdin.end()
    let received = 0
    for await (const chunk of bridge.stdout) {
      received += (chunk as Buffer).length
      await new Promise((resolve) => { setTimeout(resolve, 2) })
    }
    expect(received).toBe(bytes)
    expect((await exited)[0]).toBe(0)
  })

  it('passes long typed input on completely and reports the exit code of a terminal program', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const text = 'x'.repeat(200_000)
    const command = `stty raw -echo; echo ready; head -c ${String(text.length)} | wc -c; exit 7`
    const { id, streams } = await prepare(['/bin/sh', '-c', command], { terminal: { cols: 80, rows: 24 } })
    const terminal = await connect('control', streams.terminal!)
    let output = ''
    const ready = Promise.withResolvers<undefined>()
    terminal.resume().on('data', (chunk: Buffer) => {
      output += chunk.toString()
      if (output.includes('ready')) ready.resolve(undefined)
    })
    await peer.request('process.start', { id }, z.object({ pid: z.number() }))
    await ready.promise
    await peer.request('terminal.write', { id, value: text }, z.null())
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome: { exitCode: 7 } })
    await vi.waitFor(() => { expect(output).toContain('200000') })
    terminal.destroy()
  })

  /** Runs `command` in a terminal and collects what it shows. */
  async function inTerminal(command: string, graceMs = 1000, env = process.env) {
    const helper = await started(env)
    const { dir, peer, prepare, connect } = helper
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare(['/bin/sh', '-c', command], { graceMs, terminal: { cols: 80, rows: 24 } })
    const terminal = await connect('terminal', streams.terminal!)
    onTestFinished(() => { terminal.destroy() })
    let output = ''
    terminal.on('data', (chunk: Buffer) => { output += chunk.toString() })
    const ended = once(terminal, 'end')
    await peer.request('process.start', { id }, z.object({ pid: z.number() }))
    const shows = async (text: string): Promise<string> => {
      await vi.waitFor(() => { expect(output).toContain(text) }, 10_000)
      return output
    }
    const done = () => peer.request('process.done', { id }, outcomeSchema)
    return { ...helper, id, shows, done, ended }
  }

  it.each(['KILL', 'TERM'])('reports a terminal program that ended with SIG%s', async (signal) => {
    const { done } = await inTerminal(`kill -${signal} $$`)
    expect(await done()).toMatchObject({ outcome: { exitCode: null, signal: `SIG${signal}` } })
  })

  it('stops every program of a terminal, also one that ignores the request', async () => {
    const ignoring = 'trap "" HUP TERM; while :; do sleep 0.05; done'
    const { peer, id, shows, done } = await inTerminal(`set -m; (${ignoring}) & echo "pid=$!."; ${ignoring}`, 300)
    const background = Number(/pid=(\d+)\./u.exec(await shows('.'))![1])
    expect(process.kill(background, 0)).toBe(true)
    await peer.request('process.terminate', { id }, z.null())
    await programGone(background)
    expect(await done()).toMatchObject({ outcome: { exitCode: null, signal: 'SIGKILL' } })
  })

  it('stops the programs of a terminal when the helper is killed', async () => {
    const { child, shows } = await inTerminal('trap "" HUP TERM; echo "pid=$$."; while :; do sleep 0.05; done', 300)
    const program = Number(/pid=(\d+)\./u.exec(await shows('.'))![1])
    child.kill('SIGKILL')
    await programGone(program)
  })

  it.each([
    ['is silent', '/bin/sleep 30'],
    ['keeps writing', 'while :; do echo line; done'],
    ['writes a little all the time', 'while :; do echo line; /bin/sleep 0.01; done'],
  ])('ends a terminal without Python although a program that it left running %s', async (_case, program) => {
    const { peer, id, shows, done, ended } = await inTerminal(
      `(${program}) & echo "pid=$!."; exit 4`, 200, { ...process.env, PATH: '/nonexistent' })
    const left = Number(/pid=(\d+)\./u.exec(await shows('pid='))![1])
    expect(await done()).toMatchObject({ outcome: { exitCode: 4 } })
    await ended
    expect(process.kill(left, 0)).toBe(true)
    await peer.request('process.terminate', { id }, z.null())
    await programGone(left)
  })

  it('delivers a signal to a program that has closed its terminal', async () => {
    const { peer, id, shows, done } = await inTerminal(
      'trap "exit 3" INT; echo ready; exec 0<&- >/dev/null 2>&1; while :; do sleep 0.05; done')
    await shows('ready')
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    await peer.request('terminal.signal', { id, value: 'SIGINT' }, z.number())
    expect(await done()).toMatchObject({ outcome: { exitCode: 3, signal: null } })
  })

  it.skipIf(process.platform === 'linux')('stops every program of a terminal although listing the programs takes long', async () => {
    const bin = await mkdtemp(join(tmpdir(), 'orsus-slow-ps-'))
    onTestFinished(() => rm(bin, { recursive: true, force: true }))
    await writeFile(join(bin, 'ps'), '#!/bin/sh\n/bin/sleep 1.2\nexec /bin/ps "$@"\n', { mode: 0o755 })
    const ignoring = 'trap "" HUP TERM; while :; do /bin/sleep 0.05; done'
    const { peer, id, shows } = await inTerminal(
      `set -m; (${ignoring}) & echo "pid=$!."; ${ignoring}`, 300, { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` })
    const background = Number(/pid=(\d+)\./u.exec(await shows('.'))![1])
    await peer.request('process.terminate', { id }, z.null())
    await programGone(background)
  }, 20_000)

  it('delivers all output of a terminal program that ended before a slow reader has read it', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const command = 'head -c 400000 /dev/zero | tr "\\0" x'
    const { id, streams } = await prepare(['/bin/sh', '-c', command], { graceMs: 1, terminal: { cols: 80, rows: 24 } })
    const terminal = await connect('control', streams.terminal!)
    onTestFinished(() => { terminal.destroy() })
    await peer.request('process.start', { id }, z.object({ pid: z.number() }))
    let received = 0
    for await (const chunk of terminal) {
      received += (chunk as Buffer).length
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    expect(received).toBe(400_000)
    expect(await peer.request('process.wait', { id }, z.boolean())).toBe(true)
  })

  /** Acknowledges collected output as a client does, after `delayMs`. */
  function acknowledge(socket: TLSSocket, delayMs: number): void {
    onTestFinished(() => { socket.destroy() })
    new SshRpcPeer(socket, socket, 64 * 1024, 1, async () => {
      await new Promise((resolve) => { setTimeout(resolve, delayMs) })
      return null
    })
  }

  it('reports the collected output of a command whose background program keeps writing', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const collect = { graceMs: 200, stdio: { stdin: 'ignore', stdout: { maxBytes: 8 }, stderr: { maxBytes: 8 } } }
    const { id, streams } = await prepare(['/bin/sh', '-c', '(while :; do echo x; done) & exit 5'], collect)
    for (const endpoint of Object.values(streams)) acknowledge(await connect('control', endpoint), 20)
    await peer.request('process.start', { id }, z.object({}))
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome: { exitCode: 5 } })
    await peer.request('process.terminate', { id }, z.null())
    expect(await peer.request('process.wait', { id }, z.boolean())).toBe(true)
  })

  it('can still stop a program that a command left running without open pipes', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare(['/bin/sh', '-c', 'sleep 30 >/dev/null 2>&1 & echo $!'], { ...pipes, graceMs: 300 })
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => [name, await connect(name, endpoint)] as const)))
    const pid = once(sockets.stdout!, 'data')
    await peer.request('process.start', { id }, z.object({}))
    const left = Number(String((await pid)[0]))
    onTestFinished(() => { try { process.kill(left) } catch (_ended: unknown) { /* The test stopped it. */ } })
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome: { exitCode: 0 } })
    let ended = false
    const waiting = peer.request('process.wait', { id }, z.boolean()).then((result) => {
      ended = true
      return result
    })
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect(ended).toBe(false)
    await peer.request('process.terminate', { id }, z.null())
    expect(await waiting).toBe(true)
    await programGone(left)
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('collects output for a client that follows the protocol', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const collect = { stdio: { stdin: 'ignore', stdout: { maxBytes: 8 }, stderr: { maxBytes: 8 } } }
    const { id, streams } = await prepare(['/bin/sh', '-c', 'echo first; sleep 0.3; echo second'], collect)
    const tails: string[] = []
    for (const [name, endpoint] of Object.entries(streams)) {
      const socket = await connect('control', endpoint)
      onTestFinished(() => { socket.destroy() })
      new SshRpcPeer(socket, socket, 64 * 1024, 1, async (method, params) => {
        const { tail } = z.object({ tail: z.string(), totalBytes: z.number() }).parse(params)
        if (name === 'stdout') tails.push(`${method}:${Buffer.from(tail, 'base64').toString()}`)
        return null
      })
    }
    await peer.request('process.start', { id }, z.object({}))
    const collected = z.looseObject({ collected: z.object({ stdout: z.object({ tail: z.string(), totalBytes: z.number() }) }) })
    const result = await peer.request('process.done', { id }, collected)
    expect(result.collected.stdout).toEqual({ tail: Buffer.from('\nsecond\n').toString('base64'), totalBytes: 13 })
    expect(tails).toContain('snapshot:first\n')
  })

  it('reports a command that left a program with open pipes running, and can still stop that program', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare(['/bin/sh', '-c', 'sleep 30 & echo $!'], { ...pipes, graceMs: 300 })
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => [name, await connect(name, endpoint)] as const)))
    const pid = once(sockets.stdout!, 'data')
    await peer.request('process.start', { id }, z.object({}))
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome: { exitCode: 0 } })
    const left = Number(String((await pid)[0]))
    expect(process.kill(left, 0)).toBe(true)
    await peer.request('process.terminate', { id }, z.null())
    await programGone(left)
    expect(await peer.request('process.wait', { id }, z.boolean())).toBe(true)
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('stops a command although a program outside its group holds the control channel', async () => {
    const { dir, peer, prepare, connect } = await started()
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const program = `const stdio = ['ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 7]
      const { pid } = require('node:child_process').spawn('sleep', ['30'], { detached: true, stdio })
      console.log(pid)
      setInterval(() => {}, 1000)`
    const { id, streams } = await prepare([process.execPath, '-e', program], { stdio: { ...pipes.stdio, control: 'pipe' }, graceMs: 300 })
    const sockets = Object.fromEntries(await Promise.all(Object.entries(streams)
      .map(async ([name, endpoint]) => [name, await connect(name, endpoint)] as const)))
    const pid = once(sockets.stdout!, 'data')
    await peer.request('process.start', { id }, z.object({}))
    const outside = Number(String((await pid)[0]))
    onTestFinished(() => { process.kill(outside) })
    await peer.request('process.terminate', { id }, z.null())
    expect(await peer.request('process.done', { id }, outcomeSchema)).toMatchObject({ outcome: { signal: 'SIGTERM' } })
    expect(await peer.request('process.wait', { id }, z.boolean())).toBe(true)
    for (const socket of Object.values(sockets)) socket.destroy()
  })

  it('releases a prepared command that nobody starts', async () => {
    const source = REMOTE_NODE_HELPER_SOURCE.replace('PREPARATION_MS = 30000', 'PREPARATION_MS = 200')
    const { dir, peer, prepare } = await started(process.env, source)
    await peer.request('hello', { protocol: SSH_PROTOCOL_VERSION, workspace: dir, leaseMs: 30_000 }, helloSchema)
    const { id, streams } = await prepare(['/bin/echo'], pipes)
    await vi.waitFor(async () => { await expect(realpath(streams.stdout!.path)).rejects.toMatchObject({ code: 'ENOENT' }) })
    await expect(peer.request('process.start', { id }, z.object({}))).rejects.toThrow('Unknown process id')
  })
})

describe.skipIf(process.platform === 'win32')('OpenSSH processes that end early', () => {
  /** An executable that stands in for OpenSSH. */
  async function fakeSsh(script: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-fake-ssh-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const binary = join(dir, 'ssh')
    await writeFile(binary, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    return binary
  }
  const large = Buffer.alloc(4 * 1024 * 1024, 'x')

  it('reports the exit code and message of a command that did not read its input', async () => {
    const binary = await fakeSsh('exec 0<&-; echo "permission denied" >&2; sleep 0.2; exit 13')
    await expect(execSshCommand(binary, [], { stdin: large.toString(), timeoutMs: 10_000 }))
      .resolves.toEqual({ stdout: '', stderr: 'permission denied\n', exitCode: 13 })
  })

  it.each([
    ['stops reading', 'exec 0<&-; sleep 0.2; exit 1'],
    ['ends at once', 'exit 1'],
  ])('ends the stream of a Windows client whose bridge %s', async (_case, bridge) => {
    const binary = await fakeSsh(`case "$*" in *stream-bridge*) ${bridge};; esac; exec cat`)
    const transport = new SshTransport({
      host: 'windows-alias', launch: { kind: 'executable' }, helper: '/opt/orsus/dsh-ssh-helper', requestTimeoutMs: 5000,
      platform: 'win32', sshBinary: binary,
    })
    onTestFinished(() => transport.close())
    const channel = await transport.open()
    const socket = await channel.openStream({ path: '/run/orsus-helper/h-1/stdin', capability: 'b'.repeat(64) })
    socket.on('error', () => {})
    const closed = once(socket.resume(), 'close')
    socket.end(large)
    await closed
  })

  it('refuses the stream of a Windows client whose bridge cannot start', async () => {
    const binary = await fakeSsh('exec cat')
    const transport = new SshTransport({
      host: 'windows-alias', launch: { kind: 'executable' }, helper: '/opt/orsus/dsh-ssh-helper', requestTimeoutMs: 5000,
      platform: 'win32', sshBinary: binary,
    })
    onTestFinished(() => transport.close())
    const channel = await transport.open()
    await rm(binary)
    const socket = await channel.openStream({ path: '/run/orsus-helper/h-1/stdin', capability: 'b'.repeat(64) })
    socket.on('error', () => {})
    socket.end()
    await once(socket.resume(), 'close')
  })
})

describe('auto-reconnecting SSH connection state machine', () => {
  function makeHello(attempt: number): HelperHello {
    return {
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v24.19.0',
      executable: `/opt/helper-${attempt}`,
      root: `/tmp/remote-${attempt}`,
      workspace: '/workspace',
    }
  }

  function createMockSession(attempt: number) {
    const closeListeners = new Set<(error: Error) => void>()
    const session: ManagedRemoteHelperSession = {
      ready: Promise.resolve(makeHello(attempt)),
      ptcLaunch: { kind: 'embedded', executable: `/opt/helper-${attempt}` },
      request: async <T>(method: string, params: unknown, result: z.ZodType<T>): Promise<T> => {
        return result.parse({ attempt, method, params })
      },
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => { closeListeners.delete(listener) }
      },
    }
    return {
      session,
      drop(reason: string): void {
        for (const listener of [...closeListeners]) listener(new Error(reason))
      },
    }
  }

  it('computes bounded exponential backoff delays', () => {
    const policy = { baseDelayMs: 100, maxDelayMs: 500 }
    expect(computeReconnectDelayMs(1, policy)).toBe(100)
    expect(computeReconnectDelayMs(2, policy)).toBe(200)
    expect(computeReconnectDelayMs(3, policy)).toBe(400)
    expect(computeReconnectDelayMs(4, policy)).toBe(500)
  })

  it('reconnects with exponential backoff after drop, re-registers in ctx.remoteHelper, and resumes RPC seamlessly', async () => {
    const ctx = new Context()
    const rhFiber = await ctx.plugin(RemoteHelperService)
    const delays: number[] = []
    const states: SshConnectionStateChange[] = []
    const created: ReturnType<typeof createMockSession>[] = []
    let openCount = 0

    const connectedCalls: number[] = []
    const reconnecting = new ReconnectingRemoteHelperConnection({
      policy: { enabled: true, maxRetries: 3, baseDelayMs: 50, maxDelayMs: 400 },
      sleep: async (ms) => { delays.push(ms) },
      onConnected: (conn) => {
        connectedCalls.push(openCount)
        ctx.remoteHelper.replaceConnection('ssh-gpu', conn)
      },
      openSession: async () => {
        openCount += 1
        if (openCount === 2) throw new Error('temporary network outage')
        const createdSession = createMockSession(openCount)
        created.push(createdSession)
        return createdSession.session
      },
    })
    reconnecting.onStateChange((change) => { states.push(change) })
    onTestFinished(async () => {
      await reconnecting.dispose()
      await rhFiber.dispose()
    })

    await reconnecting.ready
    expect(reconnecting.state).toBe('connected')
    const schema = z.object({ attempt: z.number(), method: z.string() })
    expect(await reconnecting.request('ping', {}, schema)).toEqual({ attempt: 1, method: 'ping' })
    expect(ctx.remoteHelper.getConnection('ssh-gpu')).toBe(reconnecting)
    expect(connectedCalls).toEqual([1])

    // Simulate transient SSH transport drop.
    created[0]?.drop('ssh master exited with code 255')

    await vi.waitFor(() => {
      expect(reconnecting.state).toBe('connected')
      expect(created).toHaveLength(2)
    })

    expect(delays).toEqual([50, 100])
    expect(states.map(s => s.state)).toEqual(['connected', 'reconnecting', 'reconnecting', 'connected'])
    expect(await reconnecting.request('ping', {}, schema)).toEqual({ attempt: 3, method: 'ping' })
    expect(ctx.remoteHelper.getConnection('ssh-gpu')).toBe(reconnecting)
    expect(connectedCalls).toEqual([1, 3])
  })

  it('transitions to disconnected once bounded reconnect retries are exhausted', async () => {
    const delays: number[] = []
    const states: SshConnectionStateChange[] = []
    let first: ReturnType<typeof createMockSession> | undefined
    let attempt = 0

    const reconnecting = new ReconnectingRemoteHelperConnection({
      policy: { enabled: true, maxRetries: 2, baseDelayMs: 25, maxDelayMs: 100 },
      sleep: async (ms) => { delays.push(ms) },
      openSession: async () => {
        attempt += 1
        if (attempt === 1) {
          first = createMockSession(1)
          return first.session
        }
        throw new Error(`dial failed #${attempt}`)
      },
    })
    reconnecting.onStateChange((change) => { states.push(change) })
    onTestFinished(async () => { await reconnecting.dispose() })

    await reconnecting.ready
    first?.drop('tcp reset')

    await vi.waitFor(() => {
      expect(reconnecting.state).toBe('disconnected')
    })
    expect(delays).toEqual([25, 50])
    expect(states.map(s => s.state)).toEqual(['connected', 'reconnecting', 'reconnecting', 'disconnected'])
    expect(states.at(-1)?.error?.message).toContain('dial failed #3')
  })
})
