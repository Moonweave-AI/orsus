/**
 * A real local `sshd` whose account has a home folder with a space and no Node.js on its `PATH`: the
 * profile connection brings a stand-in release, which runs this machine's Node.js. The account's start-up
 * file prints before every command, as a `.bashrc` with `echo` or a conda set-up does.
 */

import { execFile as execFileCb, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { runtimeSystemOf, type RemoteRuntimeSource } from '@moonweaveai/orsus-ssh'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  SshEnvironmentProvider,
  SshProfileStore,
  SshProfilesService,
  createProfileSshLinkFactory,
  sshImageRef,
} from '../src/index.ts'

const execFile = promisify(execFileCb)
const VERSION = '24.24.0'
const sshd = ['/usr/sbin/sshd', '/sbin/sshd'].find(path => existsSync(path))
// The account's `PATH` is the system folders, so the case needs them to hold no Node.js.
const shouldRun = process.platform !== 'win32' && sshd !== undefined && !existsSync('/usr/bin/node') && !existsSync('/bin/node')

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  await new Promise((resolve) => { server.close(resolve) })
  return typeof address === 'object' && address !== null ? address.port : 0
}

describe.skipIf(!shouldRun)('a real sshd account without Node.js', () => {
  let root = ''
  let home = ''
  let server: ChildProcess | undefined

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-sshd-runtime-')))
    home = join(root, 'home of a person')
    await mkdir(home)
    const port = await freePort()
    for (const name of ['host_key', 'client_key']) {
      await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(root, name)])
      await chmod(join(root, name), 0o600)
    }
    await writeFile(join(root, 'authorized_keys'), await readFile(join(root, 'client_key.pub'), 'utf8'))
    await writeFile(join(root, 'known_hosts'), `[127.0.0.1]:${String(port)} ${(await readFile(join(root, 'host_key.pub'), 'utf8')).trim()}\n`)
    // The last line is left unfinished, so that output joins it.
    await writeFile(join(root, 'noisy start'), 'echo "conda activated"\nprintf "(base) "\n: > "${0}.ran"\nexec /bin/sh -c "$SSH_ORIGINAL_COMMAND"\n')
    await writeFile(join(root, 'sshd_config'), [
      `ForceCommand /bin/sh "${join(root, 'noisy start')}"`,
      `Port ${String(port)}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${join(root, 'host_key')}`,
      `PidFile ${join(root, 'sshd.pid')}`,
      `AuthorizedKeysFile ${join(root, 'authorized_keys')}`,
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      'UsePAM no',
      'StrictModes no',
      'AllowStreamLocalForwarding yes',
      `SetEnv PATH=/usr/bin:/bin:/usr/sbin:/sbin "HOME=${home}"`,
    ].join('\n') + '\n')
    await writeFile(join(root, 'ssh_config'), [
      'Host bare',
      '  HostName 127.0.0.1',
      `  Port ${String(port)}`,
      `  User ${userInfo().username}`,
      `  IdentityFile ${join(root, 'client_key')}`,
      `  UserKnownHostsFile ${join(root, 'known_hosts')}`,
    ].join('\n') + '\n')
    server = spawn(sshd as string, ['-D', '-e', '-f', join(root, 'sshd_config')], { stdio: 'ignore' })
    await vi.waitFor(() => new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve() })
      socket.once('error', reject)
    }), { timeout: 5000 })
  }, 20_000)

  afterAll(async () => {
    if (server !== undefined && server.exitCode === null) {
      const ended = new Promise((resolve) => { server?.once('exit', resolve) })
      server.kill('SIGTERM')
      await ended
    }
    await rm(root, { recursive: true, force: true })
  })

  /** A release archive made by the system `tar`, whose program runs this machine's Node.js. */
  async function standIn(): Promise<RemoteRuntimeSource> {
    const system = runtimeSystemOf({
      remoteOs: `${process.platform === 'darwin' ? 'Darwin' : 'Linux'} ${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`,
    })
    if (typeof system !== 'string') throw new Error(system.reason)
    const top = `node-v${VERSION}-${system}`
    const source = join(root, 'release')
    await mkdir(join(source, top, 'bin'), { recursive: true })
    await writeFile(join(source, top, 'bin/node'),
      `#!/bin/sh\n[ "$1" = --version ] && { echo v${VERSION}; exit 0; }\nexec '${process.execPath}' "$@"\n`)
    await writeFile(join(source, top, 'LICENSE'), 'licence')
    await execFile('tar', ['-czf', join(source, 'release.tar.gz'), '-C', source, `${top}/bin/node`, `${top}/LICENSE`],
      { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    const archive = await readFile(join(source, 'release.tar.gz'))
    return {
      cacheDirectory: join(root, 'host cache'),
      pin: { version: VERSION, archives: { [system]: createHash('sha256').update(archive).digest('hex') } },
      fetch: async () => new Response(new Uint8Array(archive)),
    }
  }

  async function connectWith(runtime: RemoteRuntimeSource, run: (parts: {
    provider: SshEnvironmentProvider
    profiles: SshProfilesService
    instanceId: string
  }) => Promise<void>): Promise<void> {
    const ctx = new Context()
    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: { open: () => Promise.reject(new Error('unused')) },
      profileLinks: createProfileSshLinkFactory({
        hostCtx: ctx, sshConfigFile: join(root, 'ssh_config'), ptcBootstrap: async () => 'export {}',
        systemNodePaths: [], runtime,
      }),
    })
    const profiles = new SshProfilesService(ctx, {
      store: new SshProfileStore({ jsonPath: join(root, 'profiles.json') }),
      provider,
      defaultSshConfigPath: join(root, 'ssh_config'),
      homeDir: root,
    })
    try {
      await profiles.importSshConfig({ alias: 'bare' })
      const created = await provider.create({
        provider: 'ssh', isolation: 'remote', image: sshImageRef('bare'),
        resources: { cpus: 1, memoryMiB: 512, gpus: 0 }, network: { posture: 'balanced' }, volumes: [],
        idleSuspendMinutes: 30, destroyAfterDays: 7, guiIdleStopMinutes: 15,
      }, EnvironmentId('env-bare'))
      await run({ provider, profiles, instanceId: created.instanceId })
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
    }
  }

  it('shows the step and lets the person cancel a transfer that has not finished', async () => {
    const stalled: RemoteRuntimeSource = {
      ...await standIn(),
      cacheDirectory: join(root, 'stalled cache'),
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) })
      }),
    }
    await connectWith(stalled, async ({ provider, profiles, instanceId }) => {
      const starting = expect(provider.start(instanceId)).rejects.toThrow('released')
      await vi.waitFor(async () => {
        expect((await profiles.listProfiles())[0]?.setup).toEqual({ stage: 'download' })
      }, { timeout: 15_000 })
      await profiles.cancelConnection('bare')
      await starting
      expect((await profiles.listProfiles())[0]?.setup).toBeUndefined()
      expect(existsSync(join(home, `.cache/orsus/node-${VERSION}`))).toBe(false)
    })
  }, 45_000)

  it('brings the stand-in release and runs a command in a terminal there', async () => {
    await connectWith(await standIn(), async ({ provider, profiles, instanceId }) => {
      await provider.start(instanceId)
      expect(provider.limitOf('bare')).toBeUndefined()
      const connected = await provider.connect(instanceId)
      if (connected.kind !== 'remote-helper') throw new Error('expected a remote helper')
      const helper = connected.connection
      const prepared = await helper.request('process.prepare', {
        argv: ['/bin/sh', '-c', 'echo RAN_WITH_BROUGHT_NODE'], cwd: home,
        terminal: { cols: 80, rows: 24, terminalType: 'xterm' },
      }, z.object({ id: z.string(), streams: z.object({ terminal: z.object({ path: z.string(), capability: z.string() }) }) }))
      const socket = await helper.connectStream(prepared.streams.terminal)
      let output = ''
      socket.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
      socket.resume()
      await helper.request('process.start', { id: prepared.id }, z.object({ pid: z.number() }))
      await vi.waitFor(() => { expect(output).toContain('RAN_WITH_BROUGHT_NODE') }, { timeout: 15_000 })
      socket.destroy()
      // Folder browsing reads the output of a plain command.
      expect((await profiles.listRemoteDirectories({ profileId: 'bare', path: home })).path).toBe(home)
      expect(existsSync(join(root, 'noisy start.ran'))).toBe(true)
    })
  }, 45_000)
})
