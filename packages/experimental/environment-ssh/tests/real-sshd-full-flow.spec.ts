/**
 * Real live OpenSSH `sshd` full-lifecycle E2E verification:
 * 1. Quick-paste command parsing (`parseSshCommandString`)
 * 2. Local `~/.ssh/config` import (`SshProfilesService.importSshConfig`)
 * 3. Durable profile upsert + vault secret isolation for a passphrase-protected Ed25519 key (`SSH_ASKPASS`)
 * 4. Real SSH health probe (`SshProfilesService.testConnection`)
 * 5. Real remote directory browsing (`SshProfilesService.listRemoteDirectories`)
 * 6. Real `SshEnvironmentProvider` connect & `REMOTE_NODE_HELPER_SOURCE` auto-bootstrap over `/usr/bin/ssh`
 * 7. Real remote execution (`process.*` + `sandbox`), remote filesystem CRUD (`fs.*`), and interactive PTY (`terminal.*`)
 */

import { execFile as execFileCb, spawn, type ChildProcess } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import { EnvironmentId, type EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import type { RemoteHelperConnection as RawRemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  SshEnvironmentProvider,
  SshProfileStore,
  SshProfilesService,
  createProfileSshLinkFactory,
  parseSshCommandString,
  sshImageRef,
} from '../src/index.ts'

const execFile = promisify(execFileCb)

async function allocatePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close((closeErr) => {
        if (closeErr) reject(closeErr)
        else resolve(port)
      })
    })
  })
}

async function waitForTcpPort(port: number, timeoutMs: number): Promise<void> {
  const { createConnection } = await import('node:net')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const connected = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        socket.destroy()
        resolve(false)
      })
    })
    if (connected) return
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  throw new Error(`Timed out waiting for sshd on 127.0.0.1:${String(port)}`)
}

function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length, 0)
  return Buffer.concat([head, body])
}

function createVaultCredentials(): {
  readonly service: Context['credentials']
  readonly stored: Map<string, string>
} {
  const stored = new Map<string, string>()
  const service = {
    resolve: async (ref: CredentialRef) => {
      const value = stored.get(ref)
      return value === undefined ? undefined : { ref, value, source: 'vault' as const }
    },
    set: async (ref: CredentialRef, value: string) => {
      stored.set(ref, value)
    },
    unset: async (ref: CredentialRef) => stored.delete(ref),
    describe: async (ref: CredentialRef) => ({
      ref,
      configured: stored.has(ref),
      source: stored.has(ref) ? ('vault' as const) : ('unset' as const),
    }),
  } as never as Context['credentials']
  return { service, stored }
}

async function findSshdBinary(): Promise<string | undefined> {
  for (const candidate of ['/usr/sbin/sshd', '/sbin/sshd', '/opt/homebrew/sbin/sshd', '/usr/local/sbin/sshd']) {
    try {
      await access(candidate)
      return candidate
    } catch (_accessError: unknown) {
      // Try next standard sshd installation path.
    }
  }
  return undefined
}

const sshdPath = await findSshdBinary()
const shouldRun = process.platform !== 'win32' && sshdPath !== undefined

describe.skipIf(!shouldRun)('real live sshd full-lifecycle E2E', () => {
  let rootDir = ''
  let workdir = ''
  let port = 0
  let username = ''
  let plainKeyPath = ''
  let passphraseKeyPath = ''
  let sshConfigPath = ''
  let sshdProcess: ChildProcess | undefined
  let sshdLog = ''
  const keyPassphrase = 'orsus-real-sshd-passphrase-42'

  beforeAll(async () => {
    const rawTmp = await mkdtemp(join(tmpdir(), 'orsus-real-sshd-'))
    rootDir = await realpath(rawTmp)
    workdir = join(rootDir, 'remote-workspace')
    await mkdir(join(workdir, 'alpha'), { recursive: true })
    await mkdir(join(workdir, 'beta'), { recursive: true })
    await mkdir(join(workdir, 'gamma'), { recursive: true })

    username = userInfo().username
    port = await allocatePort()

    const hostKeyPath = join(rootDir, 'ssh_host_ed25519_key')
    plainKeyPath = join(rootDir, 'client_ed25519')
    passphraseKeyPath = join(rootDir, 'client_pass_ed25519')
    const authKeysPath = join(rootDir, 'authorized_keys')
    const pidFile = join(rootDir, 'sshd.pid')
    const sshdConfigPath = join(rootDir, 'sshd_config')

    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKeyPath])
    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', plainKeyPath])
    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', keyPassphrase, '-f', passphraseKeyPath])

    const { readFile } = await import('node:fs/promises')
    const hostPub = await readFile(`${hostKeyPath}.pub`, 'utf8')
    await writeFile(join(rootDir, 'known_hosts'), `[127.0.0.1]:${String(port)} ${hostPub.trim()}\n`, 'utf8')
    const plainPub = await readFile(`${plainKeyPath}.pub`, 'utf8')
    const passPub = await readFile(`${passphraseKeyPath}.pub`, 'utf8')
    await writeFile(authKeysPath, `${plainPub.trim()}\n${passPub.trim()}\n`, 'utf8')
    await chmod(hostKeyPath, 0o600)
    await chmod(plainKeyPath, 0o600)
    await chmod(passphraseKeyPath, 0o600)
    await chmod(authKeysPath, 0o600)

    const nodeBinDir = dirname(process.execPath)
    const remotePath = `${nodeBinDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
    await writeFile(sshdConfigPath, [
      `Port ${String(port)}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${hostKeyPath}`,
      `PidFile ${pidFile}`,
      `AuthorizedKeysFile ${authKeysPath}`,
      `Banner ${join(rootDir, 'banner')}`,
      'PubkeyAuthentication yes',
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      'UsePAM no',
      'StrictModes no',
      'AllowTcpForwarding yes',
      'AllowStreamLocalForwarding yes',
      `SetEnv PATH=${remotePath} HOME=${rootDir}`,
      'Subsystem sftp internal-sftp',
    ].join('\n') + '\n', 'utf8')

    await writeFile(join(rootDir, 'banner'), '# 欢迎 banner line\n'.repeat(200), 'utf8')
    // A host as a person writes it: known by its alias only to this file, with forwardings and a command of its own.
    await writeFile(join(rootDir, 'person_hosts'), [
      'Host person-host',
      '  HostName 127.0.0.1',
      `  Port ${String(port)}`,
      `  User ${username}`,
      `  IdentityFile ${plainKeyPath}`,
      `  UserKnownHostsFile ${join(rootDir, 'known_hosts')}`,
      `  RemoteForward 127.0.0.1:${String(port)} 127.0.0.1:1`,
      '  ExitOnForwardFailure yes',
      '  RemoteCommand echo not-the-helper',
    ].join('\n') + '\n', 'utf8')
    await writeFile(join(rootDir, 'person_config'), `Include ${join(rootDir, 'person_hosts')}\n`, 'utf8')

    sshConfigPath = join(rootDir, 'ssh_config')
    await writeFile(sshConfigPath, [
      '# Local ephemeral sshd test entry',
      'Host real-sshd-imported',
      '  HostName 127.0.0.1',
      `  Port ${String(port)}`,
      `  User ${username}`,
      `  IdentityFile ${plainKeyPath}`,
      '  StrictHostKeyChecking yes',
    ].join('\n') + '\n', 'utf8')

    sshdProcess = spawn(sshdPath as string, ['-D', '-e', '-f', sshdConfigPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    sshdProcess.stdout?.on('data', (chunk: Buffer) => { sshdLog += chunk.toString('utf8') })
    sshdProcess.stderr?.on('data', (chunk: Buffer) => { sshdLog += chunk.toString('utf8') })

    await waitForTcpPort(port, 5_000)
  }, 20_000)

  afterAll(async () => {
    if (sshdProcess !== undefined && sshdProcess.exitCode === null) {
      sshdProcess.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          sshdProcess?.kill('SIGKILL')
          resolve()
        }, 2_000)
        sshdProcess?.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    if (rootDir.length > 0) {
      await rm(rootDir, { recursive: true, force: true })
    }
  }, 15_000)

  it('connects a host of the config file by its alias, over its banner and failing forwardings', async () => {
    const ctx = new Context()
    const configPath = join(rootDir, 'person_config')
    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: { open: () => Promise.reject(new Error('unused')) },
      profileLinks: createProfileSshLinkFactory({ hostCtx: ctx, sshConfigFile: configPath, ptcBootstrap: async () => 'export {}' }),
    })
    const profiles = new SshProfilesService(ctx, {
      store: new SshProfileStore({ jsonPath: join(rootDir, 'person-profiles.json') }),
      provider,
      defaultSshConfigPath: configPath,
      homeDir: rootDir,
    })
    try {
      await profiles.importSshConfig({ alias: 'person-host' })
      const health = await profiles.testConnection('person-host')
      expect(health.ok, `probe error: ${health.error ?? ''}\nsshd log:\n${sshdLog}`).toBe(true)
      const created = await provider.create({
        provider: 'ssh',
        isolation: 'remote',
        image: sshImageRef('person-host'),
        resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
        network: { posture: 'balanced' },
        volumes: [],
        idleSuspendMinutes: 30,
        destroyAfterDays: 7,
        guiIdleStopMinutes: 15,
      }, EnvironmentId('env-person-host'))
      await provider.start(created.instanceId)
      expect(provider.connectionStateOf('person-host')).toBe('connected')
      // A released host connects again when it is chosen again.
      await provider.stop(created.instanceId)
      await provider.start(created.instanceId)
      expect(provider.connectionStateOf('person-host')).toBe('connected')
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
    }
  // A probe and two helper starts, each over several new ssh connections and Node processes.
  }, 20_000)

  it('runs the full real SSH flow: quick-paste, config import, vault askpass, probe, directory browse, helper bootstrap, exec, sandbox, fs CRUD, and PTY terminal', async () => {
    // 1. Quick-paste parser
    const parsedCmd = parseSshCommandString(`ssh -p ${String(port)} -i ${passphraseKeyPath} ${username}@127.0.0.1:${workdir}`)
    expect(parsedCmd).toEqual({
      alias: '127.0.0.1',
      host: '127.0.0.1',
      port,
      username,
      authMethod: 'key',
      identityFile: passphraseKeyPath,
      remoteWorkdir: workdir,
    })

    const ctx = new Context()
    const { service: creds, stored: vault } = createVaultCredentials()
    ctx.provide('credentials', creds)

    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: {
        open: () => Promise.reject(new Error('Static links should not be invoked for dynamic SSH profiles')),
      },
      // This flow runs no PTC code, and the built PTC worker is absent from a clean checkout.
      profileLinks: createProfileSshLinkFactory({ hostCtx: ctx, knownHostsFile: join(rootDir, 'known_hosts'), ptcBootstrap: async () => 'export {}' }),
    })

    const store = new SshProfileStore({ jsonPath: join(rootDir, 'profiles.json') })
    const profiles = new SshProfilesService(ctx, {
      store,
      provider,
      defaultSshConfigPath: sshConfigPath,
      homeDir: rootDir,
      knownHostsFile: join(rootDir, 'known_hosts'),
    })

    try {
      // 2. Import from ~/.ssh/config
      const imported = await profiles.importSshConfig()
      expect(imported.imported.map(entry => entry.alias)).toEqual(['real-sshd-imported'])
      const importedHealth = await profiles.testConnection('real-sshd-imported')
      expect(importedHealth.ok, `sshd log:\n${sshdLog}`).toBe(true)
      expect(importedHealth.hasNode).toBe(true)

      // 3. Upsert passphrase-protected profile using vault secret (tested over real SSH_ASKPASS!)
      const passProfile = await profiles.upsertProfile({
        alias: 'real-sshd-pass',
        host: parsedCmd!.host,
        port: parsedCmd!.port,
        username: parsedCmd!.username,
        authMethod: parsedCmd!.authMethod,
        identityFile: parsedCmd!.identityFile,
        secret: keyPassphrase,
        remoteWorkdir: parsedCmd!.remoteWorkdir,
        strictHostKeyChecking: 'yes',
        autoReconnect: false,
      })
      expect(passProfile.hasCredential).toBe(true)
      expect(passProfile.remembered).toBe(true)
      expect(vault.get(profiles.getProfile(passProfile.id)?.credentialRef ?? '')).toBe(keyPassphrase)

      // 4. Real SSH health probe using passphrase-protected key via SSH_ASKPASS
      const health = await profiles.testConnection(passProfile.id)
      expect(health.ok, `probe error: ${health.error ?? ''}\nsshd log:\n${sshdLog}`).toBe(true)
      expect(health.latencyMs).toBeGreaterThan(0)
      expect(health.remoteOs).toBeTruthy()
      expect(health.hasNode).toBe(true)

      // 5. Real remote directory browsing via SshProfilesService.listRemoteDirectories
      const browsed = await profiles.listRemoteDirectories({
        profileId: passProfile.id,
        path: workdir,
      })
      expect(browsed.path).toBe(workdir)
      expect(browsed.parentPath).toBe(rootDir)
      expect(browsed.entries).toEqual([
        { name: 'alpha', path: join(workdir, 'alpha') },
        { name: 'beta', path: join(workdir, 'beta') },
        { name: 'gamma', path: join(workdir, 'gamma') },
      ])

      // 6. Real SshEnvironmentProvider create + start + connect -> bootstraps REMOTE_NODE_HELPER_SOURCE over /usr/bin/ssh!
      const envSpec: EnvironmentSpec = {
        provider: 'ssh',
        isolation: 'remote',
        image: sshImageRef(passProfile.alias),
        resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
        network: { posture: 'balanced' },
        volumes: [],
        idleSuspendMinutes: 30,
        destroyAfterDays: 7,
        guiIdleStopMinutes: 15,
      }
      const created = await provider.create(envSpec, EnvironmentId('env-real-sshd'))
      expect(created.workspacePath).toBe(workdir)

      await provider.start(created.instanceId)
      expect(provider.connectionStateOf(passProfile.alias)).toBe('connected')

      const envConn = await provider.connect(created.instanceId)
      if ('kind' in envConn && envConn.kind === 'host') {
        throw new Error('Expected remote-helper connection from SshEnvironmentProvider.connect')
      }
      const helper: RawRemoteHelperConnection = envConn.kind === 'remote-helper'
        ? envConn.connection
        : envConn
      const hello = await helper.ready
      expect(hello.protocol).toBe(2)
      expect(hello.workspace).toBe(workdir)

      // 7a. Real remote sandbox RPC
      const sandboxRes = await helper.request(
        'sandbox',
        {
          argv: ['/bin/sh', '-c', 'echo sandbox-ok'],
          policy: { mode: 'workspace-write', workspaceRoot: workdir },
        },
        z.object({
          argv: z.array(z.string()),
          enforcement: z.enum(['full', 'partial']),
        }),
      )
      expect(sandboxRes.argv.length).toBeGreaterThan(0)
      expect(['full', 'partial']).toContain(sandboxRes.enforcement)

      // 7b. Real remote command execution with collect-mode stdout/stderr over forwarded SSH streams
      const procPrep = await helper.request(
        'process.prepare',
        {
          argv: ['/bin/sh', '-c', 'printf "SSH_EXEC_STDOUT_OK"; printf "SSH_EXEC_STDERR_OK" >&2'],
          cwd: workdir,
          stdio: {
            stdout: { mode: 'collect', maxBytes: 4096 },
            stderr: { mode: 'collect', maxBytes: 4096 },
          },
        },
        z.object({
          id: z.string(),
          streams: z.object({
            stdout: z.object({ path: z.string(), capability: z.string() }),
            stderr: z.object({ path: z.string(), capability: z.string() }),
          }),
        }),
      )
      const outSock = await helper.connectStream(procPrep.streams.stdout)
      const errSock = await helper.connectStream(procPrep.streams.stderr)
      const captured: Record<string, string> = { stdout: '', stderr: '' }
      for (const [streamName, sock] of [['stdout', outSock], ['stderr', errSock]] as const) {
        let rx = Buffer.alloc(0)
        sock.on('data', (chunk: Buffer) => {
          rx = Buffer.concat([rx, chunk])
          while (rx.length >= 4) {
            const len = rx.readUInt32BE(0)
            if (rx.length < 4 + len) break
            const frame = JSON.parse(rx.subarray(4, 4 + len).toString('utf8')) as {
              id: number
              method: string
              params?: { tail?: string }
            }
            rx = rx.subarray(4 + len)
            if (frame.method === 'snapshot') {
              captured[streamName] = Buffer.from(frame.params?.tail ?? '', 'base64').toString('utf8')
              sock.write(encodeFrame({ id: frame.id, ok: true }))
            }
          }
        })
        sock.resume()
      }

      await helper.request('process.start', { id: procPrep.id }, z.object({}))
      const procDone = await helper.request(
        'process.done',
        { id: procPrep.id },
        z.object({
          outcome: z.object({ exitCode: z.number().nullable(), signal: z.string().nullable() }),
          collected: z.object({
            stdout: z.object({ totalBytes: z.number() }),
            stderr: z.object({ totalBytes: z.number() }),
          }),
        }),
        undefined,
        true,
      )
      outSock.destroy()
      errSock.destroy()
      expect(procDone.outcome.exitCode).toBe(0)
      expect(captured['stdout']).toBe('SSH_EXEC_STDOUT_OK')
      expect(captured['stderr']).toBe('SSH_EXEC_STDERR_OK')

      // 7c. Real remote file CRUD: write -> read -> list -> rename -> delete
      const fsPolicy = { mode: 'workspace-write', workspaceRoot: workdir }
      const targetSchema = z.looseObject({ targetKey: z.string() })
      const fileTarget = await helper.request('fs.resolve', { path: 'hello.txt', cwd: workdir }, targetSchema)
      const renamedTarget = await helper.request('fs.resolve', { path: 'renamed.txt', cwd: workdir }, targetSchema)
      const dirTarget = await helper.request('fs.resolve', { path: '.', cwd: workdir }, targetSchema)

      const written = await helper.request(
        'fs.write',
        { target: fileTarget, content: 'hello over real sshd', policy: fsPolicy },
        z.object({ operation: z.enum(['create', 'update']), after: z.string() }),
      )
      expect(written.operation).toBe('create')

      const readBack = await helper.request('fs.readText', { target: fileTarget }, z.string())
      expect(readBack).toBe('hello over real sshd')

      const listedBefore = await helper.request(
        'fs.list',
        { target: dirTarget },
        z.array(z.object({ name: z.string(), type: z.string() })),
      )
      expect(listedBefore.map(entry => entry.name)).toContain('hello.txt')

      await helper.request(
        'fs.rename',
        { from: fileTarget, to: renamedTarget, policy: fsPolicy },
        z.object({ target: targetSchema }),
      )
      const renamedContent = await helper.request('fs.readText', { target: renamedTarget }, z.string())
      expect(renamedContent).toBe('hello over real sshd')

      const deleted = await helper.request(
        'fs.delete',
        { target: renamedTarget, policy: fsPolicy, recursive: false },
        z.object({ deleted: z.boolean() }),
      )
      expect(deleted.deleted).toBe(true)

      // 7d. Real remote interactive PTY terminal: open -> resize -> interactive command -> exit
      const termPrep = await helper.request(
        'process.prepare',
        {
          argv: ['/bin/sh'],
          cwd: workdir,
          terminal: { cols: 80, rows: 24, terminalType: 'xterm-256color' },
        },
        z.object({
          id: z.string(),
          streams: z.object({
            terminal: z.object({ path: z.string(), capability: z.string() }),
          }),
        }),
      )
      const termSock = await helper.connectStream(termPrep.streams.terminal)
      let termOutput = ''
      const termEnded = new Promise<void>((resolve) => {
        termSock.once('end', () => { resolve() })
        termSock.once('close', () => { resolve() })
      })
      termSock.on('data', (chunk: Buffer) => { termOutput += chunk.toString('utf8') })
      termSock.resume()

      const startedTerm = await helper.request(
        'process.start',
        { id: termPrep.id },
        z.object({ pid: z.number() }),
      )
      expect(startedTerm.pid).toBeGreaterThan(0)

      await helper.request('terminal.resize', { id: termPrep.id, cols: 108, rows: 32 }, z.null())
      await helper.request('terminal.write', { id: termPrep.id, value: 'echo REAL_SSHD_PTY_OK\n' }, z.null())
      const inspected = await helper.request(
        'terminal.inspect',
        { id: termPrep.id },
        z.object({ processGroupId: z.number() }).nullable(),
      )
      expect(inspected?.processGroupId).toBe(startedTerm.pid)

      const activity = await helper.request(
        'terminal.activity',
        { id: termPrep.id },
        z.object({ revision: z.number() }),
      )
      expect(activity.revision).toBeGreaterThanOrEqual(1)

      await helper.request('terminal.write', { id: termPrep.id, value: 'exit 0\n' }, z.null())
      const termDone = await helper.request(
        'process.done',
        { id: termPrep.id },
        z.object({ outcome: z.object({ exitCode: z.number().nullable(), signal: z.string().nullable() }) }),
        undefined,
        true,
      )
      let endTimer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          termEnded,
          new Promise<void>((resolve) => { endTimer = setTimeout(resolve, 5_000) }),
        ])
      } finally {
        clearTimeout(endTimer)
      }
      termSock.destroy()
      expect(termDone.outcome.exitCode).toBe(0)
      expect(termOutput).toContain('REAL_SSHD_PTY_OK')

      await envConn.close()
      await provider.remove(created.instanceId, false)
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
    }
  }, 45_000)
})
