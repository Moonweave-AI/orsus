import { describe, expect, it, vi } from 'vitest'
import { CapabilityError, type CapabilityEntry } from '../src/index.ts'
import { APPROVAL, COMMIT, ENTRY, fakeAgent, installFixture, scriptedInstaller } from './install-support.ts'

function failureOf(run: () => unknown): CapabilityError {
  try {
    run()
  } catch (error: unknown) {
    if (error instanceof CapabilityError) return error
    throw error
  }
  throw new Error('expected a CapabilityError')
}

async function rejection(run: () => Promise<unknown>): Promise<CapabilityError> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof CapabilityError) return error
    throw error
  }
  throw new Error('expected a CapabilityError')
}

const request = (entryId: string, scope: 'agent' | 'deployment' = 'agent') => ({ entry: entryId, scope, reason: 'draw a diagram' })

describe('CapabilityInstallations.plan', () => {
  it('names a missing entry with a localized typed failure', async () => {
    const { installs } = await installFixture([ENTRY])
    const { agent } = fakeAgent()
    const error = failureOf(() => installs.plan({ ...request('plugin:ghost@1.0.0'), agent }))
    expect(error.code).toBe('CAPABILITY_NOT_FOUND')
    expect(error.message).toMatch(/capability_find/)
    expect(error.localized?.zh).toMatch(/capability_find/)
  })

  it('refuses the deployment scope without the owner setting and allows it with the setting', async () => {
    const denied = await installFixture([ENTRY])
    denied.installs.registerInstaller(scriptedInstaller())
    const { agent } = fakeAgent()
    expect(failureOf(() => denied.installs.plan({ ...request(ENTRY.id, 'deployment'), agent })).code).toBe('CAPABILITY_SCOPE_DENIED')
    const allowed = await installFixture([ENTRY], { allowDeploymentScope: true })
    allowed.installs.registerInstaller(scriptedInstaller())
    expect(allowed.installs.plan({ ...request(ENTRY.id, 'deployment'), agent }).scope).toBe('deployment')
  })

  it('refuses a kind without an installer', async () => {
    const { installs } = await installFixture([ENTRY])
    const { agent } = fakeAgent()
    expect(failureOf(() => installs.plan({ ...request(ENTRY.id), agent })).code).toBe('CAPABILITY_INSTALL_UNSUPPORTED')
  })

  it('returns the diff facts of an install and lets installer refusals through', async () => {
    const { installs } = await installFixture([ENTRY])
    const dispose = installs.registerInstaller(scriptedInstaller())
    const { agent } = fakeAgent()
    expect(installs.plan({ ...request(ENTRY.id), agent })).toMatchObject({
      entry: ENTRY, scope: 'agent', agentId: agent.id, preset: 'standard', environmentId: undefined, reason: 'draw a diagram',
      changes: ['Install diagram-kit@2.1.0.'],
    })
    dispose()
    expect(() => installs.registerInstaller(scriptedInstaller())).not.toThrow()
    expect(() => installs.registerInstaller(scriptedInstaller())).toThrow(/is registered/)
  })

  it('keeps a replaced installer registered when a stale disposer runs', async () => {
    const { installs } = await installFixture([ENTRY])
    const first = installs.registerInstaller(scriptedInstaller())
    first()
    const second = scriptedInstaller()
    installs.registerInstaller(second)
    first()
    const { agent } = fakeAgent()
    expect(installs.plan({ ...request(ENTRY.id), agent }).entry).toBe(ENTRY)
  })
})

describe('CapabilityInstallations.install', () => {
  async function planned(entries: CapabilityEntry[] = [ENTRY]) {
    const fixture = await installFixture(entries)
    const installer = scriptedInstaller()
    fixture.installs.registerInstaller(installer)
    const fake = fakeAgent()
    const plan = fixture.installs.plan({ ...request(ENTRY.id), agent: fake.agent })
    return { ...fixture, ...fake, installer, plan }
  }

  it('installs an approved plan, logs capability/installed, and audits the approver', async () => {
    const { installs, agent, events, plan, audits, installer } = await planned()
    const data = await installs.install(plan, agent, APPROVAL, new AbortController().signal)
    expect(installer.installed).toEqual([ENTRY])
    expect(data).toMatchObject({
      entry: ENTRY.id, kind: 'plugin', version: '2.1.0', digest: `git:${COMMIT}`, scope: 'agent', preset: 'standard', environment: null,
      packageName: 'diagram-kit', installedVersion: '2.1.0', approval: 'approval-1', approvedBy: 'alice', reason: 'draw a diagram',
    })
    expect(events.map(event => event.type)).toEqual(['capability/installed'])
    expect(audits).toEqual([{ data, approval: APPROVAL }])
  })

  it('records null for an entry without a content pin', async () => {
    const unpinned = { ...ENTRY, digest: undefined }
    const { installs, agent, plan } = await planned([unpinned])
    expect((await installs.install(plan, agent, APPROVAL, new AbortController().signal)).digest).toBeNull()
  })

  it('fails closed without an approval and installs nothing', async () => {
    const { installs, agent, plan, installer, events } = await planned()
    const error = await rejection(() => installs.install(plan, agent, undefined, new AbortController().signal))
    expect(error.code).toBe('CAPABILITY_APPROVAL_REQUIRED')
    expect(installer.installed).toEqual([])
    expect(events).toEqual([])
  })

  it('refuses when the content pin changed after approval', async () => {
    const { agent, plan, installer, events } = await planned()
    const swapped = await installFixture([{ ...ENTRY, digest: 'git:evil' }])
    swapped.installs.registerInstaller(installer)
    const error = await rejection(() => swapped.installs.install(plan, agent, APPROVAL, new AbortController().signal))
    expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(installer.installed).toEqual([])
    expect(events).toEqual([])
  })

  it('refuses when the entry left the catalog or its installer was removed', async () => {
    const { agent, plan } = await planned()
    const empty = await installFixture([])
    empty.installs.registerInstaller(scriptedInstaller())
    expect((await rejection(() => empty.installs.install(plan, agent, APPROVAL, new AbortController().signal))).code).toBe('CAPABILITY_NOT_FOUND')
    const bare = await installFixture([ENTRY])
    expect((await rejection(() => bare.installs.install(plan, agent, APPROVAL, new AbortController().signal))).code).toBe('CAPABILITY_INSTALL_UNSUPPORTED')
  })

  it('reports an unexpected installer failure as typed without its raw text and leaves the log unchanged', async () => {
    const fixture = await installFixture([ENTRY])
    const cause = new Error('boom at /Users/someone/profile')
    fixture.installs.registerInstaller(scriptedInstaller({ install: () => Promise.reject(cause) }))
    const { agent, events } = fakeAgent()
    const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
    const failure = await rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))
    expect(failure).toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED', cause })
    expect(failure.message).not.toContain('boom')
    expect(failure.localized?.zh).not.toContain('boom')
    expect(events).toEqual([])
    expect(fixture.audits).toEqual([])
  })

  it('lets a typed installer failure through unchanged', async () => {
    const fixture = await installFixture([ENTRY])
    const typed = new CapabilityError('already there', 'CAPABILITY_ALREADY_INSTALLED')
    fixture.installs.registerInstaller(scriptedInstaller({ install: () => Promise.reject(typed) }))
    const { agent } = fakeAgent()
    const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
    await expect(fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal)).rejects.toBe(typed)
  })

  it('aborts a slow install at the configured timeout with a typed failure', async () => {
    const fixture = await installFixture([ENTRY], { timeoutMs: 1000 })
    fixture.installs.registerInstaller(scriptedInstaller({
      install: (_request, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason instanceof Error ? signal.reason : new Error('aborted')) }) }),
    }))
    const { agent } = fakeAgent()
    const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
    const running = rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))
    await fixture.clock.advance(1000)
    expect((await running).code).toBe('CAPABILITY_INSTALL_FAILED')
  })

  it('aborts with the caller and with disposal', async () => {
    const fixture = await installFixture([ENTRY])
    fixture.installs.registerInstaller(scriptedInstaller({
      install: (_request, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason instanceof Error ? signal.reason : new Error('aborted')) }) }),
    }))
    const { agent } = fakeAgent()
    const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
    const caller = new AbortController()
    const first = fixture.installs.install(plan, agent, APPROVAL, caller.signal)
    caller.abort(new Error('cancelled by caller'))
    await expect(first).rejects.toThrow('cancelled by caller')
    const second = rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))
    await fixture.installs.dispose()
    expect((await second).code).toBe('CAPABILITY_CLOSED')
  })

  describe('an installer that never looks at its signal', () => {
    /** Settles only when the test releases it, like a package manager that cannot be interrupted. */
    function stuck() {
      const release = Promise.withResolvers<{ packageName: string; version: string }>()
      return { release, installer: scriptedInstaller({ install: () => release.promise }) }
    }

    it('cannot hold the call past the timeout', async () => {
      const fixture = await installFixture([ENTRY], { timeoutMs: 1000 })
      const { installer, release } = stuck()
      fixture.installs.registerInstaller(installer)
      const { agent, events } = fakeAgent()
      const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
      const running = rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))
      await fixture.clock.advance(1000)
      const error = await running
      expect(error).toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED' })
      expect(error.message).toMatch(/timed out/)
      release.resolve({ packageName: 'diagram-kit', version: '2.1.0' })
      expect(events).toEqual([])
      expect(fixture.audits).toEqual([])
    })

    it('cannot hold the call past the caller\'s cancellation, including one that came first', async () => {
      const fixture = await installFixture([ENTRY])
      const { installer, release } = stuck()
      fixture.installs.registerInstaller(installer)
      const { agent, events } = fakeAgent()
      const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
      const caller = new AbortController()
      const running = fixture.installs.install(plan, agent, APPROVAL, caller.signal)
      caller.abort(new Error('cancelled by caller'))
      await expect(running).rejects.toThrow('cancelled by caller')
      await expect(fixture.installs.install(plan, agent, APPROVAL, AbortSignal.abort(new Error('already cancelled')))).rejects.toThrow('already cancelled')
      release.resolve({ packageName: 'diagram-kit', version: '2.1.0' })
      expect(events).toEqual([])
    })

    it('cannot hold the call past teardown, and teardown waits until the installer returned', async () => {
      const fixture = await installFixture([ENTRY])
      const { installer, release } = stuck()
      fixture.installs.registerInstaller(installer)
      const { agent, events } = fakeAgent()
      const plan = fixture.installs.plan({ ...request(ENTRY.id), agent })
      const running = rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))
      let disposed = false
      const closing = fixture.installs.dispose().then(() => { disposed = true })
      expect((await running).code).toBe('CAPABILITY_CLOSED')
      await Promise.resolve()
      expect(disposed).toBe(false)
      release.reject(new Error('stopped late'))
      await closing
      expect(disposed).toBe(true)
      expect(events).toEqual([])
      // An install started after teardown fails at once and starts no work.
      const calls = vi.spyOn(installer, 'install')
      expect((await rejection(() => fixture.installs.install(plan, agent, APPROVAL, new AbortController().signal))).code).toBe('CAPABILITY_CLOSED')
      expect(calls).not.toHaveBeenCalled()
    })
  })
})
