/**
 * Tests for the sandbox-policy home: the deployment default (mode +
 * workspaceRoot) the service exposes, and the per-session `sandbox/mode`
 * override kit (fold + write path) every enforcing capability reads.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/orsus-session'
import { isReadDenied } from '@moonweaveai/orsus-sandbox'
import SandboxPolicyService, { SANDBOX_MODES, setSandboxMode, type SandboxCallId } from '@moonweaveai/orsus-sandbox-policy'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SystemPrompt, { renderContextSnapshot, renderPrompt } from '@moonweaveai/orsus-system-prompt'

async function mounted(config: { mode?: 'read-only' | 'workspace-write' | 'danger-full-access'; workspaceRoot?: string } = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, config)
  return ctx
}

function session(id: string, cwd?: string): Session {
  const sessionId = SessionId(id)
  return Session.create(sessionId, undefined, {
    version: SESSION_FORMAT_VERSION,
    id: sessionId,
    createdAt: 0,
    isSeeded: false,
    ...cwd === undefined ? {} : { cwd },
  })
}

/** Matches any resolved host-secret protection; its contents vary with the machine running the test. */
const anyProtection: unknown = expect.anything()

function agentFor(activeSession: Session): Agent {
  return { session: activeSession } as Agent
}

async function policyContext(ctx: Context, activeSession: Session): Promise<string | undefined> {
  return (await ctx.systemPrompt.assemble({ agent: agentFor(activeSession) }))
    .contexts.find(context => context.name === 'sandbox:policy')?.text
}

describe('SandboxPolicyService', () => {
  it('defaults to read-only under the process cwd', async () => {
    const ctx = await mounted()
    expect(ctx.sandboxPolicy.defaultMode).toBe('read-only')
    expect(ctx.sandboxPolicy.workspaceRoot).toBe(resolve(process.cwd()))
  })

  it('preserves an absolute execution-world root without host path normalization', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/ws/../ws/./sub' })
    expect(ctx.sandboxPolicy.defaultMode).toBe('workspace-write')
    expect(ctx.sandboxPolicy.workspaceRoot).toBe('/ws/../ws/./sub')
  })

  it('rejects a relative deployment workspace root at load', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionProjectionRegistry)
      await expect(ctx.plugin(SandboxPolicyService, { workspaceRoot: 'relative/workspace' }))
        .rejects.toThrow('sandbox-policy: workspace root must be an absolute execution-world path')
      expect(ctx.get('sandboxPolicy')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('lets only the allowed call of a read-only Session write in its workspace, until the call ends', async () => {
    const ctx = await mounted()
    const [work, other] = [session('work', '/work'), session('other', '/other')]
    const [allowed, next] = ['call-1' as SandboxCallId, 'call-2' as SandboxCallId]
    const end = ctx.sandboxPolicy.allowWorkspaceWrite(work, allowed)
    expect(ctx.sandboxPolicy.resolve({ session: work, callId: allowed })).toMatchObject({ mode: 'workspace-write', workspaceRoot: '/work' })
    for (const request of [{ session: work }, { session: work, callId: next }, { session: other, callId: allowed }, { callId: allowed }]) {
      expect(ctx.sandboxPolicy.resolve(request).mode).toBe('read-only')
    }
    ctx.sandboxPolicy.allowWorkspaceWrite(work, next)()
    end()
    expect(ctx.sandboxPolicy.resolve({ session: work, callId: allowed }).mode).toBe('read-only')
  })

  it('keeps a wider mode for an allowed call', async () => {
    const ctx = await mounted({ mode: 'danger-full-access' })
    const work = session('work', '/work')
    ctx.sandboxPolicy.allowWorkspaceWrite(work, 'call-1' as SandboxCallId)
    expect(ctx.sandboxPolicy.resolve({ session: work, callId: 'call-1' as SandboxCallId }).mode).toBe('danger-full-access')
  })

  it('resolves the deployment policy for an agentless call', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })
    expect(ctx.sandboxPolicy.resolve()).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/fallback',
    })
  })

  it('resolves each session mode and cwd together without changing the fallback', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })
    const first = session('sess-first', '/projects/first')
    const second = session('sess-second', '/projects/second')
    setSandboxMode(second, 'read-only')

    expect(ctx.sandboxPolicy.resolve({ session: first })).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/projects/first',
      sessionId: 'sess-first',
      hostSecretProtection: anyProtection,
    })
    expect(ctx.sandboxPolicy.resolve({ session: second })).toEqual({
      mode: 'read-only',
      workspaceRoot: '/projects/second',
      sessionId: 'sess-second',
      hostSecretProtection: anyProtection,
    })
    expect(ctx.sandboxPolicy.overrideOf(first)).toBeUndefined()
    expect(ctx.sandboxPolicy.overrideOf(second)).toBe('read-only')
    expect(ctx.sandboxPolicy.resolve()).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/fallback',
    })
  })

  it.skipIf(process.platform === 'win32')('preserves symlink-sensitive session cwd for its enforcing provider', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orsus-policy-cwd-'))
    try {
      const lexical = join(root, 'lexical')
      const physical = join(root, 'physical')
      const child = join(physical, 'child')
      mkdirSync(lexical)
      mkdirSync(child, { recursive: true })
      const link = join(lexical, 'link')
      symlinkSync(child, link, 'dir')
      const cwd = `${link}${sep}..`
      const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })

      expect(ctx.sandboxPolicy.resolve({ session: session('sess-symlink-parent', cwd) })).toEqual({
        mode: 'workspace-write',
        workspaceRoot: cwd,
        sessionId: 'sess-symlink-parent',
        hostSecretProtection: anyProtection,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lets an approved mode outrank the session mode while retaining its root', async () => {
    const ctx = await mounted({ workspaceRoot: '/fallback' })
    const active = session('sess-approved', '/projects/approved')
    setSandboxMode(active, 'read-only')
    expect(ctx.sandboxPolicy.resolve({ session: active, mode: 'danger-full-access' })).toEqual({
      mode: 'danger-full-access',
      workspaceRoot: '/projects/approved',
      sessionId: 'sess-approved',
      hostSecretProtection: anyProtection,
    })
  })

  it('uses the configured root when a session has no cwd', async () => {
    const ctx = await mounted({ workspaceRoot: '/fallback' })
    expect(ctx.sandboxPolicy.resolve({ session: session('sess-no-cwd') }).workspaceRoot).toBe('/fallback')
  })

  it('rejects a mode outside the closed vocabulary at load', async () => {
    const ctx = new Context()
    // Config validation runs when the fiber activates, and the policy seam
    // requires the projection registry (mandatory injection) to activate.
    await ctx.plugin(SessionProjectionRegistry)
    // schemastery rejects the union violation when the plugin loads.
    await expect(ctx.plugin(SandboxPolicyService, { mode: 'yolo' as never })).rejects.toThrow()
  })

  it('disposes the service and context contribution from a child fiber (HMR safety)', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(SessionProjectionRegistry)
    const fiber = await ctx.plugin(SandboxPolicyService, {})
    expect(ctx.sandboxPolicy).toBeDefined()
    expect(await policyContext(ctx, session('sess-hmr'))).toContain('read-only')
    await fiber.dispose()
    expect(ctx.get('sandboxPolicy')).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).contexts.find(context => context.name === 'sandbox:policy')).toBeUndefined()
  })
})

describe('sandbox:policy request context', () => {
  async function promptMounted(config: { mode?: 'read-only' | 'workspace-write' | 'danger-full-access'; workspaceRoot?: string } = {}): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicyService, config)
    return ctx
  }

  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)('renders the exact %s policy without a capability inventory', async (mode) => {
    const ctx = await promptMounted({ mode, workspaceRoot: '/fallback' })
    ctx.provide('sandbox', { hostSecretProtectionStatus: () => 'enforced' } as never)
    const workspaceRoot = '/projects/../projects/current'
    const expected = {
      'read-only': 'Current Orsus file policy: read-only. Any available operation enforced by the Orsus file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.',
      'workspace-write': `Current Orsus file policy: workspace-write. Any available operation enforced by the Orsus file sandbox may modify files under the session workspace: ${JSON.stringify(workspaceRoot)}. Some platform temporary areas may also be writable.`,
      'danger-full-access': 'Current Orsus file policy: danger-full-access. The Orsus file sandbox does not restrict file modifications by available operations.\nHarness secret read protection is absent for shell commands under this policy: they can read Harness secret and state files. File tools still refuse those files.',
    } as const

    expect(await policyContext(ctx, session(`sess-${mode}`, '/projects/../projects/current'))).toBe(expected[mode])
  })

  it('keeps the complete rendered prompt byte-stable across TMPDIR changes', async () => {
    const ctx = await promptMounted({ mode: 'workspace-write' })
    const active = session('sess-tmpdir-stability', '/projects/current')
    const previous = process.env.TMPDIR
    try {
      process.env.TMPDIR = '/tmp/first-host-temp'
      const firstAssembly = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
      const firstPrompt = renderPrompt(firstAssembly)
      const firstContext = renderContextSnapshot(firstAssembly)
      process.env.TMPDIR = '/tmp/second-host-temp'
      const secondAssembly = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
      expect(renderPrompt(secondAssembly)).toBe(firstPrompt)
      expect(renderContextSnapshot(secondAssembly)).toBe(firstContext)
      expect(firstContext).not.toContain('host-temp')
    } finally {
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
    }
  })

  it('reflects the latest durable switch on the next assembly and stays byte-stable otherwise', async () => {
    const ctx = await promptMounted()
    ctx.provide('sandbox', { hostSecretProtectionStatus: () => 'enforced' } as never)
    const active = session('sess-switch', '/projects/current')
    const first = await policyContext(ctx, active)
    expect(await policyContext(ctx, active)).toBe(first)

    setSandboxMode(active, 'danger-full-access')
    const danger = await policyContext(ctx, active)
    expect(danger).toBe('Current Orsus file policy: danger-full-access. The Orsus file sandbox does not restrict file modifications by available operations.\nHarness secret read protection is absent for shell commands under this policy: they can read Harness secret and state files. File tools still refuse those files.')
    expect(await policyContext(ctx, active)).toBe(danger)

    setSandboxMode(active, 'workspace-write')
    expect(await policyContext(ctx, active)).toBe(`Current Orsus file policy: workspace-write. Any available operation enforced by the Orsus file sandbox may modify files under the session workspace: ${JSON.stringify('/projects/current')}. Some platform temporary areas may also be writable.`)
  })

  it('reconstructs resumed policy from the session log and omits diagnostics without an agent', async () => {
    const active = session('sess-resume', '/projects/current')
    setSandboxMode(active, 'workspace-write')
    const resumed = Session.create(active.id, active.snapshotEvents(), active.header)
    const ctx = await promptMounted({ mode: 'read-only' })

    expect(await policyContext(ctx, resumed)).toContain('workspace-write')
    expect((await ctx.systemPrompt.assemble()).contexts.find(context => context.name === 'sandbox:policy')?.text).toBe('')
  })
})

describe('the sandbox/mode session kit', () => {
  it('SANDBOX_MODES lists every mode for advertisement and validation', () => {
    expect(SANDBOX_MODES).toEqual(['read-only', 'workspace-write', 'danger-full-access'])
  })

  it('the sandboxMode projection folds to the last switch, or null without one', async () => {
    const ctx = await mounted()
    const session = Session.create(SessionId('sess-fold'))
    expect(ctx.sessionProjections.stateOf(session, 'sandboxMode')).toBeNull()
    setSandboxMode(session, 'workspace-write')
    setSandboxMode(session, 'read-only')
    expect(ctx.sessionProjections.stateOf(session, 'sandboxMode')).toBe('read-only')
  })

  it('setSandboxMode appends exactly one sandbox/mode event per switch', () => {
    const session = Session.create(SessionId('sess-write'))
    setSandboxMode(session, 'danger-full-access')
    const modeEvents = session.snapshotEvents().filter(e => e.type === 'sandbox/mode')
    expect(modeEvents).toHaveLength(1)
    expect(modeEvents[0]?.data).toEqual({ mode: 'danger-full-access' })
  })
})

describe('Host-secret protection of ordinary Sessions', () => {
  const NOTICE = 'Harness secret read protection is absent for shell commands under this policy'

  it('names the Harness home for a Session and nothing for an agentless call', async () => {
    const ctx = await mounted()
    const active = session('sess-protected', '/projects/protected')
    const resolved = ctx.sandboxPolicy.resolve({ session: active })
    expect(resolved.readDeny).toBeUndefined()
    expect(resolved.hostSecretProtection).toEqual(ctx.sandboxPolicy.fileReadDenyOf(active))
    expect(resolved.hostSecretProtection?.roots.length).toBeGreaterThan(0)
    expect(ctx.sandboxPolicy.resolve().hostSecretProtection).toBeUndefined()
  })

  it("leaves the Host working directory's `.env` readable and keeps other credential files covered", async () => {
    const workingEnv = resolve('.env')
    const store = resolve(tmpdir(), 'credential-store.yaml')
    const ctx = await mounted()
    ctx.provide('credentials', { secretPaths: () => [store, workingEnv], replacedSecretPaths: () => [] } as never)
    const protection = ctx.sandboxPolicy.fileReadDenyOf(session('sess-env', '/projects/env'))
    expect(isReadDenied(workingEnv, protection)).toBe(false)
    expect(isReadDenied(store, protection)).toBe(true)
  })

  it('allows reading $ORSUS_HOME/workspaces while keeping secrets and state directories denied', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orsus-home-workspaces-'))
    const previous = process.env.ORSUS_HOME
    try {
      process.env.ORSUS_HOME = home
      const ctx = await mounted()
      const protection = ctx.sandboxPolicy.fileReadDenyOf(session('sess-home-workspaces', '/projects/other'))
      expect(isReadDenied(join(home, 'workspaces', 'default', 'note.txt'), protection)).toBe(false)
      expect(isReadDenied(join(home, '.credentials.yaml'), protection)).toBe(true)
      expect(isReadDenied(join(home, 'sessions', 'abc.jsonl'), protection)).toBe(true)
      expect(isReadDenied(join(home, 'storages', 'domain.json'), protection)).toBe(true)
      expect(isReadDenied(join(home, 'profiles', 'desktop', 'cordis.yml'), protection)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.ORSUS_HOME
      else process.env.ORSUS_HOME = previous
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('holds one read restriction at a time and restores the Host-secret protection once it is released', async () => {
    const ctx = await mounted()
    const active = session('sess-released', '/projects/released')
    const release = ctx.sandboxPolicy.restrictReads(() => ({ roots: [resolve(tmpdir(), 'restricted')], files: [], allow: [] }))
    expect(() => ctx.sandboxPolicy.restrictReads(() => undefined)).toThrow('a read restriction is already registered')
    expect(ctx.sandboxPolicy.readDenyOf(active)).toBeDefined()
    release()
    await vi.waitFor(() => { expect(ctx.sandboxPolicy.readDenyOf(active)).toBeUndefined() })
    expect(ctx.sandboxPolicy.protectionOf(active)).toEqual(ctx.sandboxPolicy.fileReadDenyOf(active))
    expect(ctx.sandboxPolicy.protectionOf(active)?.roots.length).toBeGreaterThan(0)
  })

  it('never offers a restricted Session the protection that routes may drop', async () => {
    const ctx = await mounted()
    ctx.sandboxPolicy.restrictReads(() => ({ roots: [resolve(tmpdir(), 'restricted')], files: [], allow: [] }))
    const active = session('sess-restricted', '/projects/restricted')
    for (const mode of SANDBOX_MODES) {
      const resolved = ctx.sandboxPolicy.resolve({ session: active, mode })
      expect(resolved.readDeny).toBeDefined()
      expect(resolved.hostSecretProtection).toBeUndefined()
      expect(ctx.sandboxPolicy.shellProtectionOf(resolved)).toBeUndefined()
    }
    expect(ctx.sandboxPolicy.protectionOf(active)).toBeUndefined()
    expect(ctx.sandboxPolicy.fileReadDenyOf(active)).toEqual(ctx.sandboxPolicy.readDenyOf(active))
  })

  it.each([
    ['full access', 'danger-full-access', 'enforced', true],
    ['an enforcing backend', 'workspace-write', 'enforced', false],
    ['a backend that cannot enforce it', 'workspace-write', 'absent', true],
    ['no sandbox provider', 'workspace-write', undefined, true],
  ] as const)('tells the model about absent protection under %s', async (_name, mode, status, told) => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(SessionProjectionRegistry)
    if (status !== undefined) ctx.provide('sandbox', { hostSecretProtectionStatus: () => status } as never)
    await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: '/fallback' })
    const text = await policyContext(ctx, session('sess-notice', '/projects/notice'))
    expect(text?.includes(NOTICE)).toBe(told)
  })
})
