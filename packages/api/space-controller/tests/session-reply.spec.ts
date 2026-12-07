/** Conversation reuse preserves its immutable directory and selected mount identity. */
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { realpathNormalize, WorkspaceId } from '@moonweaveai/cantilune-workspace'
import { bindReplyRuntime, type ReplyAgents, type ReplySessions } from '../src/session-reply.ts'

const resources: { root: string; ctx: Context }[] = []
afterEach(async () => {
  for (const { root, ctx } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function fixture(cold = false, withCwd = true) {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-reply-directory-'))
  const ctx = new Context()
  resources.push({ root, ctx })
  const directory = join(root, 'project')
  const otherDirectory = join(root, 'other')
  await mkdir(directory)
  await mkdir(otherDirectory)
  const workspace = { id: WorkspaceId('selected-workspace'), path: await realpathNormalize(directory) }
  const sessionId = SessionId('existing-session')
  const header = withCwd ? { cwd: otherDirectory } : {}
  const agent = { ctx, session: { header, deriveMessages: () => [] } }
  let live: ReturnType<ReplyAgents['get']> = cold ? undefined : agent
  const sessions = {
    create: vi.fn(async () => ({ sessionId: SessionId('new-session') })),
    restore: vi.fn(async () => { live = agent }),
    prompt: vi.fn(async () => ({ accepted: true as const })),
    selectModel: vi.fn(async () => undefined),
  } satisfies ReplySessions
  const runtime = bindReplyRuntime({ sessions, agents: { get: () => live },
    workspaces: { get: id => id === workspace.id ? workspace : undefined }, presets: undefined, timeoutMs: 100 })
  return { root, directory, workspace, sessionId, header, sessions, runtime }
}

it('rejects a live conversation rooted outside the selected mount before creating or prompting a Session', async () => {
  const { runtime, workspace, sessionId, sessions } = await fixture()
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id,
    existingSessionId: sessionId, unmountedCwd: null })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(sessions.create).not.toHaveBeenCalled()
  expect(sessions.restore).not.toHaveBeenCalled()
  expect(sessions.prompt).not.toHaveBeenCalled()
})

it('checks the restored immutable directory before reusing a cold conversation for a mount', async () => {
  const { runtime, workspace, sessionId, sessions } = await fixture(true)
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id,
    existingSessionId: sessionId, unmountedCwd: null })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(sessions.restore).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(sessions.create).not.toHaveBeenCalled()
  expect(sessions.prompt).not.toHaveBeenCalled()
})

it('accepts a symlink alias resolving to the selected canonical workspace directory', async () => {
  const { runtime, workspace, sessionId, header, directory, root, sessions } = await fixture()
  const alias = join(root, 'project-alias')
  await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
  header.cwd = alias
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id,
    existingSessionId: sessionId, unmountedCwd: null })).resolves.toBe(sessionId)
  expect(sessions.create).not.toHaveBeenCalled()
  expect(header.cwd).toBe(alias)
})

it('rejects a mount-bound conversation whose durable header has no directory', async () => {
  const { runtime, workspace, sessionId } = await fixture(false, false)
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id,
    existingSessionId: sessionId, unmountedCwd: null })).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('retains an existing directory when dispatch selects no additional filesystem workspace', async () => {
  const { runtime, sessionId, header, sessions } = await fixture()
  const cwd = header.cwd
  await expect(runtime.openSession({ mountWorkspaceId: null, existingSessionId: sessionId, unmountedCwd: null })).resolves.toBe(sessionId)
  expect(header.cwd).toBe(cwd)
  expect(sessions.create).not.toHaveBeenCalled()
})

it('delegates a fresh unmounted Session to the Host default and a mounted one to its selected workspace', async () => {
  const { runtime, workspace, sessions } = await fixture()
  await expect(runtime.openSession({ mountWorkspaceId: null, existingSessionId: null, unmountedCwd: null })).resolves.toBe(SessionId('new-session'))
  expect(sessions.create).toHaveBeenLastCalledWith({})
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id, existingSessionId: null, unmountedCwd: null })).resolves.toBe(SessionId('new-session'))
  expect(sessions.create).toHaveBeenLastCalledWith({ workspaceId: workspace.id })
})

it('selects the trusted initiating directory for new unmounted workers while explicit mounts retain priority', async () => {
  const { runtime, workspace, directory, sessions } = await fixture()
  await expect(runtime.openSession({ mountWorkspaceId: null, existingSessionId: null,
    unmountedCwd: directory })).resolves.toBe(SessionId('new-session'))
  expect(sessions.create).toHaveBeenLastCalledWith({ cwd: directory })
  await expect(runtime.openSession({ mountWorkspaceId: workspace.id, existingSessionId: null,
    unmountedCwd: directory })).resolves.toBe(SessionId('new-session'))
  expect(sessions.create).toHaveBeenLastCalledWith({ workspaceId: workspace.id })
})

it('does not replace a reused worker directory with the initiating conversation directory', async () => {
  const { runtime, sessionId, header, directory, sessions } = await fixture()
  const cwd = header.cwd
  await expect(runtime.openSession({ mountWorkspaceId: null, existingSessionId: sessionId,
    unmountedCwd: directory })).resolves.toBe(sessionId)
  expect(header.cwd).toBe(cwd)
  expect(sessions.create).not.toHaveBeenCalled()
})
