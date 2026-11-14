import { describe, expect, it } from 'vitest'
import {
  SignalsAttachFailed, SignalsClosed, SignalsError, SignalsInvalid, SignalsNotFound,
  SignalsNotPermitted, SignalsPayloadTooLarge,
} from '../src/errors.ts'
import { dedupeSchema, signalDomainSpec, signalSchema, storedScoreSchema, storyDomainSpec, storySchema } from '../src/schema.ts'
import { SignalId, StoryId } from '../src/types.ts'

const score = {
  relevance: 0,
  cosine: 0,
  credibility: 0.4,
  novelty: 1,
  credibilitySource: 'feed:alpha',
  matchedDescriptionIds: [] as string[],
  scoredAt: 0,
}

describe('stored schemas', () => {
  it('names the signal and story domains', () => {
    expect(signalDomainSpec.name).toBe('signal')
    expect(signalDomainSpec.version).toBe(1)
    expect(storyDomainSpec.name).toBe('signal_story')
    expect(storyDomainSpec.version).toBe(1)
  })

  it('omits absent or undefined URLs and preserves validated URLs', () => {
    const record = {
      id: 'sig-1', source: 'feed:alpha', title: 'Title', body: 'Body', publishedAt: 1,
      trust: 'internal', dedupeKey: 'feed:alpha:1', entities: [], embedding: [1], receivedAt: 2,
    }
    expect(signalSchema.parse(record)).not.toHaveProperty('url')
    expect(signalSchema.parse({ ...record, url: undefined })).not.toHaveProperty('url')
    expect(signalSchema.parse({ ...record, url: 'https://example.com' }).url).toBe('https://example.com')
    expect(signalSchema.safeParse({ ...record, url: '' }).success).toBe(false)
    expect(signalSchema.safeParse({ ...record, url: 'x'.repeat(8001) }).success).toBe(false)
  })

  it('accepts a story whose times are ordered and rejects a reversed span', () => {
    const story = {
      id: 'story-1',
      title: 'Title',
      signals: ['sig-1'],
      firstSeen: 1,
      lastSeen: 2,
      anchorEntities: ['acme'],
      entities: ['acme'],
      embedding: [1],
      embeddingCount: 1,
      overflow: 0,
      trust: 'untrusted' as const,
      sources: ['feed:alpha'],
      score,
      routedDuties: ['ada\u001fduty'],
    }
    expect(storySchema.safeParse(story).success).toBe(true)
    expect(storySchema.safeParse({ ...story, firstSeen: 3 }).success).toBe(false)
    expect(signalSchema.safeParse({
      id: 'sig-1',
      source: 'feed:alpha',
      title: 'Title',
      body: 'Body',
      publishedAt: 1,
      trust: 'internal',
      dedupeKey: 'feed:alpha:1',
      entities: ['acme'],
      embedding: [1],
      receivedAt: 2,
    }).success).toBe(true)
    expect(signalSchema.safeParse({
      id: 'sig-1', source: 'feed:alpha', title: '', body: '', publishedAt: 0,
      trust: 'nope', dedupeKey: 'k', entities: [], embedding: [1], receivedAt: 0,
    }).success).toBe(false)
    expect(dedupeSchema.safeParse({ signalId: 'sig-1' }).success).toBe(true)
    expect(storedScoreSchema.safeParse(score).success).toBe(true)
    expect(storedScoreSchema.safeParse({ ...score, relevance: 2 }).success).toBe(false)
  })
})

describe('typed errors', () => {
  it('exposes a stable code and the class name', () => {
    const closed = new SignalsClosed()
    expect(closed).toBeInstanceOf(SignalsError)
    expect(closed.name).toBe('SignalsClosed')
    expect(closed.code).toBe('closed')
    const invalid = new SignalsInvalid('nope')
    expect(invalid.code).toBe('invalid')
    expect(invalid.reason).toBe('nope')
    const large = new SignalsPayloadTooLarge(10, 4)
    expect(large.code).toBe('payload-too-large')
    expect(large.chars).toBe(10)
    expect(large.limit).toBe(4)
    const denied = new SignalsNotPermitted('acct', 'conv')
    expect(denied.code).toBe('not-permitted')
    expect(denied.accountId).toBe('acct')
    const missing = new SignalsNotFound(StoryId('story-1'))
    expect(missing.code).toBe('not-found')
    expect(missing.id).toBe(StoryId('story-1'))
    const cause = new Error('disk')
    const failed = new SignalsAttachFailed(SignalId('sig-1'), 'disk', cause)
    expect(failed.code).toBe('attach-failed')
    expect(failed.cause).toBe(cause)
    expect(failed.signalId).toBe(SignalId('sig-1'))
    const bare = new SignalsAttachFailed(SignalId('sig-2'), 'story write failed')
    expect(bare.cause).toBeUndefined()
    expect(bare.message).toContain('story write failed')
  })
})
