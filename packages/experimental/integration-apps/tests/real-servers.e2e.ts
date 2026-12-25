/**
 * The same definitions against real servers on this machine. A block runs only when its address and token are set:
 * `ORSUS_CHECK_FORGEJO_URL` and `ORSUS_CHECK_FORGEJO_TOKEN` (the account needs one repository named `web`),
 * `ORSUS_CHECK_VIKUNJA_URL` and `ORSUS_CHECK_VIKUNJA_TOKEN`.
 */

import { describe, expect, it } from 'vitest'
import { forgejo } from '../src/apps/forgejo.ts'
import { vikunja } from '../src/apps/vikunja.ts'
import { appContext, run } from './support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

describe.skipIf(env('ORSUS_CHECK_FORGEJO_URL') === '')('a real Forgejo server', () => {
  const context = (token = env('ORSUS_CHECK_FORGEJO_TOKEN')) => appContext(forgejo, { baseUrl: env('ORSUS_CHECK_FORGEJO_URL'), values: { token } })

  it('accepts the token, refuses another one, and works with issues, files, and pull requests', async () => {
    const { account, version } = await forgejo.check(context())
    expect(account).not.toBe('')
    expect(version).toMatch(/^\d+\./u)
    await expect(forgejo.check(context('0'.repeat(40)))).rejects.toMatchObject({ problem: 'signed-out' })

    const repository = `${account}/web`
    const found = await run(forgejo, 'repositories.search', { query: 'web' }, context())
    expect(found.data).toEqual(expect.arrayContaining([expect.objectContaining({ repository })]))

    const start = await forgejo.events?.poll?.(context(), undefined)
    // Forgejo stores whole seconds, so the new issue needs to be at least one second younger than the cursor.
    await new Promise((resolve) => { setTimeout(resolve, 1_100) })
    const title = `Check ${start?.cursor ?? ''}`
    const created = await run(forgejo, 'issues.create', { repository, title, body: 'Created by the check' }, context())
    const { number } = created.data as { number: number }
    await run(forgejo, 'issues.comment', { repository, number, body: 'A comment' }, context())
    await expect(run(forgejo, 'issues.read', { repository, number }, context())).resolves.toMatchObject({
      data: { title, state: 'open', author: account, discussion: [{ author: account, body: 'A comment' }] },
    })
    const listed = await run(forgejo, 'issues.list', { repository, state: 'open' }, context())
    expect(listed.data).toEqual(expect.arrayContaining([expect.objectContaining({ number, title })]))

    const changes = await forgejo.events?.poll?.(context(), start?.cursor)
    expect(changes?.events.map(event => [event.trigger, event.subject, event.actor])).toEqual([['issue.opened', `${repository}#${number}`, account]])
    const quiet = await forgejo.events?.poll?.(context(), changes?.cursor)
    expect(quiet?.events).toEqual([])

    await expect(run(forgejo, 'issues.set-state', { repository, number, state: 'closed' }, context())).resolves.toMatchObject({ data: { state: 'closed' } })
    await expect(run(forgejo, 'files.read', { repository, path: 'README.md' }, context())).resolves.toMatchObject({ data: { path: 'README.md' } })
    await expect(run(forgejo, 'pull-requests.list', { repository }, context())).resolves.toMatchObject({ data: [], more: false })
    await expect(run(forgejo, 'issues.read', { repository, number: 99_999 }, context())).rejects.toMatchObject({ problem: 'not-found' })
  })
})

describe.skipIf(env('ORSUS_CHECK_VIKUNJA_URL') === '')('a real Vikunja server', () => {
  const context = (token = env('ORSUS_CHECK_VIKUNJA_TOKEN')) => appContext(vikunja, { baseUrl: env('ORSUS_CHECK_VIKUNJA_URL'), values: { token } })

  it('accepts the token, refuses another one, and works with projects, tasks, and labels', async () => {
    const { account } = await vikunja.check(context())
    expect(account).not.toBe('')
    await expect(vikunja.check(context(`tk_${'0'.repeat(40)}`))).rejects.toMatchObject({ problem: 'signed-out' })

    const start = await vikunja.events?.poll?.(context(), undefined)
    await new Promise((resolve) => { setTimeout(resolve, 1_100) })
    const title = `Check ${start?.cursor ?? ''}`
    const project = await run(vikunja, 'projects.create', { title }, context())
    const { id: projectId } = project.data as { id: number }
    const projects = await run(vikunja, 'projects.list', {}, context())
    expect(projects.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: projectId, title })]))

    const created = await run(vikunja, 'tasks.create', { projectId, title, dueDate: '2027-01-08T16:00:00Z', priority: 3 }, context())
    const { id: taskId } = created.data as { id: number }
    await expect(run(vikunja, 'tasks.read', { taskId }, context())).resolves.toMatchObject({ data: { title, done: false, priority: 3, projectId } })
    const listed = await run(vikunja, 'tasks.list', { projectId }, context())
    expect(listed.data).toEqual([expect.objectContaining({ id: taskId, title })])
    const open = await run(vikunja, 'tasks.list', { filter: 'done = false' }, context())
    expect(open.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: taskId })]))

    const changes = await vikunja.events?.poll?.(context(), start?.cursor)
    expect(changes?.events.map(event => [event.trigger, event.subject, event.actor])).toEqual([['task.created', `#${taskId}`, account]])
    const quiet = await vikunja.events?.poll?.(context(), changes?.cursor)
    expect(quiet?.events).toEqual([])

    await expect(run(vikunja, 'tasks.update', { taskId, done: true }, context())).resolves.toMatchObject({ data: { done: true, title, priority: 3 } })
    await expect(run(vikunja, 'labels.list', {}, context())).resolves.toMatchObject({ more: false })
    await run(vikunja, 'tasks.delete', { taskId }, context())
    await expect(run(vikunja, 'tasks.read', { taskId }, context())).rejects.toMatchObject({ problem: 'not-found' })
  })
})
