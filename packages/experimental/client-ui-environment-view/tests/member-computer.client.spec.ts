import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session'
import { withMemberComputer, type MemberActResult, type MemberWorkspace } from '../src/client/member-computer.ts'
import type { EnvironmentViewRemote } from '../src/client/model.ts'
import type { DeskLifecycleRequest } from '../src/types.ts'

const SESSION = 'session-1' as SessionId
const GIVE: DeskLifecycleRequest = { action: 'give', residentId: 'res-analyst', sizePreset: 'medium', source: 'local-docker' }
const DESKS = { agentsWithoutComputer: [{ residentId: 'res-analyst' }], containerRuntime: { canProvisionLocalContainer: true, runtime: 'Docker Desktop', otherProviders: [] } }

function harness(acted: MemberActResult = { ok: true, id: 'activity-1' }) {
  let assigned: string | undefined
  const act = vi.fn<MemberWorkspace['act']>(async (_, input) => {
    if (acted.ok) assigned = input.environment.mode === 'own' ? input.environment.request.provider : undefined
    return acted
  })
  const undo = vi.fn<MemberWorkspace['undo']>(async () => { assigned = undefined })
  const deskLifecycle = vi.fn().mockResolvedValue({ ok: true, value: DESKS as never })
  const listDesks = vi.fn<NonNullable<EnvironmentViewRemote['listDesks']>>(async () => ({ ok: true, value: {
    ...DESKS, agentsWithoutComputer: assigned ? [] : DESKS.agentsWithoutComputer,
    desks: assigned ? [{ place: 'own', residentId: 'res-analyst', provider: assigned }] : [],
  } as never }))
  const host = { listDesks, deskLifecycle } as Partial<EnvironmentViewRemote> as EnvironmentViewRemote
  const remote = withMemberComputer(host, () => ({ act, undo }), key => key)
  const run = (request: DeskLifecycleRequest) => remote.deskLifecycle?.(SESSION, request, new AbortController().signal)
  return { act, undo, deskLifecycle, run, listDesks }
}

describe('adding and removing an Agent computer as the signed-in member', () => {
  it('writes the charter as the member, then asks the Host to provision it', async () => {
    const h = harness()
    await expect(h.run(GIVE)).resolves.toMatchObject({ ok: true })
    expect(h.act).toHaveBeenCalledWith('setAgentEnvironment', {
      agent: 'res-analyst',
      environment: {
        mode: 'own', profile: 'gui', persistentVolumes: true, autoFallbackToHost: false,
        request: { provider: 'docker', resources: { cpus: 4, memoryMiB: 8192 } },
      },
    })
    expect(h.act.mock.invocationCallOrder[0]).toBeLessThan(h.deskLifecycle.mock.invocationCallOrder[0] ?? 0)
    expect(h.undo).not.toHaveBeenCalled()

    await h.run({ action: 'remove', residentId: 'res-analyst', environmentId: 'env-1', confirmed: true })
    expect(h.act).toHaveBeenLastCalledWith('setAgentEnvironment', { agent: 'res-analyst', environment: { mode: 'host' } })
    expect(h.deskLifecycle).toHaveBeenCalledTimes(2)
  })

  it('updates the charter for a managed first start even if only SSH is currently running', async () => {
    const h = harness()
    h.listDesks.mockResolvedValueOnce({ ok: true, value: {
      ...DESKS, containerRuntime: { canProvisionLocalContainer: false, canBootstrapLocalContainer: true, otherProviders: ['ssh'] },
    } as never })
    await h.run(GIVE)
    expect(h.act.mock.lastCall?.[1].environment).toMatchObject({ mode: 'own', request: { provider: 'docker' } })
  })

  it('never replaces an SSH assignment made after the picker opened', async () => {
    const h = harness()
    h.listDesks.mockResolvedValueOnce({ ok: true, value: {
      ...DESKS, agentsWithoutComputer: [], desks: [{ residentId: 'res-analyst', place: 'own', provider: 'ssh' }],
    } as never })
    await expect(h.run(GIVE)).rejects.toThrow('computer.member.changed')
    expect(h.act).not.toHaveBeenCalled()
    expect(h.deskLifecycle).not.toHaveBeenCalled()
  })

  it('requires the Host to confirm the requested provider for the selected resident', async () => {
    const h = harness()
    h.listDesks.mockResolvedValue({ ok: true, value: {
      ...DESKS, desks: [{ residentId: 'other', place: 'own', provider: 'docker' }],
    } as never })
    await expect(h.run(GIVE)).rejects.toThrow('computer.member.changed')
    expect(h.undo).toHaveBeenCalledWith('activity-1')
    expect(h.deskLifecycle).not.toHaveBeenCalled()
  })

  it('names the SSH host of a remote computer in the charter', async () => {
    const h = harness()
    await h.run({ ...GIVE, source: 'remote-ssh', sshProfileId: 'studio-01' })
    const environment = h.act.mock.lastCall?.[1].environment
    expect(environment).toMatchObject({ mode: 'own', request: { provider: 'ssh', image: `ssh/studio-01@sha256:${'0'.repeat(64)}` } })
  })

  it('refuses a member without editor rights with the reason, and leaves the Host untouched', async () => {
    const h = harness({ ok: false, status: 'refused', reason: { key: 'people.manager-only' } })
    await expect(h.run(GIVE)).rejects.toThrow('computer.member.managerOnly')
    await expect(h.run({ action: 'remove', residentId: 'res-analyst', environmentId: 'env-1', confirmed: true }))
      .rejects.toThrow('computer.member.managerOnly')
    expect(h.deskLifecycle).not.toHaveBeenCalled()
  })

  it('takes the charter change back when the computer cannot be created, and the retry succeeds', async () => {
    const h = harness()
    h.deskLifecycle.mockResolvedValueOnce({ ok: false, error: { message: 'image pull failed' } })
    await expect(h.run(GIVE)).resolves.toMatchObject({ ok: false, error: { message: 'image pull failed' } })
    expect(h.undo).toHaveBeenCalledWith('activity-1')
    await expect(h.run(GIVE)).resolves.toMatchObject({ ok: true })
    expect(h.act).toHaveBeenCalledTimes(2)
    expect(h.undo).toHaveBeenCalledTimes(1)
  })
})

describe('a computer change that cannot go through the charter', () => {
  const REMOVE: DeskLifecycleRequest = { action: 'remove', residentId: 'res-analyst', environmentId: 'env-1', confirmed: true }
  const host = (over: Partial<EnvironmentViewRemote> = {}) => {
    const lifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>().mockResolvedValue({ ok: true, value: DESKS as never })
    const members: Partial<EnvironmentViewRemote> = { deskLifecycle: lifecycle, ...over }
    return Object.assign(members as EnvironmentViewRemote, { lifecycle })
  }
  const run = (remote: EnvironmentViewRemote, request: DeskLifecycleRequest) =>
    remote.deskLifecycle?.(SESSION, request, new AbortController().signal)

  it('says it is unavailable without a workspace, and offers no computer changes where the Host has none', async () => {
    await expect(run(withMemberComputer(host(), () => undefined, key => key), REMOVE)).rejects.toThrow('computer.member.unavailable')
    expect(Reflect.get(withMemberComputer({} as EnvironmentViewRemote, () => undefined, key => key), 'deskLifecycle')).toBeUndefined()
  })

  it.each([
    [{ params: { message: 'Quota used up' } }, undefined, 'Quota used up'],
    [{ params: { detail: 'Image missing' } }, undefined, 'Image missing'],
    [{ params: {} }, { message: 'Gateway closed' }, 'Gateway closed'],
    [undefined, undefined, 'computer.member.refused'],
    [{ params: { message: '' } }, undefined, 'computer.member.refused'],
  ])('shows why the change was refused: %j %j', async (reason, error, shown) => {
    const h = harness({ ok: false, status: 'refused', reason, error } as never)
    await expect(h.run(GIVE)).rejects.toThrow(shown)
    expect(h.deskLifecycle).not.toHaveBeenCalled()
  })

  it('leaves the charter alone when the Host cannot list computers, or cannot run one here', async () => {
    const act = vi.fn<MemberWorkspace['act']>()
    const workspace = () => ({ act, undo: vi.fn<MemberWorkspace['undo']>() })
    const plain = host()
    await run(withMemberComputer(plain, workspace, key => key), GIVE)
    expect(plain.lifecycle).toHaveBeenCalledWith(SESSION, GIVE, expect.anything())

    const failed = { ok: false as const, error: { message: 'offline' } }
    const offline = host({ listDesks: vi.fn().mockResolvedValue(failed) })
    await expect(run(withMemberComputer(offline, workspace, key => key), GIVE)).resolves.toBe(failed)
    expect(offline.lifecycle).not.toHaveBeenCalled()

    const noRuntime = host({ listDesks: vi.fn().mockResolvedValue({
      ok: true, value: { containerRuntime: { canProvisionLocalContainer: false, otherProviders: [] } },
    }) })
    await expect(run(withMemberComputer(noRuntime, workspace, key => key), GIVE)).rejects.toThrow('computer.member.refused')
    expect(noRuntime.lifecycle).not.toHaveBeenCalled()
    expect(act).not.toHaveBeenCalled()
  })
})
