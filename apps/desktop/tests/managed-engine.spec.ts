/** Private Desktop engine preparation, isolated paths and offline launch policy. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { machineConfiguration, stopManagedEngine } from '../scripts/managed-engine.mjs'
import { prepareManagedEngine } from '../scripts/prepare-managed-engine.ts'

const GUEST = { arch: 'x86_64', digest: 'a'.repeat(64) }

it('declares only a private Docker socket and skips external VM dependency installation', () => {
  const file = machineConfiguration('/Applications/My Desktop.app/Contents/Resources/runtime/managed-engine', 2, 2, GUEST)
  expect(file).toContain('location: "/Applications/My Desktop.app/Contents/Resources/runtime/managed-engine/ubuntu.raw.gz"')
  for (const line of ['vmType: vz', 'mounts: []', 'loadDotSSHPubKeys: false', 'forwardAgent: false',
    'skipDefaultDependencyResolution: true', 'guestSocket: /var/run/docker.sock', 'ignore: true',
    'cpus: 2', 'memory: 2GiB', 'arch: x86_64', `digest: sha256:${'a'.repeat(64)}`]) expect(file).toContain(line)
  expect(file).not.toMatch(/curl|apt-get|sudo|brew/u)
})

it('rejects invalid resource settings before creating the VM', () => {
  expect(() => machineConfiguration('/example', 0, 2, GUEST)).toThrow('resource settings')
  expect(() => machineConfiguration('/example', 2, 0.5, GUEST)).toThrow('resource settings')
})

it('rejects corrupted cached downloads before archive extraction', async (test) => {
  const root = await mkdtemp(join(tmpdir(), 'orsus engine '))
  test.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const cache = join(root, 'cache')
  await mkdir(join(cache, 'managed-engine'), { recursive: true })
  await writeFile(join(cache, 'managed-engine/lima.tar.gz'), 'invalid')
  await expect(prepareManagedEngine(root, cache, 'test.orsus')).rejects.toThrow('SHA-256 mismatch')
})

it('prunes stale VM owner PIDs recycled by another user process without failing on EPERM', async (test) => {
  const home = await mkdtemp(join(tmpdir(), 'orsus-vm-home-'))
  test.onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.orsus-vm'), { recursive: true })
  const dbPath = join(home, '.orsus-vm/owners.sqlite')
  const setup = new DatabaseSync(dbPath)
  setup.exec('CREATE TABLE owners (pid INTEGER PRIMARY KEY); INSERT INTO owners VALUES (424241), (424242);')
  setup.close()
  const prevHome = process.env.HOME
  const prevUserProfile = process.env.USERPROFILE
  process.env.HOME = home
  process.env.USERPROFILE = home
  const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === 424241) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    if (pid === 424242) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    return true
  })
  try {
    await stopManagedEngine()
  } finally {
    killSpy.mockRestore()
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile
  }
  const verifyDb = new DatabaseSync(dbPath)
  const remaining = verifyDb.prepare('SELECT pid FROM owners').all()
  verifyDb.close()
  expect(remaining).toEqual([])
})
