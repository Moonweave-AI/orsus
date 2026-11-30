/** The people demo seed refuses the default home and fills an isolated one through the real actions. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_CREDENTIALS, DEMO_ROLES, DEMO_SKILLS, DEMO_TEAMS, homeFromArgs, seed } from './seed-people-demo.ts'

let home: string | undefined
afterEach(async () => { if (home !== undefined) await rm(home, { recursive: true, force: true }); home = undefined })

describe('seed-people-demo', () => {
  it('requires an isolated home and refuses the default one', () => {
    expect(() => homeFromArgs([])).toThrow('--home')
    expect(() => homeFromArgs(['--home', ''])).toThrow('--home')
    expect(() => homeFromArgs(['--home', '/x/.dsh'], '/x/.dsh')).toThrow('default home')
    expect(homeFromArgs(['--home', '/x/demo'], '/x/.dsh')).toBe('/x/demo')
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
})
