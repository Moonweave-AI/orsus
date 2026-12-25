/**
 * The `permissions` projection unit and the `/permission` command: mounting
 * the permission service beside the projection registry serves only the
 * effective current value folded from permission events over the composition
 * defaults; the process-level Remote catalog owns selectable options;
 * the command child registers `/permission` whose handler switches
 * through `permission.set` (bare invocation reports, unknown names error).
 * The service requires the projection registry, omits the command without its
 * registry, and removes the projection key on unload (HMR safety).
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import type { Session } from '@moonweaveai/orsus-session'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createScope } from '@moonweaveai/orsus-scope'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import CommandRuntime from '@moonweaveai/orsus-commands'
import { CommandId } from '@moonweaveai/orsus-commands/brand'
import PermissionPresetService from '@moonweaveai/orsus-permission-presets'
import { AUTO_PRESET } from '@moonweaveai/orsus-permission-presets'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'

async function harness(options: {
  withPermission?: boolean
  config?: NonNullable<Parameters<typeof PermissionPresetService.Config>[0]>
  ctx?: Context
} = {}): Promise<{ ctx: Context; session: Session }> {
  const ctx = options.ctx ?? new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(CommandRuntime)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('permission tests do not execute bash') },
    run() { throw new Error('permission tests do not execute bash') },
    start() { throw new Error('permission tests do not execute bash') },
  })
  await ctx.plugin(ApprovalService, { policy: 'auto' })
  if (options.withPermission !== false) await ctx.plugin(PermissionPresetService, options.config ?? {})
  return { ctx, session: ctx.sessions.create(SessionId('perm-projected')) }
}

/** Mint a scoped agent over a live session (the command executor's addressing shape). */
async function agentFor(ctx: Context, session: Session) {
  const inject = vi.fn<Agent['inject']>()
  const agent = { id: session.id, session, inject } as unknown as Agent
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, { inject: ['commands'] }))
  return { agent, inject }
}

async function mountAuto(ctx: Context) {
  return ctx.plugin(Object.assign((pluginCtx: Context) => {
    pluginCtx.permissionPresets.registerAuto(() => {})
  }, { inject: ['permissionPresets'] }))
}

describe('permissions projection unit', () => {
  it('serves only the pinned new-session current value', async () => {
    const { ctx, session } = await harness()
    const value = ctx.sessionProjections.snapshot(session).values.permissions
    expect(value).toEqual({ currentValue: 'workspace-write', source: 'workspace_default' })
    expect(value).not.toHaveProperty('options')
  })

  it('announces only the default preset while a new Session records its first settings', async () => {
    const { ctx } = await harness({ config: { defaultPreset: 'danger-full-access' } })
    const announced: unknown[] = []
    ctx.on('session/created', (session) => {
      announced.push(ctx.sessionProjections.snapshot(session).values.permissions)
    }, { prepend: true })
    ctx.sessionProjections.onChanged((_session, key, value) => { if (key === 'permissions') announced.push(value) })
    ctx.sessions.create(SessionId('perm-first-values'))
    expect(announced).toHaveLength(4)
    expect(new Set(announced.map(value => (value as { currentValue: string }).currentValue))).toEqual(new Set(['danger-full-access']))
  })

  it('folds the knob events and notifies the change feed per knob append', async () => {
    const { ctx, session } = await harness()
    const changes: { key: string; value: unknown; seq: number }[] = []
    ctx.sessionProjections.onChanged((_session, key, value, seq) => {
      changes.push({ key, value, seq })
    })
    ctx.permissionPresets.set(session, 'danger-full-access')
    const permissionChanges = changes.filter(change => change.key === 'permissions')
    expect(permissionChanges).toHaveLength(3)
    expect(permissionChanges.at(-1)).toMatchObject({ key: 'permissions', value: { currentValue: 'danger-full-access' } })
    session.append('turn/start', { turn: 1 })
    expect(changes).toHaveLength(3)
  })

  it('projects custom as a current value when the knobs match no preset', async () => {
    const { ctx, session } = await harness()
    session.append('sandbox/mode', { mode: 'read-only' })
    const value = ctx.sessionProjections.snapshot(session).values.permissions
    expect(value).toEqual({ currentValue: 'custom', source: 'agent_override' })
  })

  it('names who changed the permission after the Session was created', async () => {
    const { ctx, session } = await harness()
    const { agent } = await agentFor(ctx, session)
    const source = () => ctx.sessionProjections.snapshot(session).values.permissions?.source
    await ctx.commands.execute(agent, '/permission', [], new AbortController().signal)
    expect(source()).toBe('workspace_default')
    ctx.permissionPresets.set(session, 'danger-full-access')
    expect(source()).toBe('agent_override')
    await ctx.commands.execute(agent, '/permission read-only', [], new AbortController().signal)
    expect(source()).toBe('session_override')
    ctx.permissionPresets.set(session, 'workspace-write')
    expect(source()).toBe('session_override')
  })

  it('counts a preset a person names as their choice, also the one in effect, and not a refused one', async () => {
    const { ctx, session } = await harness()
    const { agent } = await agentFor(ctx, session)
    const source = () => ctx.sessionProjections.snapshot(session).values.permissions?.source
    await ctx.commands.execute(agent, '/permission nonsense', [], new AbortController().signal)
    expect(source()).toBe('workspace_default')
    await ctx.commands.execute(agent, '/permission workspace-write', [], new AbortController().signal)
    expect(source()).toBe('session_override')
  })

  it('does not report the Host restoring a preset policy on an earlier Session as an override', async () => {
    const { ctx } = await harness({ withPermission: false })
    const session = ctx.sessions.create(SessionId('perm-realigned'))
    session.append('permission/preset', { preset: 'workspace-write' })
    session.append('sandbox/mode', { mode: 'workspace-write' })
    session.append('approval/policy', { policy: 'ask' })
    await ctx.plugin(PermissionPresetService, {})
    expect(ctx.sessionProjections.snapshot(session).values.permissions)
      .toEqual({ currentValue: 'workspace-write', source: 'workspace_default' })
  })

  it('forgets a permission command that never settled before a seed boundary', async () => {
    const { ctx, session } = await harness()
    session.append('command/run', {
      commandId: CommandId('cut-off'), name: 'permission', args: 'read-only', source: { kind: 'user' },
    })
    session.append('session/end-seed', {})
    session.append('sandbox/mode', { mode: 'read-only' })
    expect(ctx.sessionProjections.snapshot(session).values.permissions?.source).toBe('agent_override')
  })

  it('reports a policy captured at delegation as an agent override', async () => {
    const { ctx } = await harness({ withPermission: false })
    const session = ctx.sessions.create(SessionId('perm-delegated'))
    session.append('approval/policy', { policy: 'never', source: 'delegation' })
    await ctx.plugin(PermissionPresetService, {})
    expect(ctx.sessionProjections.snapshot(session).values.permissions?.source).toBe('agent_override')
    // A child's delegated policy replaces the person's choice its fork seed carried.
    const forked = ctx.sessions.create(SessionId('perm-delegated-fork'))
    const { agent } = await agentFor(ctx, forked)
    await ctx.commands.execute(agent, '/permission read-only', [], new AbortController().signal)
    forked.append('sandbox/mode', { mode: 'read-only', source: 'delegation' })
    expect(ctx.sessionProjections.snapshot(forked).values.permissions?.source).toBe('agent_override')
  })

  it('publishes Auto only through the process catalog and never changes Session seq or projection', async () => {
    const { ctx, session } = await harness()
    const beforeSeq = session.seq
    const beforeProjection = ctx.sessionProjections.snapshot(session)
    const notifications: number[] = []
    ctx.on('permission-presets/catalog-changed', () => { notifications.push(notifications.length + 1) })

    expect(ctx.permissionPresets.catalog().options.map(option => option.value))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access'])
    const fiber = await mountAuto(ctx)
    expect(ctx.permissionPresets.catalog().options.map(option => option.value))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access', AUTO_PRESET])
    expect(session.seq).toBe(beforeSeq)
    expect(ctx.sessionProjections.snapshot(session)).toEqual(beforeProjection)

    await fiber.dispose()
    expect(ctx.permissionPresets.catalog().options.map(option => option.value))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access'])
    expect(session.seq).toBe(beforeSeq)
    expect(ctx.sessionProjections.snapshot(session)).toEqual(beforeProjection)

    const reinstalled = await mountAuto(ctx)
    expect(ctx.permissionPresets.catalog().options.map(option => option.value))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access', AUTO_PRESET])
    expect(notifications).toEqual([1, 2, 3])
    await reinstalled.dispose()
    expect(notifications).toEqual([1, 2, 3, 4])
  })

  it('contains synchronous and asynchronous catalog notification failures', async () => {
    const { ctx } = await harness()
    const warned = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    ctx.on('permission-presets/catalog-changed', () => { throw new Error('sync observer failed') })
    ctx.on('permission-presets/catalog-changed', () => { throw 'sync non-error failed' })
    // oxlint-disable-next-line typescript/no-misused-promises -- the runtime intentionally contains thenable listeners.
    ctx.on('permission-presets/catalog-changed', () => Promise.reject(new Error('async observer failed')))
    // oxlint-disable-next-line typescript/no-misused-promises -- the runtime intentionally contains thenable listeners.
    ctx.on('permission-presets/catalog-changed', async () => { throw 'async non-error failed' })

    const fiber = await mountAuto(ctx)
    await vi.waitFor(() => { expect(warned).toHaveBeenCalledTimes(4) })
    expect(warned).toHaveBeenCalledWith('permission: catalog-changed listener failed: sync non-error failed')
    expect(warned).toHaveBeenCalledWith('permission: catalog-changed listener failed: async non-error failed')
    expect(ctx.permissionPresets.names).toContain(AUTO_PRESET)
    await fiber.dispose()
  })

  it('has no permissions key without the service, and drops it on unload (HMR safety)', async () => {
    const { ctx, session } = await harness({ withPermission: false })
    expect('permissions' in ctx.sessionProjections.snapshot(session).values).toBe(false)
    const fiber = await ctx.plugin(PermissionPresetService, {})
    expect(ctx.sessionProjections.snapshot(session).values.permissions)
      .toMatchObject({ currentValue: 'workspace-write' })
    await fiber.dispose()
    expect('permissions' in ctx.sessionProjections.snapshot(session).values).toBe(false)
  })
})

describe('/permission command', () => {
  it('lists and switches a contributed current-session preset', async () => {
    const { ctx, session } = await harness()
    await mountAuto(ctx)
    const { agent } = await agentFor(ctx, session)
    const listed = await ctx.commands.execute(agent, '/permission', [], new AbortController().signal)
    expect(listed?.result).toEqual({
      kind: 'success',
      text: 'current preset workspace-write (available: read-only, workspace-write, danger-full-access, auto)',
    })
    const switched = await ctx.commands.execute(agent, '/permission auto', [], new AbortController().signal)
    expect(switched?.result).toEqual({ kind: 'success', text: 'preset auto' })
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
  })

  it('switches through permission.set and logs the lifecycle pair', async () => {
    const { ctx, session } = await harness()
    const { agent, inject } = await agentFor(ctx, session)
    const execution = await ctx.commands.execute(agent, '/permission danger-full-access', [], new AbortController().signal)
    expect(execution?.result).toEqual({ kind: 'success', text: 'preset danger-full-access' })
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')
    expect(inject.mock.calls[0]?.[0]).toMatchObject({
      content: [{
        type: 'text',
        text: 'The approval policy changed from "auto" to "never" (changed by the user).',
      }],
    })
    const run = session.snapshotEvents().find(event => event.type === 'command/run')
    expect(run?.data).toMatchObject({ name: 'permission', args: ' danger-full-access' })
  })

  it('reports the current preset and the table on bare invocation', async () => {
    const { ctx, session } = await harness()
    const { agent } = await agentFor(ctx, session)
    const execution = await ctx.commands.execute(agent, '/permission', [], new AbortController().signal)
    expect(execution?.result).toEqual({
      kind: 'success',
      text: 'current preset workspace-write (available: read-only, workspace-write, danger-full-access)',
    })
    expect(session.snapshotEvents().filter(event => event.type === 'permission/preset')).toHaveLength(1)
  })

  it('rejects an unknown preset without touching the log', async () => {
    const { ctx, session } = await harness()
    const { agent } = await agentFor(ctx, session)
    const before = session.snapshotEvents().filter(event =>
      event.type !== 'command/run' && event.type !== 'command/done')
    const execution = await ctx.commands.execute(agent, '/permission yolo', [], new AbortController().signal)
    // The error text carries the same no-self-labelling rule as the success
    // texts: `permission · unknown preset "yolo" (…)`, not `unknown permission
    // preset`, which the row's own title already says.
    expect(execution?.result).toEqual({
      kind: 'error',
      text: 'unknown preset "yolo" (available: read-only, workspace-write, danger-full-access)',
    })
    expect(session.snapshotEvents().filter(event =>
      event.type !== 'command/run' && event.type !== 'command/done')).toEqual(before)
  })
})

it('keeps its own instance off the generated Settings pages', () => omitsGeneratedPage(async (ctx) => {
  await harness({ ctx, withPermission: false })
  return ctx.plugin(PermissionPresetService, {})
}))
