/** Misskey's signed-in Explore poll recommendations through its normal browser session. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor } from '../../feed-descriptor.ts'

const MISSKEY = 'https://misskey.io'
const NOTE_ID = /^[a-z0-9]{1,32}$/i

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

async function accountRead(page: Pick<IPage, 'evaluate'>, operation: 'actor' | 'recommendation'): Promise<unknown> {
  return page.evaluate(async ({ origin, operation }) => {
    if (location.origin !== origin) throw new Error('Unexpected Misskey document')
    let raw: string | null
    let account: unknown
    try {
      raw = localStorage.getItem('account')
      if (!raw) return null
      account = JSON.parse(raw)
    } catch (_storageError) {
      // Blocked storage or malformed Misskey session JSON resolves to signed-out state.
      return null
    }
    if (!account || typeof account !== 'object' || !('id' in account) || !('token' in account)
      || typeof account.id !== 'string' || !/^[a-z0-9]{1,32}$/i.test(account.id)
      || typeof account.token !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(account.token)) return null
    const actor = operation === 'actor'
    const response = await fetch(actor ? '/api/i' : '/api/notes/polls/recommendation', {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ i: account.token, ...(!actor && { limit: 20, offset: 0, excludeChannels: true }) }),
    })
    if (response.status === 401 || response.status === 403) return null
    if (!response.ok) throw new Error('Misskey recommendation read unavailable')
    const payload: unknown = await response.json()
    if (!actor) return payload
    if (!payload || typeof payload !== 'object' || !('id' in payload) || payload.id !== account.id) {
      throw new Error('Misskey current account does not match')
    }
    return account.id
  }, { origin: MISSKEY, operation })
}

const actor: FeedPageActor = {
  url: `${MISSKEY}/explore`,
  async verifyActor(page) {
    const identity = await accountRead(page, 'actor')
    if (identity !== null && typeof identity !== 'string') throw new Error('Invalid Misskey actor')
    return identity
  },
}

function recommendedPolls(value: unknown, owner: string) {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Invalid Misskey recommended polls')
  const seen = new Set<string>()
  return value.flatMap((entry) => {
    const note = record(entry)
    const poll = record(note.poll)
    if (typeof note.id !== 'string' || !NOTE_ID.test(note.id) || typeof note.userId !== 'string'
      || !NOTE_ID.test(note.userId) || note.userId === owner || note.visibility !== 'public'
      || note.isHidden === true || note.deletedAt || note.channelId || note.renoteId
      || typeof poll.multiple !== 'boolean' || !Array.isArray(poll.choices) || poll.choices.length < 2) {
      throw new Error('Invalid Misskey recommended poll note')
    }
    const choices = poll.choices.map((value) => {
      const choice = record(value)
      if (typeof choice.text !== 'string' || !choice.text.trim() || typeof choice.isVoted !== 'boolean'
        || choice.isVoted || typeof choice.votes !== 'number' || !Number.isSafeInteger(choice.votes) || choice.votes < 0) {
        throw new Error('Invalid Misskey recommended poll choices')
      }
      return `${choice.text} (${choice.votes})`
    })
    if (note.cw || seen.has(note.id)) return []
    if (note.text !== null && typeof note.text !== 'string') throw new Error('Invalid Misskey recommended poll text')
    if (typeof note.createdAt !== 'string' || !Number.isFinite(Date.parse(note.createdAt))) {
      throw new Error('Invalid Misskey recommended poll date')
    }
    seen.add(note.id)
    const text = [note.text?.trim(), ...choices].filter(Boolean).join('\n')
    return [{
      id: note.id, title: note.text?.trim().split(/\r?\n/, 1)[0]?.slice(0, 250) || choices.join(' / ').slice(0, 250),
      url: `${MISSKEY}/notes/${note.id}`, publishedAt: note.createdAt, content: text,
    }]
  })
}

/** First native recommendation page: public local polls the verified owner has not voted on, excluding channels. */
export const misskeyRecommendationFeed = defineFeedSource('Misskey', MISSKEY, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: actor.url, authPage: actor,
    networkOrigins: [MISSKEY], maxRequests: 3,
    fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt', content: 'content', contentFormat: 'text' },
    async read({ page, actor: expected }) {
      if (!page) throw new FeedAuthRequiredError()
      const owner = await actor.verifyActor(page)
      if (!owner || expected !== undefined && owner !== expected) throw new FeedAuthRequiredError()
      const payload = await accountRead(page, 'recommendation')
      if (payload === null) throw new FeedAuthRequiredError()
      const rows = recommendedPolls(payload, owner)
      if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
      return rows
    },
  },
})
