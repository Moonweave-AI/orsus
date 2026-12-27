/**
 * Tests for the folders a person adds to a Session: which folders are refused,
 * how the recorded ones reach later policies, and when they stop applying.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/orsus-session'
import SandboxPolicyService, { WritableFolderError } from '@moonweaveai/orsus-sandbox-policy'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'

let home: string
let folder: string

beforeEach(() => {
  // The home directory must lie outside the temp areas, which are writable already.
  home = realpathSync.native(mkdtempSync(join(process.cwd(), '.tmp-writable-')))
  for (const name of ['ws', 'backup', '.config/app', 'Library/x', 'AppData/Roaming', 'tools/bin/inner']) {
    mkdirSync(join(home, name), { recursive: true })
  }
  writeFileSync(join(home, 'file'), '')
  folder = join(home, 'backup')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('PATH', join(home, 'tools', 'bin'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function mounted() {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' })
  const id = SessionId('writable')
  const session = Session.create(id, undefined, {
    version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: join(home, 'ws'),
  })
  const text = async (): Promise<string> => (await ctx.systemPrompt.assemble({ agent: { session } as Agent }))
    .contexts.find(context => context.name === 'sandbox:policy')?.text ?? ''
  const added = () => ctx.sessionProjections.stateOf(session, 'sandboxWritableFolders')
  return { ctx, session, text, added }
}

describe('adding a folder', () => {
  it('records the canonical folder once and adds it to the policy and the model text', async () => {
    const { ctx, session, text, added } = await mounted()
    expect(await ctx.sandboxPolicy.allowWritableFolder(session, '~/backup')).toBe(folder)
    expect(ctx.sandboxPolicy.resolve({ session }).writableFolders).toEqual([folder])
    expect(await text()).toContain(`folders writable: ${JSON.stringify(folder)}`)
    session.append('sandbox/writable-folder', { path: folder }, { ignorable: true })
    expect(added()?.folders).toEqual([folder])
  })

  it('forgets added folders when a new machine job starts in the Session', async () => {
    const { ctx, session, added } = await mounted()
    await ctx.sandboxPolicy.allowWritableFolder(session, '~/backup')
    session.append('session/grants-ended', {}, { ignorable: true })
    expect(added()?.folders ?? []).toEqual([])
  })

  it.each([
    ['relative', 'not-a-directory'],
    ['~/missing', 'not-a-directory'],
    ['~/file', 'not-a-directory'],
    ['~', 'too-broad'],
    ['/', 'too-broad'],
    ['~/.config', 'protected'],
    ['~/.config/app', 'protected'],
    ['~/Library', 'protected'],
    ['~/Library/x', 'protected'],
    ['~/AppData', 'protected'],
    ['~/AppData/Roaming', 'protected'],
    ['~/tools', 'protected'],
    ['~/tools/bin/inner', 'protected'],
    ['~/ws', 'already-writable'],
  ])('refuses %s as %s', async (requested, refusal) => {
    const { ctx, session } = await mounted()
    const refused = ctx.sandboxPolicy.allowWritableFolder(session, requested)
    await expect(refused).rejects.toBeInstanceOf(WritableFolderError)
    await expect(refused).rejects.toMatchObject({ refusal })
  })

  it('refuses a folder holding a denied file that lies outside the denied roots', async () => {
    const { ctx, session } = await mounted()
    ctx.sandboxPolicy.restrictReads(() => ({ roots: [], files: [join(folder, 'token')], allow: [] }))
    await expect(ctx.sandboxPolicy.allowWritableFolder(session, folder)).rejects.toMatchObject({ refusal: 'protected' })
  })

  it('adds a folder when the Host has no PATH', async () => {
    const { ctx, session } = await mounted()
    vi.stubEnv('PATH', undefined)
    await expect(ctx.sandboxPolicy.allowWritableFolder(session, folder)).resolves.toBe(folder)
  })

  it('refuses a folder added before', async () => {
    const { ctx, session } = await mounted()
    await ctx.sandboxPolicy.allowWritableFolder(session, folder)
    await expect(ctx.sandboxPolicy.allowWritableFolder(session, folder)).rejects.toMatchObject({ refusal: 'already-writable' })
  })
})

describe('a Session that runs on another file system', () => {
  it.each([
    ['environment/bound', { isolation: 'remote' }, true],
    ['environment/bound', {}, true],
    ['environment/bound', { isolation: 'same-world' }, false],
    ['environment/changed', { current: { isolation: 'vm' }, reason: 'rebound' }, true],
    ['environment/changed', { reason: 'failed' }, true],
    ['environment/changed', { reason: 'released' }, false],
    ['environment/changed', { current: null }, false],
    ['environment/changed', { current: { isolation: 'same-world' } }, false],
    ['environment/changed', 7, true],
  ])('reads %s %j as elsewhere: %s', async (type, data, elsewhere) => {
    const { ctx, session, added } = await mounted()
    await ctx.sandboxPolicy.allowWritableFolder(session, folder)
    session.append(type as never, data as never)
    expect(added()?.elsewhere).toBe(elsewhere)
    expect(ctx.sessionProjections.snapshot(session, ['sandboxWritableFolders']).values.sandboxWritableFolders)
      .toEqual(elsewhere ? null : [folder])
    expect(ctx.sandboxPolicy.resolve({ session }).writableFolders).toEqual(elsewhere ? undefined : [folder])
    if (elsewhere) {
      await expect(ctx.sandboxPolicy.allowWritableFolder(session, folder)).rejects.toMatchObject({ refusal: 'unavailable' })
    }
  })
})
