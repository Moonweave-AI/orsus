/**
 * Gitea against a real local server. Runs only when `GITEA_URL` and `GITEA_TOKEN` are set
 * (the account needs one repository named `web`).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { gitea } from '../../src/apps/gitea.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const CreatedPull = z.object({ number: z.number() })
const CreatedLabel = z.object({ id: z.number(), name: z.string() })
const RepoDetail = z.object({ description: z.string().nullish() })

/** Direct test-setup call to the local Gitea server with a generous deadline for git operations. */
async function setupApi(method: string, path: string, body?: object): Promise<unknown> {
  const base = env('GITEA_URL').replace(/\/+$/u, '')
  const response = await fetch(`${base}/${path}`, {
    method,
    headers: {
      authorization: `token ${env('GITEA_TOKEN')}`,
      accept: 'application/json',
      ...body === undefined ? {} : { 'content-type': 'application/json' },
    },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Gitea setup ${method} ${path} failed with ${response.status}: ${text.slice(0, 200)}`)
  return text === '' ? null : JSON.parse(text)
}

describe.skipIf(env('GITEA_URL') === '' || env('GITEA_TOKEN') === '')('a real Gitea server', () => {
  const context = (token = env('GITEA_TOKEN'), maxItems = 50) =>
    appContext(gitea, { baseUrl: env('GITEA_URL'), values: { token }, maxItems })

  it('checks sign-in, covers every read and write, pagination, presentation, not-found, and polling', async () => {
    const { account, version } = await gitea.check(context())
    expect(account).not.toBe('')
    expect(version).toMatch(/^\d+\./u)
    await expect(gitea.check(context('0'.repeat(40)))).rejects.toMatchObject({ problem: 'signed-out' })

    const repository = `${account}/web`
    const owner = encodeURIComponent(account)
    const marker = `check-${Date.now()}`

    // Repository search by name and by description (requires includeDesc=true on Gitea).
    const found = await run(gitea, 'repositories.search', { query: 'web' }, context())
    expect(found.data).toEqual(expect.arrayContaining([expect.objectContaining({ repository })]))
    const repoRow = (found.data as readonly Record<string, unknown>[]).find(row => row['repository'] === repository)
    const defaultBranch = typeof repoRow?.['defaultBranch'] === 'string' && repoRow['defaultBranch'] !== '' ? repoRow['defaultBranch'] : 'main'

    const origRepo = RepoDetail.parse(await setupApi('GET', `api/v1/repos/${owner}/web`))
    try {
      await setupApi('PATCH', `api/v1/repos/${owner}/web`, { description: `desc-${marker}` })
      const byDesc = await run(gitea, 'repositories.search', { query: `desc-${marker}` }, context())
      expect(byDesc.data).toEqual(expect.arrayContaining([expect.objectContaining({ repository, description: `desc-${marker}` })]))
    } finally {
      await setupApi('PATCH', `api/v1/repos/${owner}/web`, { description: origRepo.description ?? '' })
    }

    const readme = await run(gitea, 'files.read', { repository, path: 'README.md' }, context())
    expect(readme.data).toMatchObject({ path: 'README.md' })

    // Automation polling: first poll returns empty with a cursor.
    const start = await gitea.events?.poll?.(context(), undefined)
    expect(start?.events).toEqual([])
    expect(start?.cursor).toBeTruthy()
    // Gitea stores whole seconds, so new items need to be at least one second younger than the cursor.
    await new Promise((resolve) => { setTimeout(resolve, 1_100) })

    const issueTitle = `Issue ${marker}`
    const createdIssue = await run(gitea, 'issues.create', { repository, title: issueTitle, body: `Body ${marker}` }, context())
    const issueNumber = (createdIssue.data as { number: number }).number
    expect(issueNumber).toBeGreaterThan(0)
    expect(createdIssue.url).toBeTruthy()

    const commented = await run(gitea, 'issues.comment', { repository, number: issueNumber, body: `Comment ${marker}` }, context())
    expect((commented.data as { comment: number }).comment).toBeGreaterThan(0)

    const readIssue = await run(gitea, 'issues.read', { repository, number: issueNumber }, context())
    expect(readIssue.data).toMatchObject({
      number: issueNumber,
      title: issueTitle,
      body: `Body ${marker}`,
      state: 'open',
      author: account,
      discussion: [{ author: account, body: `Comment ${marker}` }],
    })

    // Label filtering on issues.list.
    const labelName = `lbl-${marker}`
    const createdLabel = CreatedLabel.parse(await setupApi('POST', `api/v1/repos/${owner}/web/labels`, { name: labelName, color: '#0075ca' }))
    try {
      await setupApi('POST', `api/v1/repos/${owner}/web/issues/${issueNumber}/labels`, { labels: [createdLabel.id] })
      const byLabel = await run(gitea, 'issues.list', { repository, state: 'open', labels: [labelName] }, context())
      expect(byLabel.data).toEqual([
        expect.objectContaining({ number: issueNumber, labels: expect.arrayContaining([labelName]) as string[] }),
      ])
    } finally {
      await setupApi('DELETE', `api/v1/repos/${owner}/web/labels/${createdLabel.id}`)
    }

    // Create a branch, file (including space in path), and pull request on the test server.
    const branch = `branch-${marker}`
    const branchFile = `checks/read ${marker}.txt`
    const branchFileText = `line for ${marker}\n`
    const encodedPath = branchFile.split('/').map(encodeURIComponent).join('/')
    await setupApi('POST', `api/v1/repos/${owner}/web/contents/${encodedPath}`, {
      content: Buffer.from(branchFileText).toString('base64'),
      message: `Add ${branchFile}`,
      branch: defaultBranch,
      new_branch: branch,
    })
    const prTitle = `PR ${marker}`
    const createdPull = CreatedPull.parse(await setupApi('POST', `api/v1/repos/${owner}/web/pulls`, {
      title: prTitle, head: branch, base: defaultBranch, body: `PR body ${marker}`,
    }))
    const prNumber = createdPull.number

    const readBranchFile = await run(gitea, 'files.read', { repository, path: branchFile, ref: branch }, context())
    expect(readBranchFile.data).toMatchObject({ path: branchFile, text: branchFileText })
    // Reading a directory returns an array from Gitea and must report invalid input, not bad-answer.
    await expect(run(gitea, 'files.read', { repository, path: 'checks', ref: branch }, context()))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    // issues.list and issues.search keep issues and pull requests cleanly separated.
    const listedIssues = await run(gitea, 'issues.list', { repository, state: 'open', query: marker }, context())
    expect(listedIssues.data).toEqual(expect.arrayContaining([expect.objectContaining({ number: issueNumber, title: issueTitle })]))
    expect((listedIssues.data as object[] as readonly { number: number }[]).map(row => row.number)).not.toContain(prNumber)

    const searchedIssues = await run(gitea, 'issues.search', { type: 'issues', state: 'open', query: marker }, context())
    expect(searchedIssues.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ repository, number: issueNumber, title: issueTitle }),
    ]))
    expect((searchedIssues.data as object[] as readonly { number: number }[]).map(row => row.number)).not.toContain(prNumber)

    // Gitea adds new entries to its search index in the background.
    const searchedPulls = await vi.waitFor(async () => {
      const found = await run(gitea, 'issues.search', { type: 'pulls', state: 'open', query: marker }, context())
      expect(found.data).toEqual(expect.arrayContaining([expect.objectContaining({ repository, number: prNumber, title: prTitle })]))
      return found
    }, { timeout: 15_000, interval: 250 })
    expect((searchedPulls.data as object[] as readonly { number: number }[]).map(row => row.number)).not.toContain(issueNumber)

    const listedPulls = await run(gitea, 'pull-requests.list', { repository, state: 'open' }, context())
    expect(listedPulls.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: prNumber, title: prTitle, state: 'open', author: account, from: branch, into: defaultBranch }),
    ]))

    const readPull = await run(gitea, 'pull-requests.read', { repository, number: prNumber }, context())
    expect(readPull.data).toMatchObject({
      number: prNumber,
      title: prTitle,
      body: `PR body ${marker}`,
      from: branch,
      into: defaultBranch,
    })
    expect((readPull.data as { patch: string }).patch).toContain(`+line for ${marker}`)

    // Commenting on a pull request works through issues.comment.
    const prComment = await run(gitea, 'issues.comment', { repository, number: prNumber, body: `PR comment ${marker}` }, context())
    expect((prComment.data as { comment: number }).comment).toBeGreaterThan(0)

    // Automation polling: only the newly created issue and pull request, then nothing (even after commenting on an existing issue).
    const changes = await gitea.events?.poll?.(context(), start?.cursor)
    expect(changes?.events).toHaveLength(2)
    expect(changes?.events.map(event => [event.trigger, event.subject, event.actor])).toEqual(expect.arrayContaining([
      ['issue.opened', `${repository}#${issueNumber}`, account],
      ['pull-request.opened', `${repository}#${prNumber}`, account],
    ]))
    await new Promise((resolve) => { setTimeout(resolve, 1_100) })
    await run(gitea, 'issues.comment', { repository, number: issueNumber, body: `Follow-up ${marker}` }, context())
    const quiet = await gitea.events?.poll?.(context(), changes?.cursor)
    expect(quiet?.events).toEqual([])

    // Live views, result forms, and scope list of presentation.
    const presentation = gitea.presentation
    expect(presentation).toBeDefined()
    if (presentation !== undefined) {
      for (const view of presentation.views) {
        const out = await run(gitea, view.operation, view.input, context())
        expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        if (form !== undefined) {
          const row = (out.data as readonly unknown[])[0]
          for (const field of resultFields(form)) {
            expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      const readResults: Readonly<Record<string, unknown>> = {
        'repositories.search': found.data,
        'issues.search': searchedIssues.data,
        'issues.list': listedIssues.data,
        'issues.read': readIssue.data,
        'pull-requests.list': listedPulls.data,
        'pull-requests.read': readPull.data,
        'files.read': readme.data,
      }
      for (const [opId, form] of Object.entries(presentation.results)) {
        const data = readResults[opId]
        const row: unknown = Array.isArray(data) ? data[0] : data
        for (const field of resultFields(form)) {
          expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
        }
      }

      const { scope } = presentation
      expect(scope).toBeDefined()
      if (scope !== undefined) {
        const choices = await run(gitea, scope.operation, scope.input, context())
        expect(Array.isArray(choices.data) && choices.data.length > 0).toBe(true)
        const rows = choices.data as readonly unknown[]
        for (const row of rows) {
          expect(readField(row, scope.value)).toBeDefined()
          if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
        }
        expect(rows.map(row => readField(row, scope.value))).toContain(repository)
      }
    }

    // Issue state change and read-back (close then reopen).
    await expect(run(gitea, 'issues.set-state', { repository, number: issueNumber, state: 'closed' }, context()))
      .resolves.toMatchObject({ data: { number: issueNumber, state: 'closed' } })
    await expect(run(gitea, 'issues.read', { repository, number: issueNumber }, context()))
      .resolves.toMatchObject({ data: { number: issueNumber, state: 'closed' } })
    await expect(run(gitea, 'issues.set-state', { repository, number: issueNumber, state: 'open' }, context()))
      .resolves.toMatchObject({ data: { number: issueNumber, state: 'open' } })
    await expect(run(gitea, 'issues.read', { repository, number: issueNumber }, context()))
      .resolves.toMatchObject({ data: { number: issueNumber, state: 'open' } })

    // Not-found paths (including an issue number passed to pull-requests.read).
    await expect(run(gitea, 'issues.read', { repository, number: 99_999 }, context())).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(gitea, 'pull-requests.read', { repository, number: 99_999 }, context())).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(gitea, 'pull-requests.read', { repository, number: issueNumber }, context())).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(gitea, 'files.read', { repository, path: 'does-not-exist-anywhere.txt' }, context())).rejects.toMatchObject({ problem: 'not-found' })

    // Multi-page pagination (> 50 issues, crossing page 1 -> page 2) on both issues.list and issues.search.
    const existing = await run(gitea, 'issues.list', { repository, state: 'all' }, context(undefined, 200))
    const existingCount = (existing.data as readonly unknown[]).length
    const targetCount = 52
    for (let index = existingCount; index < targetCount; index++) {
      await run(gitea, 'issues.create', { repository, title: `Page item ${marker}-${index + 1}`, body: '' }, context())
    }

    const pagedList = await run(gitea, 'issues.list', { repository, state: 'all' }, context(undefined, 51))
    const pagedListRows = pagedList.data as object[] as readonly { number: number }[]
    expect(pagedListRows).toHaveLength(51)
    expect(pagedList.more).toBe(true)
    expect(new Set(pagedListRows.map(row => row.number)).size).toBe(51)

    const allIssues = await run(gitea, 'issues.list', { repository, state: 'all' }, context(undefined, 200))
    expect((allIssues.data as readonly unknown[]).length).toBeGreaterThanOrEqual(targetCount)
    expect(allIssues.more).toBe(false)

    const pagedSearch = await run(gitea, 'issues.search', { type: 'issues', state: 'all' }, context(undefined, 51))
    const pagedSearchRows = pagedSearch.data as object[] as readonly { number: number }[]
    expect(pagedSearchRows).toHaveLength(51)
    expect(pagedSearch.more).toBe(true)
    expect(new Set(pagedSearchRows.map(row => row.number)).size).toBe(51)
  })
})
