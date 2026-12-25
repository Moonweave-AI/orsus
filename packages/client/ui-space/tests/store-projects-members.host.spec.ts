/** Refused project links, task assignment, database drafts and member commands of the Space screen store. */
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

async function fixture(patch: (base: SpaceApi) => Partial<SpaceApi> = () => ({})) {
  const host = await api()
  hosts.push(host)
  const store = new SpaceScreenStore({ ...host.api, ...patch(host.api) })
  await store.createSpace('Store commands')
  const spaceId = store.getSnapshot().spaceId!
  return { host, store, spaceId }
}

const unknownTeam = () => ({ ok: false as const,
  error: new RemoteError('space-project-link/unknown', 'No such team', { link: 'team', linkId: 'ghost' }) })

async function withProject(patch: (base: SpaceApi) => Partial<SpaceApi>) {
  const f = await fixture(patch)
  const project = await f.host.space.applyProject({ spaceId: f.spaceId, actorId: 'owner', action: 'create', requestId: 'p',
    project: { title: 'Survey', description: '' } })
  await f.store.refresh()
  const key = JSON.stringify([f.spaceId, 'owner', project.projectId])
  const draft = () => f.store.getSnapshot().teamProjectDrafts?.[key]
  return { ...f, projectId: project.projectId, draft }
}

it('shows a refused new link as its own message and clears it on the next attempt', async () => {
  let refuse = true
  const { store, spaceId } = await fixture(base => ({
    applyProject: async request => refuse ? unknownTeam() : base.applyProject(request),
  }))
  const request = { spaceId, action: 'create' as const, requestId: 'linked', project: { title: 'Linked', description: '' } }
  expect(await store.applyTeamProject(request)).toBeNull()
  expect(store.getSnapshot()).toMatchObject({ projectLinkRefusal: { key: 'work.links.unknownTeam', id: 'ghost' }, error: null })
  refuse = false
  expect(await store.applyTeamProject(request)).toMatchObject({ title: 'Linked' })
  expect(store.getSnapshot().projectLinkRefusal).toBeUndefined()
})

it('keeps edited fields after a refused link and sends them again as a new request', async () => {
  const requests: string[] = []
  let refuse = true
  const f = await withProject(base => ({ applyProject: async (request) => {
    requests.push(request.requestId)
    return refuse ? unknownTeam() : base.applyProject(request)
  } }))
  f.store.editTeamProject(f.projectId, { title: 'Renamed' })
  expect(await f.store.saveTeamProject(f.projectId)).toBe(false)
  expect(f.draft()).toMatchObject({ status: 'error', error: 'No such team', fields: { title: 'Renamed' },
    linkRefusal: { key: 'work.links.unknownTeam', id: 'ghost' } })
  expect(f.draft()?.submitted).toBeUndefined()
  f.store.editTeamProject(f.projectId, { description: 'More' })
  expect(f.draft()?.linkRefusal).toEqual({ key: 'work.links.unknownTeam', id: 'ghost' })
  refuse = false
  expect(await f.store.saveTeamProject(f.projectId)).toBe(true)
  expect(requests[1]).not.toBe(requests[0])
  expect(f.store.getSnapshot().snapshot?.projects[0]).toMatchObject({ title: 'Renamed', description: 'More' })
})

it('retries an unrelated refusal with the same request so the save stays idempotent', async () => {
  const requests: string[] = []
  let refuse = true
  const f = await withProject(base => ({ applyProject: async (request) => {
    requests.push(request.requestId)
    return refuse ? { ok: false as const, error: new RemoteError('space/forbidden', 'Not allowed', {}) } : base.applyProject(request)
  } }))
  f.store.editTeamProject(f.projectId, { title: 'Renamed' })
  expect(await f.store.saveTeamProject(f.projectId)).toBe(false)
  expect(f.draft()).toMatchObject({ status: 'error', error: 'Not allowed', fields: { title: 'Renamed' } })
  expect(f.draft()?.linkRefusal).toBeUndefined()
  refuse = false
  expect(await f.store.saveTeamProject(f.projectId)).toBe(true)
  expect(requests[1]).toBe(requests[0])
})

it('keeps a draft that is discarded while its refused save is still running', async () => {
  const gate = Promise.withResolvers<undefined>()
  const arrived = Promise.withResolvers<undefined>()
  const f = await withProject(() => ({ applyProject: async () => {
    arrived.resolve(undefined)
    await gate.promise
    return unknownTeam()
  } }))
  f.store.editTeamProject(f.projectId, { title: 'Renamed' })
  const saving = f.store.saveTeamProject(f.projectId)
  await arrived.promise
  f.store.discardTeamProject(f.projectId)
  gate.resolve(undefined)
  expect(await saving).toBe(false)
  expect(f.draft()).toMatchObject({ status: 'error', fields: { title: 'Renamed' } })
  f.store.discardTeamProject(f.projectId)
  expect(f.draft()).toBeUndefined()
})

it('restores the Space member page only for the current adopter', async () => {
  const { store } = await fixture()
  store.show('members')
  const first = vi.fn(), second = vi.fn()
  const releaseFirst = store.adoptMemberPage(first)
  expect(store.getSnapshot().surface).toBe('home')
  const releaseSecond = store.adoptMemberPage(second)
  releaseFirst()
  expect(store.openAdoptedMemberPage()).toBe(true)
  expect(second).toHaveBeenCalledTimes(1)
  releaseSecond()
  expect(store.openAdoptedMemberPage()).toBe(false)
})

it('assigns a listed task against its displayed revision and ignores an unlisted one', async () => {
  const assign = vi.fn()
  const f = await fixture(base => ({ assignTask: async (request) => { assign(request); return base.assignTask(request) } }))
  await f.store.assignTask('missing', 'owner')
  expect(assign).not.toHaveBeenCalled()
  await f.store.createPage('task', 'Measure')
  const taskId = f.store.getSnapshot().pageId!
  await f.host.api.saveTask({ pageId: taskId, expectedRevision: 1, objective: 'Measure it' })
  await f.store.refresh()
  const shown = f.store.getSnapshot().snapshot?.taskMeta.find(item => item.pageId === taskId)
  expect(shown).toBeDefined()
  await f.store.assignTask(taskId, 'owner')
  expect(assign).toHaveBeenCalledWith(expect.objectContaining({ pageId: taskId, assigneePrincipalId: 'owner',
    expectedRevision: shown!.revision }))
  const current = f.store.getSnapshot()
  expect(current.snapshot?.taskMeta.find(item => item.pageId === taskId)?.ownerPrincipalId ?? 'owner').toBe('owner')
})

it('sends member removal and role changes only for a selected Space and reports a refusal', async () => {
  const remove = vi.fn()
  const empty = new SpaceScreenStore({ removeMember: remove, setRole: remove } as object as SpaceApi)
  expect(await empty.removeMember('someone')).toBe(false)
  expect(await empty.setRole('someone', 'guest')).toBe(false)
  expect(remove).not.toHaveBeenCalled()
  const f = await fixture(() => ({ setRole: async () => ({ ok: false,
    error: new RemoteError('space/forbidden', 'Role refused', {}) }) }))
  expect(await f.store.setRole('someone', 'guest')).toBe(false)
  expect(f.store.getSnapshot().error).toBe('Role refused')
})

it('creates a database without an icon and keeps another selected Space on screen', async () => {
  const gate = Promise.withResolvers<undefined>()
  let hold = false
  const f = await fixture(base => ({ createPage: async (request) => {
    const result = await base.createPage(request)
    if (hold) await gate.promise
    return result
  } }))
  expect(await f.store.createDatabaseDraft('Plain', [], 'Table', 'plain')).toBe(true)
  const origin = f.spaceId
  await f.store.createSpace('Other')
  const other = f.store.getSnapshot().spaceId!
  await f.store.selectSpace(origin)
  hold = true
  const creating = f.store.createDatabaseDraft('Away', [], 'Table', 'away')
  await f.store.selectSpace(other)
  gate.resolve(undefined)
  expect(await creating).toBe(false)
  expect(f.store.getSnapshot()).toMatchObject({ spaceId: other })
  expect(f.store.getSnapshot().pageId).toBeNull()
})

it('reports a non-error icon failure only to the person who created the database', async () => {
  const gate = Promise.withResolvers<undefined>()
  let mode: 'value' | 'late' = 'value'
  const f = await fixture(() => ({ updatePage: async () => {
    if (mode === 'late') await gate.promise
    throw 'icon connection dropped'
  } }))
  await f.store.createDatabaseDraft('First', [], 'Table', 'first', '🧪')
  await vi.waitFor(() => { expect(f.store.getSnapshot().error).toBe('icon connection dropped') })
  mode = 'late'
  await f.store.createDatabaseDraft('Second', [], 'Table', 'second', '🧪')
  await f.host.space.inviteMember(f.spaceId, 'owner', 'Editor', 'admin', 'fixture-password')
  await f.store.login('Editor', 'fixture-password')
  gate.resolve(undefined)
  await f.store.refresh()
  expect(f.store.getSnapshot().error).toBeNull()
})

it('withdraws a provider return whose browser lifetime ends while the previous member is signed out', async () => {
  const bind = vi.fn(async (_token: string, signal: AbortSignal) => ({ signal, search: async () => new Set<string>() }))
  const host = await api()
  hosts.push(host)
  const space = await host.space.createSpace('Provider return')
  await host.space.inviteMember(space.id, 'owner', 'Member', 'member', 'fixture-password')
  const store = new SpaceScreenStore(host.api, { binding: () => ({ bind }), bindingFailureMessage: () => 'Sign in again' })
  await store.selectSpace(space.id)
  await store.login('Member', 'fixture-password')
  const lifetime = new AbortController()
  const stop = store.subscribe(() => { lifetime.abort() })
  const issue = vi.fn()
  await expect(store.completeSso(space.id, issue, 'Try again', lifetime.signal)).resolves.toBe(false)
  stop()
  expect(issue).not.toHaveBeenCalled()
  expect(store.getSnapshot().actorId).toBeNull()
})

it('stays silent when the sign-in is superseded while the withdrawn member reloads after a failure', async () => {
  const bind = vi.fn(async (_token: string, signal: AbortSignal) => ({ signal, search: async () => new Set<string>() }))
  const host = await api()
  hosts.push(host)
  const space = await host.space.createSpace('Superseded failure')
  await host.space.inviteMember(space.id, 'owner', 'Member', 'member', 'fixture-password')
  let during: (() => void) | undefined
  const store = new SpaceScreenStore({ ...host.api, listSpaces: async (request) => { during?.(); return host.api.listSpaces(request) } },
    { binding: () => ({ bind }), bindingFailureMessage: () => 'Sign in again' })
  await store.selectSpace(space.id)
  await store.login('Member', 'fixture-password')
  during = () => { during = undefined; store.clearMemberSignIn() }
  expect(await store.login('Member', 'wrong-password')).toBe(false)
  expect(store.getSnapshot().error).toBeNull()
})

it('reports a refused sign-in and invitation in the supplied language', async () => {
  const host = await api()
  hosts.push(host)
  const space = await host.space.createSpace('Localized sign-in')
  const localized = new SpaceScreenStore(host.api, { binding: () => undefined, bindingFailureMessage: () => 'Sign in again',
    signInRefusedMessage: () => '登录失败' })
  await localized.selectSpace(space.id)
  await expect(localized.login('Nobody', 'wrong-password')).resolves.toBe(false)
  expect(localized.getSnapshot().error).toBe('登录失败')
  await expect(localized.verifyInvitation('nobody@example.com', 'wrong-password')).resolves.toBe(false)
  expect(localized.getSnapshot().error).toBe('登录失败')
})

it('shows the Host words for a refused invitation when the member binding supplies none', async () => {
  const host = await api()
  hosts.push(host)
  const space = await host.space.createSpace('Plain refusal')
  const store = new SpaceScreenStore(host.api, { binding: () => undefined, bindingFailureMessage: () => 'Sign in again' })
  await store.selectSpace(space.id)
  await expect(store.verifyInvitation('nobody@example.com', 'wrong-password')).resolves.toBe(false)
  expect(store.getSnapshot().error).toEqual(expect.any(String))
})

it('reports a missing parent in the supplied language, falling back to English without a translator', async () => {
  const host = await api()
  hosts.push(host)
  const localized = new SpaceScreenStore(host.api, { binding: () => undefined, bindingFailureMessage: () => 'Sign in again',
    parentUnavailableMessage: () => '上级页面不可用' })
  await localized.createSpace('Localized')
  await expect(localized.createLinkedPage('missing', 'Child', 'request-1')).resolves.toBeNull()
  expect(localized.getSnapshot().error).toBe('上级页面不可用')
  const plain = new SpaceScreenStore(host.api)
  await plain.createSpace('Plain')
  await expect(plain.createLinkedPage('missing', 'Child', 'request-2')).resolves.toBeNull()
  expect(plain.getSnapshot().error).toContain('parent page is unavailable')
})
