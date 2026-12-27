/** The release's computer image: one pin format, download with resume and check, reuse, and plain failures. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerImages, parseComputerImagePin, type ComputerImagesOptions } from '../src/computer-image.ts'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

const DATA = Buffer.from('0123456789'.repeat(10))
const ENTRY = {
  archive: 'orsus-1.0.0-computer-linux-amd64.tar.gz',
  url: 'https://example.test/image',
  size: DATA.length,
  sha256: createHash('sha256').update(DATA).digest('hex'),
  ids: [`sha256:${'a'.repeat(64)}`],
}
const PIN = JSON.stringify({ version: 1, tag: 'v1.0.0', images: { 'linux/amd64': ENTRY } })

async function images(overrides: Partial<ComputerImagesOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'computer-image-'))
  roots.push(root)
  const pinFile = join(root, 'computer-image.json')
  await writeFile(pinFile, PIN)
  const cacheDirectory = join(root, 'cache')
  const ranges: (string | undefined)[] = []
  const serve: typeof fetch = async (_url, init) => {
    const range = new Headers(init?.headers).get('range') ?? undefined
    ranges.push(range)
    const from = range === undefined ? 0 : Number(/^bytes=(\d+)-$/u.exec(range)?.[1])
    return new Response(DATA.subarray(from), { status: range === undefined ? 200 : 206 })
  }
  const service = new ComputerImages({ pinFile, cacheDirectory, attempts: 3, fetch: serve, freeBytes: async () => 1e9, ...overrides })
  const loaded: Buffer[] = []
  const install = () => service.install('linux/amd64', async (archive) => { loaded.push(await readFile(archive)) }, new AbortController().signal)
  return { service, root, cacheDirectory, ranges, loaded, install }
}

describe('computer image', () => {
  it('downloads, checks, hands over the archive and reuses it for the next computer', async () => {
    const { service, ranges, loaded, install, cacheDirectory } = await images()
    await install()
    await install()
    expect(loaded).toEqual([DATA, DATA])
    expect(ranges).toEqual([undefined])
    expect(await readdir(cacheDirectory)).toEqual([ENTRY.archive])
    expect(service.status()).toBeUndefined()
  })

  it('resumes where an interrupted download stopped and removes older archives', async () => {
    const { cacheDirectory, ranges, loaded, install } = await images()
    await mkdir(cacheDirectory, { recursive: true })
    await writeFile(join(cacheDirectory, `${ENTRY.archive}.part`), DATA.subarray(0, 40))
    await writeFile(join(cacheDirectory, 'orsus-0.9.0-computer-linux-amd64.tar.gz'), 'old')
    await install()
    expect(ranges).toEqual(['bytes=40-'])
    expect(loaded).toEqual([DATA])
    expect(await readdir(cacheDirectory)).toEqual([ENTRY.archive])
  })

  it('starts again after a damaged download and reports a failure that persists', async () => {
    const fetchBad = vi.fn(async () => new Response(Buffer.alloc(DATA.length)))
    const { service, loaded, install } = await images({ fetch: fetchBad })
    await expect(install()).rejects.toThrow('continues where it stopped')
    expect(fetchBad).toHaveBeenCalledTimes(3)
    expect(loaded).toEqual([])
    expect(service.status()).toMatchObject({ stage: 'download-image', failed: true })
  })

  it('takes an already supplied copy without the network', async () => {
    const { root, ranges, loaded } = await images()
    await mkdir(join(root, 'computer-image'))
    await writeFile(join(root, 'computer-image', ENTRY.archive), DATA)
    const supplied = new ComputerImages({
      pinFile: join(root, 'computer-image.json'), bundledDirectory: join(root, 'computer-image'),
      cacheDirectory: join(root, 'unused'), attempts: 1, fetch: async () => { throw new Error('offline') },
    })
    await supplied.install('linux/amd64', async (archive) => { loaded.push(await readFile(archive)) }, new AbortController().signal)
    expect(loaded).toEqual([DATA])
    expect(ranges).toEqual([])
  })

  it('says plainly when this version has no image for the PC', async () => {
    const { service, root } = await images()
    await expect(service.entry('linux/arm64')).rejects.toThrow('has no computer image for this PC')
    expect(service.status()).toEqual({ stage: 'no-image', failed: true })
    const unpinned = new ComputerImages({ pinFile: join(root, 'absent.json'), cacheDirectory: root, attempts: 1 })
    await expect(unpinned.entry('linux/amd64')).rejects.toThrow('has no computer image')
  })

  it('lists the image ids without recording a failed step', async () => {
    const { service } = await images()
    expect(await service.ids('linux/amd64')).toEqual(ENTRY.ids)
    expect(await service.ids('linux/arm64')).toEqual([])
    expect(service.status()).toBeUndefined()
  })

  it('checks free space before downloading', async () => {
    const { ranges, install } = await images({ freeBytes: async () => 10 })
    await expect(install()).rejects.toThrow('Not enough free disk space')
    expect(ranges).toEqual([])
  })

  it('serves only Orsus’s own desktop image and rejects a malformed pin', async () => {
    const { service } = await images()
    expect(service.serves(`orsus/env-gui@sha256:${'b'.repeat(64)}`)).toBe(true)
    expect(service.serves(`orsus/env-core@sha256:${'b'.repeat(64)}`)).toBe(false)
    expect(() => parseComputerImagePin(PIN.replace('https://', 'http://'))).toThrow()
    expect(() => parseComputerImagePin(PIN.replace(ENTRY.sha256, 'x'))).toThrow()
  })
})
