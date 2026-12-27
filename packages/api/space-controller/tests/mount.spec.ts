/** Mounted-file behavior against real temporary directories and bytes. */
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { browseProjectDirectory, listProjectFiles, readProjectSnapshot, digestProjectFile, mediaTypeFor, readProjectFile, resolveInside,
  createProjectText, isProjectText, projectCreateTarget, type ProjectCreateHooks } from '../src/mount.ts'

const directories: string[] = []

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'orsus-mount-'))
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

const hooks = (overrides: Partial<ProjectCreateHooks> = {}): ProjectCreateHooks =>
  ({ authorize: () => {}, leftover: () => {}, ...overrides })

async function create(root: string, relativePath: string, text: string, overrides: Partial<ProjectCreateHooks> = {}): Promise<string> {
  return createProjectText(await projectCreateTarget(root, relativePath), Buffer.from(text), hooks(overrides))
}

it('publishes a complete new file with ordinary permissions and leaves no staged sibling', async () => {
  const root = await directory()
  await mkdir(join(root, 'area'))
  const digest = await create(root, 'area/new.md', '# New\n')
  expect(await readFile(join(root, 'area/new.md'), 'utf8')).toBe('# New\n')
  expect(digest).toBe(await digestProjectFile(join(root, 'area/new.md')))
  expect((await stat(join(root, 'area/new.md'))).nlink).toBe(1)
  await writeFile(join(root, 'reference'), '')
  expect((await stat(join(root, 'area/new.md'))).mode).toBe((await stat(join(root, 'reference'))).mode)
  expect(await readdir(join(root, 'area'))).toEqual(['new.md'])
})

it.each(['', '.', '..', '../escape.md', 'area/../../escape.md', '/absolute.md', 'area//twice.md', './dot.md',
  'trailing/', 'nul\0.md', 'back\\slash.md', '.git/hooks/pre-commit', '.GIT/config', 'nested/.git./config',
  '.git::$INDEX_ALLOCATION/config', 'git~1/config', '.git'])('refuses the path %j before touching the project', async (path) => {
  const root = await directory()
  await expect(projectCreateTarget(root, path)).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(root)).toEqual([])
})

// HFS+ ignores these code points in names, so each spelling below opens the real `.git` there.
const hfsIgnorable = [0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f, 0xfeff].map(point => String.fromCodePoint(point))

it.each(hfsIgnorable)('refuses repository metadata spelled with the ignorable code point %j', async (ignored) => {
  const root = await directory()
  for (const path of [`.g${ignored}it/commondir`, `${ignored}.git/hooks/pre-commit`, `.git${ignored}`,
    `nested/.${ignored}GI${ignored}T/config`, `.git${ignored}. /config`, `g${ignored}it~1/config`]) {
    await expect(projectCreateTarget(root, path)).rejects.toMatchObject({ reason: 'invalid-path' })
  }
})

it.each(['lone\ud800.md', 'folder\udc00/a.md', '\udc00\ud800.md'])('refuses the unpaired surrogate path %j', async (path) => {
  const root = await directory()
  await expect(projectCreateTarget(root, path)).rejects.toMatchObject({ reason: 'invalid-path' })
})

it('accepts paired surrogates and ignorable code points in names unrelated to repository metadata', async () => {
  const root = await directory()
  await create(root, 'plan \u{1f600}.md', 'x')
  await create(root, 'family\u200d.md', 'x')
  expect(await readdir(root)).toHaveLength(2)
})

it('accepts names that only resemble repository metadata', async () => {
  const root = await directory()
  await create(root, '.gitignore', 'dist/\n')
  await create(root, 'draft..md', 'draft')
  expect((await readdir(root)).sort()).toEqual(['.gitignore', 'draft..md'])
})

it('reports an unavailable project root as an invalid path', async () => {
  const root = await directory()
  await expect(projectCreateTarget(join(root, 'gone'), 'a.md')).rejects.toMatchObject({ reason: 'invalid-path' })
})

it('never replaces an existing file, directory, link, dangling link, or differently-cased alias', async () => {
  const root = await directory()
  const outside = await directory()
  await writeFile(join(root, 'file.md'), 'kept')
  await mkdir(join(root, 'folder'))
  await writeFile(join(outside, 'secret.md'), 'outside')
  await symlink(join(outside, 'secret.md'), join(root, 'linked.md'))
  await symlink(join(outside, 'absent.md'), join(root, 'dangling.md'))
  for (const path of ['file.md', 'folder', 'linked.md', 'dangling.md']) {
    await expect(create(root, path, 'overwrite')).rejects.toMatchObject({ reason: 'exists' })
  }
  expect(await readFile(join(root, 'file.md'), 'utf8')).toBe('kept')
  expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('outside')
  expect(await readdir(outside)).toEqual(['secret.md'])
  expect((await lstat(join(root, 'dangling.md'))).isSymbolicLink()).toBe(true)
  expect((await readdir(root)).sort()).toEqual(['dangling.md', 'file.md', 'folder', 'linked.md'])
})

it('refuses symlinked, missing, non-directory, and overlong parents without creating anything', async () => {
  const root = await directory()
  const outside = await directory()
  await mkdir(join(root, 'real'))
  await writeFile(join(root, 'file.md'), 'kept')
  await symlink(outside, join(root, 'escape'))
  await symlink(join(root, 'real'), join(root, 'inside'))
  await symlink(join(outside, 'absent'), join(root, 'dangling'))
  for (const path of ['escape/a.md', 'inside/a.md', 'dangling/a.md', 'file.md/a.md', 'real/../escape/a.md']) {
    await expect(create(root, path, 'x')).rejects.toMatchObject({ reason: 'invalid-path' })
  }
  await expect(create(root, 'absent/a.md', 'x')).rejects.toMatchObject({ reason: 'missing-parent' })
  await expect(create(root, `${'d'.repeat(300)}/a.md`, 'x')).rejects.toMatchObject({ reason: 'invalid-path' })
  await expect(create(root, 'n'.repeat(300), 'x')).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(outside)).toEqual([])
  expect(await readdir(join(root, 'real'))).toEqual([])
  expect((await readdir(root)).sort()).toEqual(['dangling', 'escape', 'file.md', 'inside', 'real'])
})

it('lets exactly one of many unqueued concurrent creations publish its complete bytes', async () => {
  const root = await directory()
  const texts = Array.from({ length: 12 }, (_, index) => `${index}`.repeat(4096))
  const results = await Promise.allSettled(texts.map(text => create(root, 'race.md', text)))
  const winners = results.flatMap((result, index) => result.status === 'fulfilled' ? [index] : [])
  expect(winners).toHaveLength(1)
  expect(await readFile(join(root, 'race.md'), 'utf8')).toBe(texts[winners[0]!])
  for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ reason: 'exists' })
  expect(await readdir(root)).toEqual(['race.md'])
})

it('publishes nothing when the final authorization check refuses', async () => {
  const root = await directory()
  const refusal = Object.assign(new Error('revoked'), { code: 'space-project/forbidden' })
  await expect(create(root, 'a.md', 'x', { authorize: () => { throw refusal } })).rejects.toBe(refusal)
  expect(await readdir(root)).toEqual([])
})

it('does not publish through a parent swapped for a link after the staged bytes are verified', async () => {
  const root = await directory()
  const outside = await directory()
  await mkdir(join(root, 'area'))
  const leftovers: string[] = []
  await expect(create(root, 'area/a.md', 'secret', {
    authorize: () => {
      renameSync(join(root, 'area'), join(root, 'moved'))
      symlinkSync(outside, join(root, 'area'))
    },
    leftover: (path) => { leftovers.push(path) },
  })).rejects.toMatchObject({ reason: 'missing-parent' })
  expect(await readdir(outside)).toEqual([])
  expect((await readdir(join(root, 'moved'))).filter(name => !name.endsWith('.tmp'))).toEqual([])
  expect(leftovers).toHaveLength(1)
})

it('retracts its own publication when the parent changed during the publishing call', async () => {
  const root = await directory()
  const outside = await directory()
  await mkdir(join(root, 'area'))
  let staged = ''
  await expect(create(root, 'area/a.md', 'secret', {
    // The staged sibling moves with the swap, so the publish follows the new link outside the root.
    authorize: () => {
      renameSync(join(root, 'area'), join(outside, 'moved'))
      symlinkSync(join(outside, 'moved'), join(root, 'area'))
    },
    leftover: (path) => { staged = path },
  })).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(join(outside, 'moved'))).toEqual([])
  expect(staged).toBe('')
})

it('keeps an unrelated file that occupies the target during the final check', async () => {
  const root = await directory()
  await expect(create(root, 'a.md', 'mine', { authorize: () => { writeFileSync(join(root, 'a.md'), 'theirs') } }))
    .rejects.toMatchObject({ reason: 'exists' })
  expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('theirs')
  expect(await readdir(root)).toEqual(['a.md'])
})

it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('reports an unwritable directory as a failure with no file', async () => {
  const root = await directory()
  await mkdir(join(root, 'locked'))
  await chmod(join(root, 'locked'), 0o500)
  try {
    await expect(create(root, 'locked/a.md', 'x')).rejects.toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } })
    expect(await readdir(join(root, 'locked'))).toEqual([])
  } finally { await chmod(join(root, 'locked'), 0o700) }
})

it('admits only content the editor can read back as text', () => {
  expect(isProjectText('plain\n\t\f\r\u007ftext \u{1f600}', 'text/plain')).toBe(true)
  expect(isProjectText('', 'text/plain')).toBe(true)
  for (const text of ['nul\0', 'escape\u001b[0m', 'bell\u0007', 'high\ud800', 'low\udc00', '\udc00\ud800']) {
    expect(isProjectText(text, 'text/plain')).toBe(false)
  }
  expect(isProjectText('<svg/>', 'image/svg+xml')).toBe(false)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names an entry it cannot examine and lists the others', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orsus-browse-faults-'))
  onTestFinished(async () => { await chmod(join(root, 'sealed'), 0o700); await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'ok.md'), 'ok')
  await mkdir(join(root, 'sealed'))
  await writeFile(join(root, 'sealed', 'a.md'), 'a')
  // Listable but not searchable: the names are read and each stat is refused.
  await chmod(join(root, 'sealed'), 0o400)
  const sealed = await browseProjectDirectory(root, 'sealed', 10)
  expect(sealed.entries).toMatchObject([{ name: 'a.md', kind: 'file', byteSize: null, problem: 'denied' }])
  expect((await browseProjectDirectory(root, '', 10)).entries.map(entry => entry.name)).toEqual(['ok.md', 'sealed'])
  await expect(browseProjectDirectory(root, 'gone', 10)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('lists the other files when one folder cannot be read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orsus-list-faults-'))
  onTestFinished(async () => { await chmod(join(root, 'locked'), 0o700); await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'ok.md'), 'ok')
  await mkdir(join(root, 'locked'))
  await writeFile(join(root, 'locked', 'a.md'), 'a')
  await chmod(join(root, 'locked'), 0o000)
  await expect(listProjectFiles(root, 10)).resolves.toEqual({ paths: ['ok.md'], unreadable: [{ relativePath: 'locked', problem: 'denied' }] })
  await expect(listProjectFiles(join(root, 'gone'), 10)).rejects.toMatchObject({ code: 'ENOENT' })
})
