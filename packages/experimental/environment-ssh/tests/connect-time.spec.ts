/**
 * How long connecting takes on a slow network: a throw-away `sshd` of the test's own on 127.0.0.1, behind a
 * relay that holds every packet back for 100 ms in each direction. Keys, known hosts, server configuration and
 * the home folder of the login are temporary; nothing of the person's `~/.ssh` is read.
 */
import { execFile as execFileCallback, spawn } from 'node:child_process'
import { access, chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import { streamEndpointSchema, type RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import * as ssh from '@moonweaveai/orsus-ssh'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SshProfileStore, SshProfilesService, createProfileSshLinkFactory, type SshProfile } from '../src/index.ts'

const execFile = promisify(execFileCallback)
/** One way; a round trip takes twice as long. */
const DELAY_MS = 100
/** Limit for everything after the sign-in of a first connection. */
const BEYOND_SIGN_IN_MS = 1500

async function findSshd(): Promise<string | undefined> {
  for (const candidate of ['/usr/sbin/sshd', '/sbin/sshd', '/opt/homebrew/sbin/sshd', '/usr/local/sbin/sshd']) {
    try {
      await access(candidate)
      return candidate
    } catch (_missing) {
      // The next usual place may have it.
    }
  }
  return undefined
}

const sshd = process.platform === 'win32' ? undefined : await findSshd()

/** A TCP relay that delivers every chunk, and the end, `DELAY_MS` late and in order. */
async function slowRelay(target: number): Promise<{ readonly port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>()
  const carry = (from: Socket, to: Socket): void => {
    const later = (act: () => void): void => { setTimeout(() => { if (!to.destroyed) act() }, DELAY_MS) }
    from.on('data', (chunk: Buffer) => { later(() => { to.write(chunk) }) })
    from.once('end', () => { later(() => { to.end() }) })
    from.once('error', () => { to.destroy() })
  }
  const server: Server = createServer((client) => {
    const upstream = createConnection({ host: '127.0.0.1', port: target })
    sockets.add(client).add(upstream)
    carry(client, upstream)
    carry(upstream, client)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      for (const socket of sockets) socket.destroy()
    }),
  }
}

const freePort = async (): Promise<number> => {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

/** Start a shell in a terminal of the server and wait for the first byte it shows. */
async function firstTerminalByte(helper: RemoteHelperConnection, cwd: string): Promise<void> {
  await helper.ready
  const stream = z.object({ path: z.string(), capability: z.string() })
  const prepared = await helper.request('process.prepare', {
    argv: ['/bin/sh', '-c', 'printf ready; sleep 1'], cwd, env: {}, graceMs: 500, terminal: { cols: 80, rows: 24 },
  }, z.object({ id: z.string(), streams: z.object({ terminal: stream }) }))
  const terminal = await helper.connectStream(streamEndpointSchema.parse(prepared.streams.terminal))
  terminal.on('error', () => {})
  const shown = new Promise<void>((resolve) => { terminal.once('data', () => { resolve() }) })
  terminal.resume()
  await helper.request('process.start', { id: prepared.id }, z.object({ pid: z.number() }))
  await shown
  terminal.destroy()
}

describe.skipIf(sshd === undefined)(`connect time at ${String(2 * DELAY_MS)} ms round trip (skips where no sshd program exists)`, () => {
  let root = ''
  let relay: Awaited<ReturnType<typeof slowRelay>>
  let server: ReturnType<typeof spawn> | undefined
  let log = ''
  const times: Record<string, number> = {}

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-time-')))
    const port = await freePort()
    relay = await slowRelay(port)
    for (const name of ['host', 'user']) await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(root, name)])
    await writeFile(join(root, 'authorized'), await readFile(join(root, 'user.pub')))
    await chmod(join(root, 'authorized'), 0o600)
    await writeFile(join(root, 'known_hosts'), `[127.0.0.1]:${String(relay.port)} ${(await readFile(join(root, 'host.pub'), 'utf8')).trim()}\n`)
    await writeFile(join(root, 'sshd_config'), [
      `Port ${String(port)}`, 'ListenAddress 127.0.0.1', `HostKey ${join(root, 'host')}`, `PidFile ${join(root, 'pid')}`,
      `AuthorizedKeysFile ${join(root, 'authorized')}`, 'PubkeyAuthentication yes', 'PasswordAuthentication no',
      'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes no', 'AllowStreamLocalForwarding yes',
      `SetEnv HOME=${root} PATH=${[dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter)}`, '',
    ].join('\n'))
    server = spawn(sshd as string, ['-D', '-e', '-f', join(root, 'sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] })
    server.stderr?.on('data', (chunk: Buffer) => { log += chunk.toString() })
    await vi.waitFor(() => new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      socket.once('connect', () => { socket.destroy(); resolve() })
      socket.once('error', reject)
    }), { timeout: 5000 })
  }, 20_000)

  afterAll(async () => {
    server?.kill('SIGTERM')
    await relay?.close()
    await rm(root, { recursive: true, force: true })
  })

  /** A Host of its own, so that nothing is kept from an earlier measurement. */
  async function orsus() {
    const ctx = new Context()
    const knownHostsFile = join(root, 'known_hosts')
    // Absent in a release without shared sign-in, against which the same file measures.
    const sessions = 'SshSessionPool' in ssh ? new ssh.SshSessionPool() : undefined
    const links = createProfileSshLinkFactory({
      knownHostsFile, ptcBootstrap: async () => 'export {}', idleMs: 60_000, ...(sessions === undefined ? {} : { sessions }),
    })
    const profiles = new SshProfilesService(ctx, {
      store: new SshProfileStore({ jsonPath: join(root, `profiles-${String(Math.random())}.json`) }),
      knownHostsFile, homeDir: root, ...(sessions === undefined ? {} : { sessions }),
    })
    const saved = await profiles.upsertProfile({
      alias: 'box', host: '127.0.0.1', port: relay.port, username: userInfo().username, authMethod: 'key',
      identityFile: join(root, 'user'), remoteWorkdir: root, autoReconnect: false,
    })
    const profile = profiles.getProfile(saved.id) as SshProfile
    return {
      profiles,
      links,
      profile,
      close: async () => {
        await links.close?.()
        sessions?.close()
        await ctx.fiber.dispose()
      },
    }
  }

  async function timed(name: string, act: () => Promise<unknown>): Promise<void> {
    const started = Date.now()
    await act()
    times[name] = Date.now() - started
  }

  it('measures connecting, and stays within the limits', async () => {
    const connect = async (host: Awaited<ReturnType<typeof orsus>>, name: string) => {
      const started = Date.now()
      const link = await host.links.openProfile(host.profile)
      await link.connection.ready
      times[`${name}: connected`] = Date.now() - started
      await firstTerminalByte(link.connection, root)
      times[`${name}: first terminal byte`] = Date.now() - started
      return link
    }
    try {
      const first = await orsus()
      await (await connect(first, 'first connect ever')).dispose()
      await first.close()

      // Another program can take the processor during one attempt, so the quickest of three counts.
      let quickest = Number.POSITIVE_INFINITY
      for (let attempt = 0; attempt < 3 && quickest >= BEYOND_SIGN_IN_MS; attempt++) {
        // What OpenSSH alone needs to sign in and run nothing; a loaded machine slows it like the rest.
        await timed('plain ssh sign-in', () => execFile('ssh', [
          '-F', 'none', '-o', 'BatchMode=yes', '-o', `UserKnownHostsFile=${join(root, 'known_hosts')}`,
          '-o', 'IdentitiesOnly=yes', '-i', join(root, 'user'), '-p', String(relay.port), '-l', userInfo().username,
          '127.0.0.1', 'exit 0',
        ]))
        const again = await orsus()
        await (await connect(again, 'first connect, helper there')).dispose()
        await (await connect(again, 'second connect, kept open')).dispose()
        await again.close()
        quickest = Math.min(quickest, times['first connect, helper there: connected']! - times['plain ssh sign-in']!)
      }
      times['first connect, helper there: beyond the sign-in'] = quickest

      const tested = await orsus()
      await timed('test connection', async () => {
        const health = await tested.profiles.testConnection('box')
        expect(health.ok, `${health.error ?? ''}\n${log}`).toBe(true)
        times['test connection: shown latency'] = health.latencyMs
      })
      await (await connect(tested, 'connect after test')).dispose()
      await tested.close()
    } finally {
      const report = Object.entries(times).map(([name, ms]) => `${name}: ${String(ms)} ms`).join('\n')
      process.stdout.write(`\nSSH times at ${String(2 * DELAY_MS)} ms round trip\n${report}\n`)
      const file = process.env.ORSUS_SSH_TIMES_FILE
      if (file !== undefined) await writeFile(file, `${report}\n`)
    }
    // Beyond signing in: the check of the server and the start of the helper, one round trip each, and their work.
    expect(times['first connect, helper there: beyond the sign-in']).toBeLessThan(BEYOND_SIGN_IN_MS)
    expect(times['second connect, kept open: connected']).toBeLessThan(500)
    expect(times['test connection: shown latency']).toBeLessThan(400)
  }, 50_000)
})
