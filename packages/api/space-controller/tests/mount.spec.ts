/** Mounted-file behavior against real temporary directories and bytes. */
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { browseProjectDirectory, readProjectSnapshot, digestProjectFile, mediaTypeFor, readProjectFile, resolveInside, writeProjectText } from '../src/mount.ts'

const directories: string[] = []

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cantilune-mount-'))
  directories.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

it('resolves project names containing dots and rejects an outside symlink', async () => {
  const root = await directory()
  const outside = await directory()
  await writeFile(join(root, 'draft..md'), 'draft')
  await writeFile(join(outside, 'private.md'), 'private')
  await symlink(outside, join(root, 'outside'))
  expect(await resolveInside(root, 'draft..md')).toBe(await realpath(join(root, 'draft..md')))
  await expect(resolveInside(root, 'outside/private.md')).rejects.toThrow('inside the project')
  await expect(resolveInside(root, '../private.md')).rejects.toThrow('inside the project')
  expect(await readFile(join(outside, 'private.md'), 'utf8')).toBe('private')
})

it('returns original bytes for media and unknown downloads within the response budget', async () => {
  const root = await directory()
  const path = join(root, 'recording.mp4')
  const content = Buffer.from('00000018667479706d703432000000006d703432', 'hex')
  await writeFile(path, content)
  expect(mediaTypeFor(path)).toBe('video/mp4')
  expect(mediaTypeFor('sheet.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  expect(mediaTypeFor('source.ts')).toBe('text/typescript')
  expect(await readProjectFile(path, mediaTypeFor(path), content.length)).toEqual({
    kind: 'bytes', mediaType: 'video/mp4', data: content.toString('base64'),
  })
  expect(await readProjectFile(path, 'application/octet-stream', content.length)).toEqual({
    kind: 'bytes', mediaType: 'application/octet-stream', data: content.toString('base64'),
  })
  expect(await readProjectFile(path, 'video/mp4', content.length - 1)).toEqual({ kind: 'unavailable', reason: 'too-large' })
})

it('replaces complete text while preserving executable permissions and removes temporary siblings', async () => {
  const root = await directory()
  const path = join(root, 'script.py')
  await writeFile(path, 'old')
  await chmod(path, 0o700)
  const digest = await writeProjectText(path, 'print("完成")\n')
  expect(await readFile(path, 'utf8')).toBe('print("完成")\n')
  expect(digest).toBe(await digestProjectFile(path))
  if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o700)
  expect(await readdir(root)).toEqual(['script.py'])
})


it('bounds linked project listings and content while retaining complete source digests', async () => {
  const root = await directory()
  await writeFile(join(root, 'a.txt'), 'Small')
  await writeFile(join(root, 'b.txt'), 'A longer source')
  const listed = await browseProjectDirectory(root, '', 1)
  expect(listed.entries.map(entry => entry.name)).toEqual(['a.txt'])
  expect(listed.truncated).toBe(true)
  expect(await readProjectSnapshot(join(root, 'b.txt'), 'text/plain', 5)).toEqual({
    body: { kind: 'unavailable', reason: 'too-large' }, digest: await digestProjectFile(join(root, 'b.txt')), byteSize: 15,
  })
  await writeFile(join(root, 'invalid.txt'), Uint8Array.of(0xff, 0xfe, 0x00))
  expect((await readProjectSnapshot(join(root, 'invalid.txt'), 'text/plain', 5)).body.kind).toBe('bytes')
})


it('preserves UTF-8 BOMs and opens extensionless text without inventing a media type', async () => {
  const root = await directory()
  const path = join(root, '.gitignore')
  const text = '\ufeffdist/\n'
  await writeFile(path, text)
  const source = await readProjectSnapshot(path, mediaTypeFor(path), 32)
  expect(source.body).toEqual({ kind: 'text', text, mediaType: 'application/octet-stream' })
  expect(source.digest).toBe(await digestProjectFile(path))
})

it('opens textual source MIME types and keeps binary media and invalid text as original bytes', async () => {
  const root = await directory()
  for (const name of ['setup.sh', 'formula.tex', 'build.gradle', 'notes.custom']) {
    const path = join(root, name)
    const text = '# Source only\n你好\n'
    await writeFile(path, text)
    expect((await readProjectSnapshot(path, mediaTypeFor(name), 1024)).body).toEqual({
      kind: 'text', text, mediaType: mediaTypeFor(name),
    })
  }
  for (const [name, content] of [
    ['document.pdf', Buffer.from('%PDF-1.7\n%%EOF')],
    ['vector.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['archive.zip', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ['broken.txt', Buffer.from([0xff, 0xfe])],
  ] as const) {
    const path = join(root, name)
    await writeFile(path, content)
    expect((await readProjectSnapshot(path, mediaTypeFor(name), 1024)).body).toEqual({
      kind: 'bytes', data: content.toString('base64'), mediaType: mediaTypeFor(name),
    })
  }
})
