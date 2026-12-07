/** Native candidate import reads bounded bytes only inside the Session directory. */
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { LocalFileSystem } from '@moonweaveai/cantilune-fs-local'
import SessionStore, { Session, SessionId } from '@moonweaveai/cantilune-session'
import type { Agent } from '@moonweaveai/cantilune-agent'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import PermissionPresets from '@moonweaveai/cantilune-permission-presets'
import WorkingDirectory from '@moonweaveai/cantilune-working-directory'
import { runRecord } from '@moonweaveai/cantilune-space/src/spec.ts'
import { readNativeArtifactFile, createNativeArtifactFile } from '../src/native-artifact-file.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'native-candidate-file-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalFileSystem, { cwd: directory })
  const cwd = join(directory, 'workspace')
  await mkdir(cwd)
  await writeFile(join(cwd, 'verify.py'), 'print("verified")\n')
  await writeFile(join(directory, 'private.txt'), 'outside')
  return { ctx, fs: ctx.fs, directory, cwd, signal: new AbortController().signal }
}

it('reads complete bytes and rejects directories, absent files, parent traversal, and oversized files', async () => {
  const { fs, cwd, signal } = await fixture()
  const file = await readNativeArtifactFile(fs, cwd, 'verify.py', 100, signal)
  expect(file.fileName).toBe('verify.py')
  expect(Buffer.from(file.bytes).toString()).toBe('print("verified")\n')
  await expect(readNativeArtifactFile(fs, cwd, '.', 100, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(readNativeArtifactFile(fs, cwd, 'missing', 100, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(readNativeArtifactFile(fs, cwd, '../private.txt', 100, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(readNativeArtifactFile(fs, cwd, 'verify.py', 2, signal)).rejects.toMatchObject({ code: 'FS_TOO_LARGE' })
})

it.skipIf(process.platform === 'win32')('rejects a symbolic link escaping the Session directory', async () => {
  // Windows symlink creation requires host privilege; containment is otherwise provider-owned.
  const { fs, cwd, directory, signal } = await fixture()
  await symlink(join(directory, 'private.txt'), join(cwd, 'escaped'))
  await expect(readNativeArtifactFile(fs, cwd, 'escaped', 100, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('rejects bytes when the file changes during the bounded read', async () => {
  const { fs, cwd, signal } = await fixture()
  const read = fs.readBytes.bind(fs)
  vi.spyOn(fs, 'readBytes').mockImplementationOnce(async (...args) => {
    const bytes = await read(...args)
    await writeFile(join(cwd, 'verify.py'), 'changed content of different length')
    return bytes
  })
  await expect(readNativeArtifactFile(fs, cwd, 'verify.py', 100, signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
})


it('binds imports to the executing Session and rechecks current read-only permission after reading', async () => {
  const { ctx, fs, cwd, signal } = await fixture()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: cwd })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { workspace: { sandbox: 'workspace-write', approval: 'ask' },
    read: { sandbox: 'read-only', approval: 'ask' } } })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: cwd })
  const session = Session.create(SessionId('artifact-file-session'))
  // The file reader uses only identity, Session state, and the live scoped service owner.
  const agent = { id: session.id, session, ctx } as Agent
  const run = { id: 'attempt', ...runRecord.parse({ spaceId: 'space', taskPageId: 'task', attempt: 1, phase: 'running',
    sessionId: String(session.id), ownerPrincipalId: 'worker', planRevision: 1, inputPins: [], outputRevisionIds: [],
    workSetRevision: 1, stageLabel: null, failure: null, startedAt: 'now', endedAt: null }) }
  const read = createNativeArtifactFile(ctx, agent, 100)
  expect(Buffer.from((await read(run, 'verify.py', signal)).bytes).toString()).toBe('print("verified")\n')
  await expect(read({ ...run, sessionId: 'another-session' }, 'verify.py', signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  const originalRead = fs.readBytes.bind(fs)
  vi.spyOn(fs, 'readBytes').mockImplementationOnce(async (...args) => {
    const bytes = await originalRead(...args)
    ctx.permissionPresets.set(session, 'read')
    return bytes
  })
  await expect(read(run, 'verify.py', signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(read(run, 'verify.py', signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})
