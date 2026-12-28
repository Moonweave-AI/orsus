/** The permission a person chose holds after the Host stops and starts again on the same data folder. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore, { Session, SessionId } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import PermissionPresetService from '@moonweaveai/orsus-permission-presets'
import * as JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'

async function app(root: string): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('permission tests do not execute bash') },
    run() { throw new Error('permission tests do not execute bash') },
    start() { throw new Error('permission tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'auto' } })
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(PermissionPresetService, {})
  return ctx
}

it.each(['read-only', 'danger-full-access'])('keeps "%s" after a restart', async (preset) => {
  const root = await mkdtemp(join(tmpdir(), 'orsus-permission-restart-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const first = await app(root)
  const session = first.sessions.create(SessionId('chosen'))
  first.permissionPresets.set(session, preset)
  const handle = await first.sessionPersistence.create(session.header)
  await handle.append(session.snapshotEvents())
  await handle.close()
  await first.fiber.dispose()

  const second = await app(root)
  onTestFinished(async () => { await second.fiber.dispose() })
  const reader = await second.sessionPersistence.open(SessionId('chosen'), 'read')
  const restored = Session.create(SessionId('chosen'), [...(await reader.read()).events])
  await reader.close()
  expect(second.permissionPresets.current(restored)).toBe(preset)
})
