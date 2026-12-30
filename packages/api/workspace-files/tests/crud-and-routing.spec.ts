/**
 * Unit and integration tests for environment-scoped per-Session `fs` routing
 * (`agentPresets.serviceFor(agent, 'fs')` vs Host fallback) and sandbox-enforced
 * CRUD mutations (`writeFile`, `createDirectory`, `renameEntry`, `deleteEntry`,
 * `uploadBytes`, `downloadBytes`) in `WorkspaceFiles`.
 */

import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'
import { failureOf, openWorkspace, signal, type Harness } from './harness.ts'

let active: Harness | undefined
afterEach(async () => {
  await active?.dispose()
  active = undefined
})

describe('WorkspaceFiles CRUD and containment', () => {
  it('supports writeFile, createDirectory, renameEntry, deleteEntry, uploadBytes, and downloadBytes', async () => {
    active = await openWorkspace('wf-crud-')
    const wf = active.endpoint({ maxFileBytes: 64 })

    const createdDir = await wf.createDirectory(active.scope, 'src/nested', { recursive: true }, signal())
    expect(createdDir.path).toBe('src/nested')

    const createdFile = await wf.writeFile(
      active.scope,
      'src/nested/hello.txt',
      'hello world',
      { createIfAbsent: true },
      signal(),
    )
    expect(createdFile.operation).toBe('create')
    expect(createdFile.bytes).toBe(11)

    const dup = await failureOf(wf.writeFile(
      active.scope,
      'src/nested/hello.txt',
      'again',
      { createIfAbsent: true },
      signal(),
    ))
    expect(dup.code).toBe('workspace-file/already-exists')

    const stale = await failureOf(wf.writeFile(
      active.scope,
      'src/nested/hello.txt',
      'updated',
      { expectedVersion: 'stale-version' },
      signal(),
    ))
    expect(stale.code).toBe('workspace-file/stale-version')

    const updated = await wf.writeFile(
      active.scope,
      'src/nested/hello.txt',
      'hello updated',
      { expectedVersion: createdFile.version },
      signal(),
    )
    expect(updated.operation).toBe('update')

    const renamed = await wf.renameEntry(active.scope, 'src/nested/hello.txt', 'src/moved.txt', {}, signal())
    expect(renamed.path).toBe('src/moved.txt')
    expect(await readFile(join(active.workspace, 'src/moved.txt'), 'utf8')).toBe('hello updated')

    const rawBytes = new Uint8Array([0, 1, 2, 253, 254, 255])
    const uploadedRaw = await wf.uploadBytes(
      active.scope,
      'bin/raw.bin',
      { base64: Buffer.from(rawBytes).toString('base64') },
      signal(),
    )
    expect(uploadedRaw).toMatchObject({ operation: 'create', bytes: 6 })
    const downloadedRaw = await wf.downloadBytes(active.scope, 'bin/raw.bin', {}, signal())
    expect(Buffer.from(downloadedRaw.data)).toEqual(Buffer.from(rawBytes))

    const uploadedB64 = await wf.uploadBytes(
      active.scope,
      'bin/b64.bin',
      { base64: Buffer.from('binary-ok').toString('base64') },
      signal(),
    )
    expect(uploadedB64).toMatchObject({ operation: 'create', bytes: 9 })
    const partial = await wf.downloadBytes(active.scope, 'bin/b64.bin', { range: { offset: 0, length: 6 } }, signal())
    expect(Buffer.from(partial.data).toString('utf8')).toBe('binary')
    expect(partial.eof).toBe(false)

    const tooLarge = await failureOf(wf.uploadBytes(
      active.scope,
      'bin/big.bin',
      { base64: Buffer.from(new Uint8Array(65)).toString('base64') },
      signal(),
    ))
    expect(tooLarge.code).toBe('workspace-file/too-large')

    const deleted = await wf.deleteEntry(active.scope, 'src', { recursive: true }, signal())
    expect(deleted.deleted).toBe(true)
    const missing = await failureOf(wf.stat(active.scope, 'src/moved.txt', signal()))
    expect(missing.code).toBe('workspace-file/not-found')
  })

  it('rejects path traversal, symlink escape, workspace-root deletion, and read-only sandbox mutations', async () => {
    active = await openWorkspace('wf-containment-')
    const wf = active.endpoint()

    const traversal = await failureOf(wf.writeFile(active.scope, '../outside/pwn.txt', 'nope', {}, signal()))
    expect(traversal.code).toBe('workspace-file/outside-workspace')

    const traversalDownload = await failureOf(wf.downloadBytes(active.scope, '../outside/secret.txt', {}, signal()))
    expect(['workspace-file/outside-workspace', 'workspace-file/not-found']).toContain(traversalDownload.code)

    await writeFile(join(active.outside, 'secret.txt'), 'top-secret')
    const outsideDownload = await failureOf(wf.downloadBytes(active.scope, '../outside/secret.txt', {}, signal()))
    expect(outsideDownload.code).toBe('workspace-file/outside-workspace')

    if (process.platform !== 'win32') {
      await symlink(active.outside, join(active.workspace, 'escape-link'))
      const symlinkWrite = await failureOf(wf.writeFile(active.scope, 'escape-link/pwn.txt', 'nope', {}, signal()))
      expect(symlinkWrite.code).toBe('workspace-file/outside-workspace')
    }

    const rootDelete = await failureOf(wf.deleteEntry(active.scope, '.', { recursive: true }, signal()))
    expect(rootDelete.code).toBe('workspace-file/outside-workspace')

    const rootRename = await failureOf(wf.renameEntry(active.scope, '.', 'moved-root', {}, signal()))
    expect(rootRename.code).toBe('workspace-file/outside-workspace')

    // Verify mutations are refused when the active sandboxPolicy is read-only.
    const workspaceDir = active.workspace
    const roCtx = new Context()
    const roFiber = await roCtx.plugin(LocalFileSystem, { cwd: workspaceDir })
    roCtx.provide('sandboxPolicy', {
      workspaceRoot: workspaceDir,
      resolve: () => ({ mode: 'read-only', workspaceRoot: workspaceDir }),
    } as never)
    try {
      const roWf = new WorkspaceFiles(roCtx, {
        maxBytes: 1024 * 1024,
        maxFileBytes: 1024 * 1024,
        maxLines: 5000,
        maxEntries: 2000,
      })
      const readOnlyWrite = await failureOf(roWf.writeFile(active.scope, 'blocked.txt', 'x', {}, signal()))
      expect(readOnlyWrite.code).toBe('workspace-file/sandbox-denied')
      const readOnlyMkdir = await failureOf(roWf.createDirectory(active.scope, 'blocked-dir', {}, signal()))
      expect(readOnlyMkdir.code).toBe('workspace-file/sandbox-denied')
    } finally {
      await roFiber.dispose()
    }
  })

  it('routes bound sessions through agentPresets.serviceFor(agent, "fs") and falls back to Host fs when unbound', async () => {
    active = await openWorkspace('wf-routing-')
    await writeFile(join(active.workspace, 'host.txt'), 'from-host')

    const remoteRoot = await mkdtemp(join(tmpdir(), 'wf-remote-ssh-'))
    const remoteCtx = new Context()
    const remoteFsFiber = await remoteCtx.plugin(LocalFileSystem, { cwd: remoteRoot })
    const remoteFs = remoteCtx.fs

    try {
      await writeFile(join(remoteRoot, 'remote.txt'), 'from-remote-ssh')
      const sshSessionId = SessionId('s-ssh-bound')
      const hostSessionId = SessionId('s-host-unbound')
      const sshAgent = { id: sshSessionId } as Agent

      const remotePolicy = {
        workspaceRoot: remoteRoot,
        resolve: () => ({ mode: 'workspace-write' as const, workspaceRoot: remoteRoot }),
      }
      const serviceFor = vi.fn((agent: Agent, key: string) => {
        if (agent.id === sshSessionId && key === 'fs') return remoteFs
        if (agent.id === sshSessionId && key === 'sandboxPolicy') return remotePolicy
        return undefined
      })

      active.ctx.provide('agents', {
        get: (id: SessionId) => (id === sshSessionId ? sshAgent : undefined),
      } as never)
      active.ctx.provide('agentPresets', { serviceFor } as never)

      const wf = active.endpoint()
      const sshScope = { sessionId: sshSessionId, workspaceRoot: active.workspace }
      const hostScope = { sessionId: hostSessionId, workspaceRoot: active.workspace }

      // Bound SSH session reads and lists from the remote SSH filesystem!
      const sshPage = await wf.read(sshScope, 'remote.txt', { sessionId: sshSessionId }, signal())
      expect(sshPage.text).toBe('from-remote-ssh')
      const sshListing = await wf.list(sshScope, '.', undefined, signal())
      expect(sshListing.entries.map(e => e.name)).toContain('remote.txt')

      // Mutations on the SSH session write exclusively to the remote filesystem!
      await wf.writeFile(sshScope, 'created-on-ssh.txt', 'remote-write', { sessionId: sshSessionId }, signal())
      expect(await readFile(join(remoteRoot, 'created-on-ssh.txt'), 'utf8')).toBe('remote-write')

      // Unbound session falls back to Host ctx.fs and does NOT see remote files.
      const hostPage = await wf.read(hostScope, 'host.txt', {}, signal())
      expect(hostPage.text).toBe('from-host')
      const missingOnHost = await failureOf(wf.stat(hostScope, 'created-on-ssh.txt', signal()))
      expect(missingOnHost.code).toBe('workspace-file/not-found')

      // Cross-session override mismatch is rejected to prevent authorization bypass.
      const mismatch = await failureOf(wf.read(hostScope, 'remote.txt', { sessionId: sshSessionId }, signal()))
      expect(mismatch.code).toBe('gateway/bad-request')
    } finally {
      await remoteFsFiber.dispose()
      await rm(remoteRoot, { recursive: true, force: true })
    }
  })
})

describe('WorkspaceFiles never replaces a file without consent', () => {
  const b64 = (text: string): { base64: string } => ({ base64: Buffer.from(text).toString('base64') })

  it('refuses a rename or move onto another entry and allows a change of letter case', async () => {
    active = await openWorkspace('wf-exists-')
    const wf = active.endpoint()
    const at = (name: string): string => join(active!.workspace, name)
    await writeFile(at('a.txt'), 'a')
    await writeFile(at('b.txt'), 'b')
    await mkdir(at('dir'))
    await writeFile(at('dir/a.txt'), 'inner')
    for (const [from, to] of [['a.txt', 'b.txt'], ['a.txt', 'dir/a.txt'], ['a.txt', 'dir'], ['dir', 'b.txt']] as const) {
      const failure = await failureOf(wf.renameEntry(active.scope, from, to, {}, signal()))
      expect(failure).toEqual({ code: 'workspace-file/already-exists', details: { path: to } })
    }
    await link(at('a.txt'), at('hard.txt'))
    expect((await failureOf(wf.renameEntry(active.scope, 'a.txt', 'hard.txt', {}, signal()))).code)
      .toBe('workspace-file/already-exists')
    expect(await readFile(at('a.txt'), 'utf8')).toBe('a')
    expect(await readFile(at('b.txt'), 'utf8')).toBe('b')
    await rm(at('hard.txt'))

    await wf.renameEntry(active.scope, 'a.txt', 'A.txt', {}, signal())
    await wf.renameEntry(active.scope, 'dir', 'Dir', {}, signal())
    expect((await readdir(active.workspace)).sort()).toEqual(['A.txt', 'Dir', 'b.txt'])
    await wf.renameEntry(active.scope, 'Dir', 'moved', {}, signal())
    expect(await readFile(at('moved/a.txt'), 'utf8')).toBe('inner')
  })

  it('refuses an upload over an existing file unless the payload says to replace it', async () => {
    active = await openWorkspace('wf-upload-exists-')
    const wf = active.endpoint()
    await writeFile(join(active.workspace, 'report.csv'), 'old')
    const refused = await failureOf(wf.uploadBytes(active.scope, 'report.csv', b64('new'), signal()))
    expect(refused).toEqual({ code: 'workspace-file/already-exists', details: { path: 'report.csv' } })
    expect(await readFile(join(active.workspace, 'report.csv'), 'utf8')).toBe('old')
    const replaced = await wf.uploadBytes(active.scope, 'report.csv', { ...b64('new'), replace: true }, signal())
    expect(replaced.operation).toBe('update')
    expect(await readFile(join(active.workspace, 'report.csv'), 'utf8')).toBe('new')
  })
})
