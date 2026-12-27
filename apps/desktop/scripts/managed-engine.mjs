/** The private Docker VM of a Mac. This module is installed outside the Desktop asar. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @returns Absolute Docker socket path for this user’s private machine. */
export function engineSocketPath() {
  return join(homedir(), '.orsus-vm/lima/agent/sock/docker.sock')
}

async function verify(root, file, sha, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(root, file), { signal })) hash.update(chunk)
  if (hash.digest('hex') !== sha) throw new Error('Orsus engine integrity check failed. Reinstall Desktop.')
}

async function reachable(socketPath, signal) {
  signal.throwIfAborted()
  return await new Promise((resolve) => {
    const request = get({ socketPath, path: '/_ping', signal, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    request.setTimeout(1500, () => request.destroy())
    request.on('error', () => resolve(false))
  })
}

// BEGIN IMMEDIATE serializes launch and stop across Desktop Host processes. A crash releases
// the writer lock and a subsequent owner can remove abandoned process records.
async function exclusive(home, signal, action) {
  const db = new DatabaseSync(join(home, 'owners.sqlite'))
  try {
    for (;;) {
      signal.throwIfAborted()
      try {
        db.exec('BEGIN IMMEDIATE')
        break
      } catch (error) {
        if (error.errcode !== 5) throw error
        await delay(200, undefined, { signal })
      }
    }
    db.exec('CREATE TABLE IF NOT EXISTS owners (pid INTEGER PRIMARY KEY)')
    const remove = db.prepare('DELETE FROM owners WHERE pid = ?')
    for (const { pid } of db.prepare('SELECT pid FROM owners').all()) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        // Another user's process cannot own this user's mode-0700 VM directory after PID reuse.
        if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error
        remove.run(pid)
      }
    }
    const result = await action(db)
    db.exec('COMMIT')
    return result
  } finally {
    db.close()
  }
}

/**
 * Prepare a first-boot configuration without invoking a VM.
 * @param root - Absolute path to the staged engine.
 * @param cpus - Number of virtual CPUs.
 * @param memoryGiB - Guest memory in GiB.
 * @param {{ arch: string, digest: string }} guest - Guest CPU and the SHA-256 of its disk, from the manifest.
 * @returns Lima configuration for a private VM.
 */
export function machineConfiguration(root, cpus, memoryGiB, guest) {
  if (!Number.isSafeInteger(cpus) || cpus < 1 || !Number.isSafeInteger(memoryGiB) || memoryGiB < 1) {
    throw new Error('Invalid Orsus engine resource settings. Reinstall Desktop.')
  }
  return `vmType: vz
arch: ${guest.arch}
images:
- location: ${JSON.stringify(join(root, 'ubuntu.raw.gz'))}
  arch: ${guest.arch}
  digest: sha256:${guest.digest}
cpus: ${cpus}
memory: ${memoryGiB}GiB
disk: 32GiB
mounts: []
ssh:
  loadDotSSHPubKeys: false
  forwardAgent: false
  overVsock: true
containerd:
  system: false
  user: false
user:
  name: orsus
  comment: Orsus
propagateProxyEnv: false
hostResolver:
  enabled: true
provision:
- mode: dependency
  skipDefaultDependencyResolution: true
  script: |
    #!/bin/sh
    set -eu
    grep -q 'lima-agent' /etc/hosts || echo '127.0.1.1 lima-agent' >> /etc/hosts
    usermod -aG docker orsus
    systemctl enable --now docker.socket docker.service
portForwards:
- guestSocket: /var/run/docker.sock
  hostSocket: "{{.Dir}}/sock/docker.sock"
- guestIP: 0.0.0.0
  guestIPMustBeZero: false
  proto: any
  ignore: true
`
}

function command(home, args, signal) {
  return run(join(import.meta.dirname, 'bin/limactl'), ['--tty=false', ...args], {
    cwd: home, signal, timeout: 210000, maxBuffer: 1024 * 1024,
    env: { HOME: home, LIMA_HOME: join(home, 'lima'), XDG_CACHE_HOME: join(home, 'cache'),
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
  })
}

async function shutdown(home) {
  if (!existsSync(join(home, 'lima/agent/lima.yaml'))) return
  try {
    await command(home, ['stop', 'agent'], AbortSignal.timeout(90000))
  } catch (cause) {
    throw new Error('The Orsus virtual machine did not confirm shutdown. Restart Desktop and try again.', { cause })
  }
}

/**
 * Verify the signed resource contents, start or adopt the local VM and wait for the Docker socket.
 * @param {AbortSignal} [signal] Cancels startup. Cancellation does not remove the disk.
 * @returns {Promise<string>} User-private Engine API socket.
 */
export async function ensureManagedEngine(signal) {
  const home = join(homedir(), '.orsus-vm')
  const socket = engineSocketPath()
  const lifetime = AbortSignal.any([AbortSignal.timeout(240000), ...signal ? [signal] : []])
  lifetime.throwIfAborted()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const info = await lstat(home)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('Orsus needs a private .orsus-vm folder owned by the signed-in user.')
  }
  return await exclusive(home, lifetime, async (db) => {
    if (!await reachable(socket, lifetime)) {
      const root = import.meta.dirname
      const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
      const existing = existsSync(join(home, 'lima/agent/lima.yaml'))
      await verify(root, 'bin/limactl', manifest.limactlSHA256, lifetime)
      const guest = { arch: manifest.arch, digest: manifest.archives['ubuntu.raw.gz'].digest }
      await verify(root, `share/lima/lima-guestagent.Linux-${guest.arch}.gz`, manifest.guestAgentSHA256, lifetime)
      const template = join(home, 'agent.yaml')
      if (!existing) {
        await verify(root, 'ubuntu.raw.gz', guest.digest, lifetime)
        await writeFile(template, machineConfiguration(root, manifest.cpus, manifest.memoryGiB, guest), { mode: 0o600 })
      }
      try {
        await command(home, ['start', '--timeout=180s', ...existing ? ['agent'] : ['--name=agent', template]], lifetime)
        while (!await reachable(socket, lifetime)) await delay(500, undefined, { signal: lifetime })
        lifetime.throwIfAborted()
      } catch (cause) {
        if (!db.prepare('SELECT pid FROM owners LIMIT 1').get()) await shutdown(home)
        signal?.throwIfAborted()
        throw new Error('Orsus could not start its virtual machine. Check free storage and macOS virtualization support, then retry.', { cause })
      }
    }
    db.prepare('INSERT OR IGNORE INTO owners VALUES (?)').run(process.pid)
    return socket
  })
}

/** Release this Host's claim without interrupting another live Host or deleting any machine data. */
export async function stopManagedEngine() {
  const home = join(homedir(), '.orsus-vm')
  if (!existsSync(join(home, 'owners.sqlite'))) return
  await exclusive(home, AbortSignal.timeout(250000), async (db) => {
    const released = db.prepare('DELETE FROM owners WHERE pid = ?').run(process.pid)
    if (released.changes && !db.prepare('SELECT pid FROM owners LIMIT 1').get()) await shutdown(home)
  })
}
