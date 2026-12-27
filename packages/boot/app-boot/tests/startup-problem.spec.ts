/** Start failures a person can act on: found in the failure chain and worded in both languages. */
import { once } from 'node:events'
import { createServer } from 'node:net'
import { describe, expect, it } from 'vitest'
import { describeStartupProblem, parseStartupProblem, StartupError, startupProblemOf, type StartupProblem } from '../src/index.ts'

const databasePath = '/home/person/.orsus/storages/orsus.sqlite'
const inUse: StartupProblem = {
  kind: 'data-folder-in-use',
  databasePath,
  owner: { program: 'web', pid: 4321, since: '2026-12-27T03:00:00.000Z', address: 'http://127.0.0.1:3080' },
}

function failed(...reasons: unknown[]): StartupError {
  return new StartupError('orsus: startup failed', reasons.map((error, index) => ({
    id: `entry-${index}`, module: './entry.mjs', required: true, fiberState: 3, outcome: { kind: 'failed', error },
  })))
}

describe('startupProblemOf', () => {
  it('finds a plugin problem through the activation failures and prefers it over a taken port', async () => {
    const holder = createServer()
    holder.listen(0, '127.0.0.1')
    await once(holder, 'listening')
    const { port } = holder.address() as { port: number }
    const second = createServer()
    second.listen(port, '127.0.0.1')
    const [listenError] = await once(second, 'error') as [Error]
    holder.close()

    expect(startupProblemOf(failed(listenError))).toEqual({ kind: 'port-in-use', address: '127.0.0.1', port })
    expect(startupProblemOf(failed(listenError, Object.assign(new Error('in use'), { startupProblem: inUse })))).toEqual(inUse)
  })

  it('names nothing for other failures and for incomplete facts', () => {
    const cyclic = new Error('plain')
    cyclic.cause = cyclic
    expect(startupProblemOf(failed(cyclic))).toBeUndefined()
    expect(parseStartupProblem({ kind: 'database-busy', databasePath })).toBeUndefined()
    expect(parseStartupProblem({ kind: 'data-folder-in-use' })).toBeUndefined()
  })
})

describe('describeStartupProblem', () => {
  it.each(['en', 'zh'] as const)('names the holder, what to do, and the leftover process in %s', (locale) => {
    const text = describeStartupProblem(inUse, locale)
    expect(text).toContain('4321')
    expect(text).toContain('orsus web')
    expect(text).toContain('http://127.0.0.1:3080')
    expect(text).toContain('kill 4321')
    expect(text).toContain(databasePath)
    expect(/\p{Script=Han}/u.test(text)).toBe(locale === 'zh')
  })

  it.each(['en', 'zh'] as const)('words a restore as a file in a terminal and as a button in a dialog in %s', (locale) => {
    const damaged: StartupProblem = {
      kind: 'database-damaged', databasePath,
      backup: { path: `${databasePath}.backups/copy.sqlite`, createdAt: '2026-12-26T00:00:00.000Z' },
    }
    expect(describeStartupProblem(damaged, locale)).toContain(`${databasePath}.restore-request`)
    expect(describeStartupProblem(damaged, locale, 'dialog')).not.toContain('restore-request')
    expect(describeStartupProblem({ kind: 'database-damaged', databasePath }, locale)).toContain(databasePath)
  })

  it.each(['en', 'zh'] as const)('states the waited time and the taken port in %s', (locale) => {
    expect(describeStartupProblem({ kind: 'database-busy', databasePath, waitedMs: 5_000 }, locale)).toContain('5')
    expect(describeStartupProblem({ kind: 'port-in-use', address: '127.0.0.1', port: 3080 }, locale)).toContain('--port 0')
  })
})
