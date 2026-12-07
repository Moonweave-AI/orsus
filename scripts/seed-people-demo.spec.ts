/** The people demo seed refuses the default home and fills an isolated one through the real actions. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_AGENTS, DEMO_CREDENTIALS, DEMO_INVITES, DEMO_MEMBERS, DEMO_ROLES, DEMO_SKILLS, DEMO_TEAMS, HostCaller, hostFromArgs, homeFromArgs, seed, seedAgents, type HostFetch } from './seed-people-demo.ts'

let home: string | undefined
afterEach(async () => { if (home !== undefined) await rm(home, { recursive: true, force: true }); home = undefined })

describe('seed-people-demo', () => {
  it('requires an isolated home and refuses the default one', () => {
    expect(() => homeFromArgs([])).toThrow('--home')
    expect(() => homeFromArgs(['--home', ''])).toThrow('--home')
    expect(() => homeFromArgs(['--home', '/x/.cantilune'], '/x/.cantilune')).toThrow('default home')
    expect(homeFromArgs(['--home', '/x/demo'], '/x/.cantilune')).toBe('/x/demo')
  })

  it('creates the teams and roles of the demo organization', async () => {
    home = await mkdtemp(join(tmpdir(), 'seed-people-'))
    expect(await seed(home)).toBe(DEMO_TEAMS.length + DEMO_ROLES.length + DEMO_SKILLS.length + DEMO_CREDENTIALS.length)
    const files = await readdir(join(home, 'storages'))
    const text = (await Promise.all(files.map(file => readFile(join(home!, 'storages', file), 'utf8')))).join('\n')
    expect(text).toContain('Engineering lead')
    expect(text).toContain('Product & Eng')
    expect(text).toContain('support-triage')
    expect(text).toContain('cred:github-pat')
  })

  it('refuses a second seed of the same home because the team names are taken', async () => {
    home = await mkdtemp(join(tmpdir(), 'seed-people-'))
    await seed(home)
    await expect(seed(home)).rejects.toThrow()
  })

  it('reads the Host URL from argv', () => {
    expect(hostFromArgs(['--host', 'http://127.0.0.1:1/?token=t'])).toBe('http://127.0.0.1:1/?token=t')
    expect(hostFromArgs(['--home', '/x'])).toBeUndefined()
  })
})

interface Row { id: string; name: string; status?: string }

/** A Host that keeps the rows its actions create, so the seed can be run twice. */
function fakeHost(options: { providers?: readonly { id: string }[]; cookie?: boolean; failAct?: boolean; noRoles?: boolean } = {}) {
  const calls: { method: string; args: Record<string, unknown> }[] = []
  const person: Row[] = [{ id: 'owner', name: DEMO_MEMBERS[0].name }]
  const role: Row[] = (options.noRoles === true ? [] : DEMO_ROLES).map((row, index) => ({ id: `r${index}`, name: row.name }))
  const http: HostFetch = async (_url, init) => {
    const empty = { getSetCookie: () => (options.cookie === false ? [] : ['dsh-auth-x=abc; Path=/', 'other=1']), get: () => null }
    if (init?.method === 'GET') return { headers: empty, json: async () => ({}) }
    const body = JSON.parse(init?.body ?? '{}') as { method: string; payload: { args: Record<string, unknown> } }
    const { method, payload: { args } } = body
    calls.push({ method, args })
    const ok = (value: unknown) => ({ headers: empty, json: async () => ({ result: { ok: true, value } }) })
    if (method === 'llm/listProviders') return ok(options.providers ?? [{ id: 'p' }])
    if (method === 'workspace/query') return ok({ items: (args['request'] as { kind: string }).kind === 'role' ? role : person })
    if (method === 'broken') return { headers: empty, json: async () => ({ result: { ok: false, error: 'boom' } }) }
    if (options.failAct === true) return ok({ ok: false, status: 'refused', reason: { key: 'nope' } })
    const request = args['request'] as { name: string; input: Record<string, unknown> }
    if (request.name === 'createAgent') person.push({ id: `a${person.length}`, name: String(request.input['name']) })
    if (request.name === 'inviteMember') person.push({ id: `m${person.length}`, name: String(request.input['name']), status: 'invited' })
    if (request.name === 'retireAgent') person.find(row => row.id === request.input['id'])!.status = 'retired'
    return ok({ ok: true, value: null })
  }
  return { calls, http, person }
}

describe('seedAgents', () => {
  it('creates the agents, titles the owner, retires one, and invites the pending members once', async () => {
    const host = fakeHost()
    const caller = await HostCaller.open('http://127.0.0.1:9/?token=t', host.http)
    const first = await seedAgents(caller)
    const actions = host.calls.filter(call => call.method === 'workspace/act').map(call => (call.args['request'] as { name: string }).name)
    expect(actions.filter(name => name === 'createAgent')).toHaveLength(DEMO_AGENTS.length)
    expect(actions).toContain('retireAgent')
    expect(actions.filter(name => name === 'inviteMember')).toHaveLength(DEMO_INVITES.length)
    expect(first).toBe(1 + DEMO_AGENTS.length + 1 + DEMO_INVITES.length)
    expect(await seedAgents(caller)).toBe(1)
  })

  it('refuses a Host without a model provider and a role the home lacks', async () => {
    await expect(seedAgents(await HostCaller.open('http://h/?token=t', fakeHost({ providers: [] }).http))).rejects.toThrow('model provider')
    await expect(seedAgents(await HostCaller.open('http://h/?token=t', fakeHost({ noRoles: true }).http))).rejects.toThrow('no role named Researcher')
  })

  it('names the refusal of an action and the missing session cookie', async () => {
    const caller = await HostCaller.open('http://h/?token=t', fakeHost({ failAct: true }).http)
    await expect(seedAgents(caller)).rejects.toThrow('refused with refused: nope')
    await expect(HostCaller.open('http://h/?token=t', fakeHost({ cookie: false }).http)).rejects.toThrow('no session cookie')
    const failing = await HostCaller.open('http://h/?token=t', fakeHost().http)
    await expect(failing.call('broken', {})).rejects.toThrow('broken failed')
  })
})
