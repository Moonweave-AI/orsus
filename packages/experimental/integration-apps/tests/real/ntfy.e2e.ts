/**
 * ntfy against a real local server. Runs only when `NTFY_URL` and `NTFY_TOKEN` are set.
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ntfy } from '../../src/apps/ntfy.ts'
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

const RawEvent = z.object({
  id: z.string(),
  event: z.string(),
  topic: z.string(),
  sequence_id: z.string().nullish(),
})

/** Read raw NDJSON events from a topic to confirm append-only clear and delete records. */
async function rawTopicEvents(context: ReturnType<typeof appContext>, topic: string): Promise<readonly z.infer<typeof RawEvent>[]> {
  const response = await context.http.send({
    path: '{topic}/json',
    params: { topic },
    query: { poll: 1, since: 'all' },
    headers: { accept: 'application/x-ndjson' },
  })
  return response.text()
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .map(line => RawEvent.parse(JSON.parse(line)))
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

describe.skipIf(env('NTFY_URL') === '' || env('NTFY_TOKEN') === '')('a real ntfy server', () => {
  const baseUrl = env('NTFY_URL')
  const context = (token = env('NTFY_TOKEN'), maxItems = 50) =>
    appContext(ntfy, { baseUrl, values: { token }, maxItems })
  const anonContext = () => appContext(ntfy, { baseUrl, method: 'none' })
  const basicContext = (user: string, password: string) =>
    appContext(ntfy, { baseUrl, method: 'password', values: { user, password } })

  it('checks sign-in, covers every read and write, maxItems slicing, presentation, and error paths', async () => {
    // Sign-in accepted (token) and refused (invalid token and invalid basic credentials).
    const { account } = await ntfy.check(context())
    expect(account).not.toBe('')
    expect(account).not.toBe('*')
    await expect(ntfy.check(context(`tk_${'0'.repeat(29)}`))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(ntfy.check(basicContext('nobody', 'wrong-password'))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })

    // Anonymous check falls back to server host (ntfy reports username "*" for anonymous), and topic access is denied on deny-all servers.
    const host = new URL(baseUrl).host
    await expect(ntfy.check(anonContext())).resolves.toEqual({ account: host })
    await expect(run(ntfy, 'account.read', {}, anonContext())).resolves.toMatchObject({
      data: { username: 'anonymous', role: 'anonymous' },
    })

    const stamp = Date.now()
    const topicA = `orsus_a_${stamp}`
    const topicB = `orsus_b_${stamp}`
    const topicPaged = `orsus_page_${stamp}`
    await expect(run(ntfy, 'messages.poll', { topic: topicA }, anonContext())).rejects.toMatchObject({ problem: 'forbidden', status: 403 })

    // Read operations: messages.poll on an empty topic (server.health and account.read are verified via presentation.views below).
    const emptyPoll = await run(ntfy, 'messages.poll', { topic: topicA }, context())
    expect(emptyPoll).toEqual({ data: [], more: false })

    // messages.publish (full options) + read back via messages.poll.
    const seqDelivered = `seq-deliv-${stamp}`
    const published = await run(ntfy, 'messages.publish', {
      topic: topicA,
      title: `Deploy ${stamp}`,
      message: `Release ${stamp} finished`,
      priority: 4,
      tags: ['rocket', 'white_check_mark'],
      click: 'https://example.com/deploys',
      sequenceId: seqDelivered,
    }, context())
    expect(published.preview).toBe([
      `Send notification to topic "${topicA}"`,
      `Title: Deploy ${stamp}`,
      'Priority: 4',
      'Tags: rocket, white_check_mark',
      'Click: https://example.com/deploys',
      `Sequence: ${seqDelivered}`,
      '',
      `Release ${stamp} finished`,
    ].join('\n'))
    const pubRow = published.data as {
      id: string
      topic: string
      title: string
      message: string
      priority: number
      tags: string[]
      click: string
      sequenceId: string
    }
    expect(pubRow).toMatchObject({
      topic: topicA,
      title: `Deploy ${stamp}`,
      message: `Release ${stamp} finished`,
      priority: 4,
      tags: ['rocket', 'white_check_mark'],
      click: 'https://example.com/deploys',
      sequenceId: seqDelivered,
    })

    const polledA = await run(ntfy, 'messages.poll', { topic: topicA, since: 'all' }, context())
    expect(polledA.more).toBe(false)
    expect(polledA.data).toEqual([expect.objectContaining({
      id: pubRow.id,
      topic: topicA,
      title: `Deploy ${stamp}`,
      message: `Release ${stamp} finished`,
      priority: 4,
      tags: ['rocket', 'white_check_mark'],
      click: 'https://example.com/deploys',
      sequenceId: seqDelivered,
    })])

    // Minimal publish on a second topic + comma-separated multi-topic poll.
    const minimal = await run(ntfy, 'messages.publish', { topic: topicB, message: `Ping ${stamp}` }, context())
    const minRow = minimal.data as { id: string; topic: string; title: string; priority: number; tags: string[] }
    expect(minRow).toMatchObject({ topic: topicB, title: '', priority: 3, tags: [] })

    const multiPolled = await run(ntfy, 'messages.poll', { topic: `${topicA},${topicB}`, since: 'all' }, context())
    expect(multiPolled.more).toBe(false)
    expect(multiPolled.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: pubRow.id, topic: topicA }),
      expect.objectContaining({ id: minRow.id, topic: topicB, title: '', priority: 3, tags: [] }),
    ]))

    // messages.clear and messages.delete on a delivered notification, read back from the append-only topic cache.
    const cleared = await run(ntfy, 'messages.clear', { topic: topicA, sequenceId: seqDelivered }, context())
    expect(cleared.preview).toBe(`Clear notification ${seqDelivered} on topic "${topicA}"`)
    const clearRow = cleared.data as { id: string; topic: string; event: string; sequenceId: string }
    expect(clearRow).toMatchObject({ topic: topicA, event: 'message_clear', sequenceId: seqDelivered })

    const deletedDelivered = await run(ntfy, 'messages.delete', { topic: topicA, sequenceId: seqDelivered }, context())
    expect(deletedDelivered.preview).toBe(`Delete notification ${seqDelivered} on topic "${topicA}"`)
    const delRow = deletedDelivered.data as { id: string; topic: string; event: string; sequenceId: string }
    expect(delRow).toMatchObject({ topic: topicA, event: 'message_delete', sequenceId: seqDelivered })

    const topicEvents = await rawTopicEvents(context(), topicA)
    expect(topicEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: clearRow.id, event: 'message_clear', topic: topicA, sequence_id: seqDelivered }),
      expect.objectContaining({ id: delRow.id, event: 'message_delete', topic: topicA, sequence_id: seqDelivered }),
    ]))

    // Scheduled notification lifecycle: publish with delay, hide from default poll, show with scheduled: true,
    // then cancel via messages.delete and confirm removal.
    const seqSched = `seq-sched-${stamp}`
    const schedMsg = await run(ntfy, 'messages.publish', {
      topic: topicA,
      message: `Scheduled ${stamp}`,
      delay: '30m',
      sequenceId: seqSched,
    }, context())
    const schedId = (schedMsg.data as { id: string }).id

    const withoutSched = await run(ntfy, 'messages.poll', { topic: topicA, since: 'all', scheduled: false }, context())
    expect((withoutSched.data as object[] as readonly { id: string }[]).map(row => row.id)).not.toContain(schedId)

    const withSched = await run(ntfy, 'messages.poll', { topic: topicA, since: 'all', scheduled: true }, context())
    expect(withSched.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: schedId, message: `Scheduled ${stamp}`, sequenceId: seqSched }),
    ]))

    const canceled = await run(ntfy, 'messages.delete', { topic: topicA, sequenceId: seqSched }, context())
    expect(canceled.data).toMatchObject({ topic: topicA, event: 'message_delete', sequenceId: seqSched })

    const afterCancel = await run(ntfy, 'messages.poll', { topic: topicA, since: 'all', scheduled: true }, context())
    expect((afterCancel.data as object[] as readonly { id: string }[]).map(row => row.id)).not.toContain(schedId)

    // maxItems slicing (more: true / more: false) and since replay across distinct whole-second timestamps.
    const p1 = (await run(ntfy, 'messages.publish', { topic: topicPaged, message: 'Slice 1' }, context())).data as { id: string }
    await sleep(1_100)
    const p2 = (await run(ntfy, 'messages.publish', { topic: topicPaged, message: 'Slice 2' }, context())).data as { id: string }
    await sleep(1_100)
    const p3 = (await run(ntfy, 'messages.publish', { topic: topicPaged, message: 'Slice 3' }, context())).data as { id: string }

    const firstSlice = await run(ntfy, 'messages.poll', { topic: topicPaged, since: 'all' }, context(undefined, 2))
    expect(firstSlice.more).toBe(true)
    expect((firstSlice.data as object[] as readonly { id: string }[]).map(row => row.id)).toEqual([p2.id, p3.id])

    const nextSlice = await run(ntfy, 'messages.poll', { topic: topicPaged, since: p1.id }, context(undefined, 1))
    expect(nextSlice.more).toBe(true)
    expect((nextSlice.data as object[] as readonly { id: string }[]).map(row => row.id)).toEqual([p3.id])

    const allSlices = await run(ntfy, 'messages.poll', { topic: topicPaged, since: 'all' }, context(undefined, 50))
    expect(allSlices.more).toBe(false)
    expect((allSlices.data as object[] as readonly { id: string }[]).map(row => row.id)).toEqual([p1.id, p2.id, p3.id])

    const latestOnly = await run(ntfy, 'messages.poll', { topic: topicPaged, since: 'latest' }, context())
    expect(latestOnly.more).toBe(false)
    expect((latestOnly.data as object[] as readonly { id: string }[]).map(row => row.id)).toEqual([p3.id])

    const afterLast = await run(ntfy, 'messages.poll', { topic: topicPaged, since: p3.id }, context())
    expect(afterLast).toEqual({ data: [], more: false })

    // Not-found and server-rejected error paths.
    await expect(run(ntfy, 'messages.poll', { topic: 'docs' }, context())).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(ntfy, 'messages.poll', { topic: 'v1' }, context())).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(ntfy, 'messages.poll', { topic: topicA, since: 'not-a-valid-since' }, context())).rejects.toMatchObject({
      problem: 'rejected',
      status: 400,
    })

    // Presentation live views and result forms against real server data (ntfy has no topic-listing scope or automation events).
    const { presentation } = ntfy
    expect(presentation).toBeDefined()
    expect(ntfy.events).toBeUndefined()
    if (presentation !== undefined) {
      expect(presentation.scope).toBeUndefined()
      const liveOutputs: Record<string, unknown> = {}
      for (const view of presentation.views) {
        const out = await run(ntfy, view.operation, view.input, context())
        liveOutputs[view.operation] = out.data
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        if (form !== undefined) {
          const row = Array.isArray(out.data) ? out.data[0] : out.data
          for (const field of resultFields(form)) {
            expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      // Check messages.poll result form on both full and minimal real rows.
      const pollForm = presentation.results['messages.poll']
      expect(pollForm).toBeDefined()
      if (pollForm !== undefined) {
        for (const row of multiPolled.data as readonly unknown[]) {
          for (const field of resultFields(pollForm)) {
            expect(readField(row, field), `messages.poll missing ${field}`).toBeDefined()
          }
        }
      }
      expect(Object.keys(presentation.results).toSorted()).toEqual(['account.read', 'messages.poll', 'server.health'])
      expect(liveOutputs['server.health']).toMatchObject({ healthy: true, role: 'active' })
      expect(liveOutputs['account.read']).toMatchObject({ username: account })
      expect(typeof (liveOutputs['account.read'] as { messagesLimit: unknown }).messagesLimit).toBe('number')
      expect(typeof (liveOutputs['account.read'] as { messagesUsed: unknown }).messagesUsed).toBe('number')
      expect(typeof (liveOutputs['account.read'] as { messagesRemaining: unknown }).messagesRemaining).toBe('number')
    }
  })
})
