/** Existing client downloads remain in place and unavailable files request native download. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { captureQQMedia } from '../src/qq-media.ts'

it('reuses a hash-verified client file without uploading chunks or requesting another download', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qq-media-')))
  try {
    const bytes = Buffer.from([255, 216, 255, 1, 2, 3])
    const path = join(root, 'image.jpg')
    await writeFile(path, bytes)
    const control = vi.fn(async () => ({ mediaId: 'media', available: true }))
    const download = vi.fn(async () => undefined)
    await captureQQMedia({ control }, 'a', 'm', [{ elementId: 'e', media: { kind: 'file', path, name: 'image.jpg', size: bytes.length, md5: createHash('md5').update(bytes).digest('hex') } }], { roots: [root], maxBytes: 1024 }, new AbortController().signal, download)
    expect(control).toHaveBeenCalledTimes(1)
    expect(control.mock.calls[0]).toMatchObject(['media_observe', { descriptor: { source: { path, root, encoding: 'plain', max_bytes: 1024 }, kind: 'image', mime: 'image/jpeg' } }])
    expect(download).not.toHaveBeenCalled()
    expect(await readFile(path)).toEqual(bytes)
    expect(await readdir(root)).toEqual(['image.jpg'])
  } finally { await rm(root, { recursive: true }) }
})

it('uses the completed native download path and never trusts mismatching bytes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qq-media-')))
  try {
    const bytes = Buffer.from('file contents')
    const path = join(root, 'client.txt')
    const controls: { method: string; params: unknown }[] = []
    const control = async (method: string, params: Record<string, unknown>) => { controls.push({ method, params }); return { mediaId: 'media', available: true } }
    const element = { elementId: 'e', media: { kind: 'file', name: 'client.txt', size: bytes.length, md5: createHash('md5').update(bytes).digest('hex'), path: '' } }
    const download = vi.fn(async () => { await writeFile(path, bytes); return path })
    await captureQQMedia({ control }, 'a', 'm', [element], { roots: [join(root, 'not-created'), root], maxBytes: 1024 }, new AbortController().signal, download)
    expect(download).toHaveBeenCalledExactlyOnceWith('e')
    expect(controls).toHaveLength(1)
    expect(controls[0]).toMatchObject({ method: 'media_observe', params: { descriptor: { source: { path }, sha256: createHash('sha256').update(bytes).digest('hex') } } })
    await writeFile(path, Buffer.alloc(bytes.length))
    controls.length = 0
    await captureQQMedia({ control }, 'a', 'm', [{ ...element, media: { ...element.media, path } }], { roots: [root], maxBytes: 1024 }, new AbortController().signal)
    expect(controls[0]).toMatchObject({ params: { reason: 'not_downloaded', descriptor: { sha256: null } } })
    expect(await readdir(root)).toEqual(['client.txt'])
  } finally { await rm(root, { recursive: true }) }
})

it('records a video with missing size without downloading it or blocking a verified voice attachment', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qq-media-')))
  try {
    const bytes = Buffer.from('\x02#!SILK_V3', 'ascii')
    const path = join(root, 'voice.silk')
    await writeFile(path, bytes)
    const control = vi.fn(async () => ({ mediaId: 'media', available: true }))
    const download = vi.fn(async () => undefined)
    await captureQQMedia({ control }, 'a', 'm', [
      { elementId: 'video', media: { kind: 'video' } },
      { elementId: 'voice', media: { kind: 'audio', path, size: bytes.length, md5: createHash('md5').update(bytes).digest('hex') } },
    ], { roots: [root], maxBytes: 1024 }, new AbortController().signal, download)
    expect(control.mock.calls).toMatchObject([
      ['media_observe', { reason: 'unsupported', descriptor: { element: 'video', sha256: null } }],
      ['media_observe', { descriptor: { element: 'voice', mime: 'audio/silk', source: { path } } }],
    ])
    expect(download).not.toHaveBeenCalled()
  } finally { await rm(root, { recursive: true }) }
})

it('downloads a QQ voice without a cache path and registers the verified original SILK file', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qq-voice-')))
  try {
    const bytes = Buffer.from('\x02#!SILK_V3\x01', 'ascii')
    const path = join(root, 'native-voice')
    const control = vi.fn(async () => ({ mediaId: 'voice-media', available: true }))
    const download = vi.fn(async () => { await writeFile(path, bytes); return path })
    await captureQQMedia({ control }, 'a', 'm', [{ elementId: 'voice', media: {
      kind: 'audio', size: bytes.length, md5: createHash('md5').update(bytes).digest('hex'),
    } }], { roots: [root], maxBytes: 1024 }, new AbortController().signal, download)
    expect(download).toHaveBeenCalledExactlyOnceWith('voice')
    expect(control.mock.calls).toMatchObject([['media_observe', { descriptor: {
      element: 'voice', name: 'attachment-0.silk', kind: 'audio', mime: 'audio/silk',
      source: { path }, sha256: createHash('sha256').update(bytes).digest('hex'),
    } }]])
    expect(await readdir(root)).toEqual(['native-voice'])
  } finally { await rm(root, { recursive: true }) }
})

it('requires a native message-bound path before reading a QQ file with no MD5', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qq-no-md5-')))
  try {
    const data = Buffer.from('%PDF-test')
    const unconfirmed = join(root, 'unconfirmed.pdf')
    const downloaded = join(root, 'downloaded.pdf')
    await writeFile(unconfirmed, Buffer.alloc(data.length))
    await writeFile(downloaded, data)
    const control = vi.fn(async () => ({ mediaId: 'media', available: true }))
    const download = vi.fn(async () => downloaded)
    await captureQQMedia({ control }, 'a', 'm', [{ elementId: 'pdf', media: {
      kind: 'file', path: unconfirmed, name: 'sample.pdf', size: data.length,
    } }], { roots: [root], maxBytes: 1024 }, new AbortController().signal, download)
    expect(download).toHaveBeenCalledExactlyOnceWith('pdf')
    expect(control.mock.calls).toMatchObject([['media_observe', { descriptor: {
      source: { path: downloaded }, source_hash: null, sha256: createHash('sha256').update(data).digest('hex'),
    } }]])
  } finally { await rm(root, { recursive: true }) }
})
