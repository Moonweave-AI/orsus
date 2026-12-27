import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { chmodUnixSocket, environmentSocketPaths, prepareSocketDirectory, removeUnixSocket, socketFilesIn } from '../src/sockets.ts'

it('listens on named pipes on Windows and keeps POSIX paths inside the environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'egress-win-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const paths = environmentSocketPaths(root, 'env-1', 'win32')
  const otherRootPaths = environmentSocketPaths(`${root}-other`, 'env-1', 'win32')
  expect(paths.proxy).toMatch(/^\\\\\.\\pipe\\orsus-egress-[0-9a-f]+-proxy$/u)
  expect(paths.proxy).not.toBe(otherRootPaths.proxy)
  expect(new Set([paths.gateway, paths.proxy, paths.dns]).size).toBe(3)
  await expect(chmodUnixSocket(paths.proxy)).resolves.toBeUndefined()
  await expect(removeUnixSocket(paths.proxy)).resolves.toBeUndefined()
  await expect(prepareSocketDirectory(root, paths.directory, undefined, 'win32')).resolves.toBeUndefined()
  expect(socketFilesIn('/run/orsus').proxy).toBe('/run/orsus/p.sock')
})
