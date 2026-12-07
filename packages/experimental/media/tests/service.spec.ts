import { describe, expect, it, vi } from 'vitest'
import { AttachmentId, type ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import {
  MEDIA_LEDGER_TURN_BASE, MediaError, MediaJobId, MediaService, validateProvider,
  type MediaModel, type MediaProvider, type ProviderGenerateRequest,
} from '../src/index.ts'
import { REPLAY_MODELS, createReplayProvider, solidPng, Config as ReplayConfig } from '../src/replay.ts'
import { RESIDENT, fakeBudget, mountMedia, sessionOf, type MountedMedia } from './support.ts'

const live = () => ({ signal: new AbortController().signal })
const imageModel = REPLAY_MODELS[0] as MediaModel
const speechModel = REPLAY_MODELS[1] as MediaModel
const replayBase = (id = 'replay') => createReplayProvider(ReplayConfig({ id }))

async function failure(run: () => Promise<unknown>): Promise<MediaError> {
  try { await run() } catch (error) {
    if (error instanceof MediaError) return error
    throw error
  }
  throw new Error('expected a failure')
}

function seedImage(mounted: MountedMedia): Promise<ImageAttachmentRef> {
  return mounted.attachments.saveImage({ data: solidPng(4, 4, [9, 9, 9]), mediaType: 'image/png' })
}

/** Mount with the replay provider replaced by one whose methods are overridden. */
async function mountWith(overrides: Partial<MediaProvider>, options: Parameters<typeof mountMedia>[0] = {}): Promise<MountedMedia> {
  const mounted = await mountMedia({ ...options, noProvider: true })
  mounted.media.registerProvider({ ...replayBase(), ...overrides })
  return mounted
}

describe('provider registration', () => {
  it('rejects unusable declarations at registration', () => {
    const base: MediaProvider = replayBase()
    const bad = (provider: MediaProvider, text: string) => {
      expect(() => { validateProvider(provider) }).toThrow(text)
    }
    bad({ ...base, id: ' ' }, 'id must not be empty')
    bad({ ...base, models: [] }, 'declares no models')
    bad({ ...base, models: [imageModel, imageModel] }, 'empty or repeated')
    bad({ ...base, models: [{ ...imageModel, operations: [] }] }, 'serves no operation')
    bad({ ...base, models: [{ ...imageModel, maxReferences: -1 }] }, 'invalid maxReferences')
    bad({ id: 'p', models: [imageModel] }, 'no such method')
    bad({ ...base, models: [{ ...imageModel, prices: {} }] }, 'no valid price for generateImage')
    bad({ ...base, models: [{ ...imageModel, prices: { ...imageModel.prices, generateImage: { unit: 'image', micros: 1.5 } } }] }, 'no valid price')
    bad({ ...base, models: [{ ...imageModel, sizes: ['big'] }] }, 'WIDTHxHEIGHT')
    bad({ ...base, models: [{ ...imageModel, sizes: [] }] }, 'WIDTHxHEIGHT')
    bad({ ...base, models: [{ ...imageModel, formats: ['wav'] }] }, 'image media-type formats')
    bad({ ...base, models: [{ ...imageModel, operations: ['editImage'], formats: [] }] }, 'image media-type formats')
    bad({ ...base, models: [{ ...imageModel, operations: ['upscale'], factors: [1] }] }, 'integer factors')
    bad({ ...base, models: [{ ...imageModel, operations: ['upscale'], factors: [2], formats: ['audio/wav'] }] }, 'image media-type formats')
    bad({ ...base, models: [{ ...speechModel, voices: [] }] }, 'needs voices and formats')
    expect(() => { validateProvider(base) }).not.toThrow()
  })

  it('refuses a repeated id and unregisters through the disposer', async () => {
    const mounted = await mountMedia()
    expect(() => mounted.media.registerProvider(replayBase())).toThrow('already registered')
    const dispose = mounted.media.registerProvider(replayBase('second'))
    dispose()
    dispose()
    expect(() => mounted.media.registerProvider(replayBase('second'))).not.toThrow()
  })

  it('reports a configured provider that never registered', async () => {
    const mounted = await mountMedia({ noProvider: true })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'x' }, live()))
    expect(error.code).toBe('MEDIA_PROVIDER_NOT_CONFIGURED')
    expect(() => mounted.media.resolve({ operation: 'generateImage', request: { prompt: 'x' } })).toThrow('not registered')
  })
})

describe('generateImage', () => {
  it('saves every image as an attachment and records the job', async () => {
    const mounted = await mountMedia()
    const result = await mounted.media.generateImage({ prompt: 'a fox', count: 2 }, live())
    expect(result.images).toHaveLength(2)
    expect([result.units, result.costMicros, result.provider, result.model]).toEqual([2, 80_000, 'replay', 'replay-image-1'])
    for (const image of result.images) {
      expect(mounted.attachments.images.get(image.attachment.attachmentId)?.ref).toEqual(image.attachment)
      expect(image.c2pa).toBeUndefined()
    }
    expect(mounted.attachments.files.size).toBe(0)
    expect(mounted.media.job(result.jobId)).toMatchObject({
      status: 'succeeded', operation: 'generateImage', units: 2, costMicros: 80_000, at: mounted.clockMs, files: [],
    })
    expect(mounted.media.job(MediaJobId('missing'))).toBeUndefined()
  })

  it('keeps the C2PA manifest verbatim as a file when the provider supplies one', async () => {
    const mounted = await mountMedia({ replay: { c2pa: true } })
    const result = await mounted.media.generateImage({ prompt: 'a fox' }, live())
    const c2pa = result.images[0]?.c2pa
    expect(c2pa?.name).toBe('image-1.c2pa')
    const stored = mounted.attachments.files.get(c2pa?.attachmentId ?? '')
    expect(Buffer.from(stored?.data ?? []).toString('ascii')).toMatch(/^replay-c2pa:/)
    expect(mounted.media.job(result.jobId)?.files).toEqual([c2pa])
  })

  it('reads reference images from the attachment store for the provider', async () => {
    const seen: ProviderGenerateRequest[] = []
    const base = replayBase()
    const mounted = await mountWith({
      generateImage: (request, signal) => { seen.push(request); return base.generateImage(request, signal) },
    })
    const reference = await seedImage(mounted)
    await mounted.media.generateImage({ prompt: 'p', references: [reference], style: 'ink' }, live())
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ model: 'replay-image-1', style: 'ink', count: 1, size: '64x64' })
    expect(seen[0]?.references.map(item => item.mediaType)).toEqual(['image/png'])
    expect(seen[0]?.references[0]?.bytes.byteLength).toBe(reference.bytes)
  })
})

describe('editImage and upscale', () => {
  it('edits and upscales a stored image', async () => {
    const mounted = await mountMedia()
    const source = await seedImage(mounted)
    const mask = await seedImage(mounted)
    const edit = await mounted.media.editImage({ image: source, mask, prompt: 'bluer' }, live())
    expect(edit.images).toHaveLength(1)
    expect(edit.costMicros).toBe(40_000)
    const up = await mounted.media.upscale({ image: edit.images[0]?.attachment as ImageAttachmentRef, factor: 2 }, live())
    expect(up.images[0]?.attachment.width).toBe(128)
    expect(up.costMicros).toBe(20_000)
    expect(mounted.media.job(up.jobId)?.operation).toBe('upscale')
  })

  it('fails with a provider code when the source image cannot be read', async () => {
    const mounted = await mountMedia()
    const ghost: ImageAttachmentRef = { attachmentId: AttachmentId('ghost'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
    const error = await failure(() => mounted.media.upscale({ image: ghost, factor: 2 }, live()))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
  })
})

describe('synthesizeSpeech', () => {
  it('saves audio as a file and bills per 1000 characters', async () => {
    const mounted = await mountMedia({ replay: { c2pa: true } })
    const result = await mounted.media.synthesizeSpeech({ text: 'x'.repeat(1500) }, live())
    expect(result).toMatchObject({ units: 2, costMicros: 30_000, mediaType: 'audio/wav', format: 'wav' })
    expect(result.audio.name).toBe('speech.wav')
    expect(mounted.attachments.files.get(result.audio.attachmentId)?.data.byteLength).toBeGreaterThan(44)
    expect(result.c2pa?.name).toBe('speech.c2pa')
    expect(mounted.media.job(result.jobId)?.files).toHaveLength(2)
  })

  it('names the file by format when the media type has no known extension', async () => {
    const base = replayBase()
    const mounted = await mountWith({
      synthesizeSpeech: async (request, signal) => ({ bytes: (await base.synthesizeSpeech(request, signal)).bytes, mediaType: 'audio/x-unknown' }),
    })
    const result = await mounted.media.synthesizeSpeech({ text: 'hi', format: 'wav' }, live())
    expect(result.audio.name).toBe('speech.wav')
    expect(result.c2pa).toBeUndefined()
  })
})

describe('refusals', () => {
  it('refuses a named private person in generation style before invoking the provider', async () => {
    const base = replayBase()
    const generateImage = vi.fn((...args: Parameters<typeof base.generateImage>) => base.generateImage(...args))
    const { media, attachments } = await mountWith({ generateImage }, { config: { refuseNamedPersons: ['Ann Lee'] } })
    await expect(media.generateImage({ prompt: 'a portrait', style: 'in the likeness of Ann Lee' }, live()))
      .rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'policy' })
    expect(generateImage).not.toHaveBeenCalled()
    expect(media.job(MediaJobId('media-1'))?.status).toBe('refused')
    expect(attachments.images.size).toBe(0)
  })

  it('refuses a named private person before the provider runs, and records the refusal', async () => {
    let calls = 0
    const base = replayBase()
    const mounted = await mountWith(
      { generateImage: (request, signal) => { calls += 1; return base.generateImage(request, signal) } },
      { config: { refuseNamedPersons: ['Ann Lee'] } },
    )
    const error = await failure(() => mounted.media.generateImage({ prompt: 'Photo of ann lee at the beach' }, live()))
    expect(error).toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'policy' })
    expect(error.message).not.toContain('Ann')
    expect(calls).toBe(0)
    expect(mounted.attachments.images.size).toBe(0)
    const speech = await failure(() => mounted.media.synthesizeSpeech({ text: 'This is Ann Lee speaking' }, live()))
    expect(speech.reason).toBe('policy')
    const edit = await failure(() => mounted.media.editImage({ image: { attachmentId: AttachmentId('x'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }, prompt: 'ann lee' }, live()))
    expect(edit.reason).toBe('policy')
    const upscaled = await mounted.media.upscale({ image: await seedImage(mounted), factor: 2 }, live())
    expect(upscaled.units).toBe(1)
  })

  it('keeps the refusal reason when the provider refuses', async () => {
    const mounted = await mountMedia({ replay: { refusePrompts: ['nope'] } })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'NOPE' }, live()))
    expect(error).toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    expect(mounted.attachments.images.size).toBe(0)
  })

  it('refuses a call above the per-call cost limit', async () => {
    const mounted = await mountMedia({ config: { maxJobCostUsd: 0.05 } })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'p', count: 2 }, live()))
    expect(error.code).toBe('MEDIA_BUDGET_REFUSED')
    expect(error.message).toContain('$0.0800')
    expect(mounted.attachments.images.size).toBe(0)
  })

  it('treats an empty result as a filter refusal only for filtering moderation', async () => {
    const empty = () => Promise.resolve({ outputs: [] })
    const model = (moderation: MediaModel['moderation']): MediaModel => ({ ...imageModel, moderation })
    const filtering = await mountWith({ models: [model('filters')], generateImage: empty })
    expect(await failure(() => filtering.media.generateImage({ prompt: 'p' }, live()))).toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    const plain = await mountWith({ models: [model('none')], generateImage: empty })
    expect((await failure(() => plain.media.generateImage({ prompt: 'p' }, live()))).code).toBe('MEDIA_PROVIDER_FAILED')
  })
})

describe('failures', () => {
  it('reports provider failure without logging or retaining credentials and Host paths', async () => {
    const mounted = await mountWith({ generateImage: () => Promise.reject(new Error('secret-token /Users/x/path')) })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'p' }, live()))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
    expect(error.message).not.toMatch(/secret|Users/u)
    expect(error.cause).toBeUndefined()
    expect(mounted.warnings.join('\n')).toContain('provider "replay" failed during generateImage')
    expect(mounted.warnings.join('\n')).not.toMatch(/secret|Users/u)
  })

  it('keeps the provider rejection code without forwarding the adapter message or cause', async () => {
    const detail = new Error('secret-token /Users/x/path')
    const mounted = await mountWith({
      generateImage: () => Promise.reject(new MediaError('MEDIA_INVALID_REQUEST', detail.message, undefined, { cause: detail })),
    })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'p' }, live()))
    expect(error.code).toBe('MEDIA_INVALID_REQUEST')
    expect(error.message).toContain('Check the requested inputs')
    expect(error.message).not.toMatch(/secret|Users/u)
    expect(error.cause).toBeUndefined()
  })

  it('rejects more images than requested and empty audio', async () => {
    const base = replayBase()
    const mounted = await mountWith({
      generateImage: (request, signal) => base.generateImage({ ...request, count: 2 }, signal),
      synthesizeSpeech: () => Promise.resolve({ bytes: new Uint8Array(), mediaType: 'audio/wav' }),
    })
    expect((await failure(() => mounted.media.generateImage({ prompt: 'p' }, live()))).message).toContain('more images than requested')
    expect((await failure(() => mounted.media.synthesizeSpeech({ text: 'hi' }, live()))).message).toContain('returned no audio')
  })

  it('reports attachment storage failure without logging or retaining credentials and Host paths', async () => {
    const budget = fakeBudget()
    const mounted = await mountMedia({ budget })
    const call = { ...live(), session: sessionOf('sess-ada') }
    mounted.attachments.failNextSave = new Error('disk full secret-token /srv/x')
    const error = await failure(() => mounted.media.generateImage({ prompt: 'p' }, call))
    expect(error.code).toBe('MEDIA_STORAGE_FAILED')
    expect(error.message).not.toMatch(/secret|\/srv/u)
    expect(error.cause).toBeUndefined()
    expect(mounted.warnings.join('\n')).toContain('storing a provider output failed')
    expect(mounted.warnings.join('\n')).not.toMatch(/secret|\/srv/u)
    mounted.attachments.failNextSave = new Error('disk full')
    expect((await failure(() => mounted.media.synthesizeSpeech({ text: 'hi' }, call))).code).toBe('MEDIA_STORAGE_FAILED')
    expect(budget.usage).toEqual([])
  })

  it('rethrows cancellation without recording a job', async () => {
    const mounted = await mountMedia()
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(mounted.media.generateImage({ prompt: 'p' }, { signal: controller.signal })).rejects.toThrow('stop')
    const midFlight = new AbortController()
    const cancelled = await mountWith({
      generateImage: () => { midFlight.abort(new Error('cancelled mid-flight')); return Promise.reject(new Error('socket closed')) },
    })
    await expect(cancelled.media.generateImage({ prompt: 'p' }, { signal: midFlight.signal })).rejects.toThrow('cancelled mid-flight')
    expect(cancelled.warnings).toEqual([])
    const late = new AbortController()
    const base = replayBase()
    const quiet = await mountWith({
      generateImage: async (request, signal) => { const out = await base.generateImage(request, signal); late.abort(new Error('late abort')); return out },
    })
    await expect(quiet.media.generateImage({ prompt: 'p' }, { signal: late.signal })).rejects.toThrow('late abort')
    expect(quiet.attachments.images.size).toBe(0)
  })

  it('stops accepting calls after close', async () => {
    const mounted = await mountMedia()
    await mounted.media.close()
    expect((await failure(() => mounted.media.generateImage({ prompt: 'p' }, live()))).message).toContain('stopped')
  })

  it('logs a job record that could not be stored and still returns the result', async () => {
    const mounted = await mountMedia()
    vi.spyOn(mounted.jobs, 'transaction').mockRejectedValue(new Error('disk secret-token /Users/x/path'))
    const result = await mounted.media.generateImage({ prompt: 'p' }, live())
    expect(result.images).toHaveLength(1)
    expect(mounted.media.job(result.jobId)).toBeUndefined()
    expect(mounted.warnings.join('\n')).toContain(`job "${result.jobId}" finished but its record was not stored`)
    expect(mounted.warnings.join('\n')).not.toMatch(/secret|Users/u)
  })
})

describe('budget and meter', () => {
  it('refuses new spend when the budget refuses the resident', async () => {
    const budget = fakeBudget()
    budget.refusal = 'daily limit exceeded'
    const mounted = await mountMedia({ budget })
    const error = await failure(() => mounted.media.generateImage({ prompt: 'p' }, { ...live(), session: sessionOf('sess-ada') }))
    expect(error.code).toBe('MEDIA_BUDGET_REFUSED')
    expect(error.message).toContain('daily limit exceeded')
    expect(budget.usage).toEqual([])
    expect(mounted.attachments.images.size).toBe(0)
  })

  it('records each job cost under its own ledger turn, clear of model turns', async () => {
    const budget = fakeBudget()
    const mounted = await mountMedia({ budget })
    const call = { ...live(), session: sessionOf('child', 'sess-ada') }
    const first = await mounted.media.generateImage({ prompt: 'one', count: 2 }, call)
    const second = await mounted.media.synthesizeSpeech({ text: 'hi' }, call)
    expect(budget.usage).toEqual([
      { residentId: RESIDENT, sessionId: 'sess-ada', turn: MEDIA_LEDGER_TURN_BASE, at: mounted.clockMs, tokensIn: 0, tokensOut: 0, costMicros: 80_000 },
      { residentId: RESIDENT, sessionId: 'sess-ada', turn: MEDIA_LEDGER_TURN_BASE + 1, at: mounted.clockMs, tokensIn: 0, tokensOut: 0, costMicros: 15_000 },
    ])
    expect(mounted.media.job(first.jobId)?.ledgerTurn).toBe(MEDIA_LEDGER_TURN_BASE)
    expect(mounted.media.job(second.jobId)?.ledgerTurn).toBe(MEDIA_LEDGER_TURN_BASE + 1)
    expect(mounted.media.spendMicros('child')).toBe(95_000)
    expect(mounted.media.spendMicros('other')).toBe(0)
  })

  it('does not charge a Session that belongs to no resident, and a free call is not recorded', async () => {
    const budget = fakeBudget()
    const mounted = await mountMedia({ budget })
    await mounted.media.generateImage({ prompt: 'p' }, { ...live(), session: sessionOf('stranger') })
    await mounted.media.generateImage({ prompt: 'p' }, live())
    expect(budget.usage).toEqual([])
    const free = await mountWith({
      models: [{ ...imageModel, operations: ['generateImage'], prices: { generateImage: { unit: 'image', micros: 0 } } }],
    }, { budget })
    await free.media.generateImage({ prompt: 'p' }, { ...live(), session: sessionOf('sess-ada') })
    expect(budget.usage).toEqual([])
  })

  it('logs a ledger write that failed and returns the stored result', async () => {
    const budget = fakeBudget()
    budget.failRecord = new Error('ledger closed secret-token /Users/x/path')
    const mounted = await mountMedia({ budget })
    const result = await mounted.media.generateImage({ prompt: 'p' }, { ...live(), session: sessionOf('sess-ada') })
    expect(mounted.media.job(result.jobId)?.ledgerTurn).toBeUndefined()
    expect(mounted.warnings.join('\n')).toContain('the budget did not record 40000 micros for session "sess-ada"')
    expect(mounted.warnings.join('\n')).not.toMatch(/secret|Users/u)
  })

  it('resumes ledger turns after the highest stored one', async () => {
    const budget = fakeBudget()
    const first = await mountMedia({ budget })
    const call = { ...live(), session: sessionOf('sess-ada') }
    await first.media.generateImage({ prompt: 'p' }, call)
    const stored = first.media.job(MediaJobId('media-1'))
    expect(stored?.ledgerTurn).toBe(MEDIA_LEDGER_TURN_BASE)
    await first.jobs.transaction((tx) => {
      if (stored === undefined) throw new Error('missing stored job')
      tx.table('jobs').put('old', { ...stored, id: MediaJobId('old'), ledgerTurn: MEDIA_LEDGER_TURN_BASE - 5 })
    })
    const resumed = new MediaService(first.ctx, first.settings, { jobs: first.jobs, clock: { now: () => new Date(0) }, newId: () => 'z' })
    resumed.registerProvider(replayBase())
    await resumed.generateImage({ prompt: 'p' }, call)
    expect(budget.usage.map(usage => usage.turn)).toEqual([MEDIA_LEDGER_TURN_BASE, MEDIA_LEDGER_TURN_BASE + 1])
  })
})

describe('stored image lookup', () => {
  it('finds images by attachment id, optionally within one Session', async () => {
    const mounted = await mountMedia()
    const result = await mounted.media.generateImage({ prompt: 'p' }, { ...live(), session: sessionOf('s1') })
    const id = result.images[0]?.attachment.attachmentId as string
    expect(mounted.media.imageByAttachmentId(id)).toMatchObject({ attachmentId: id, width: 64, height: 64 })
    expect(mounted.media.imageByAttachmentId(id, 's1')).toBeDefined()
    expect(mounted.media.imageByAttachmentId(id, 's2')).toBeUndefined()
    expect(mounted.media.imageByAttachmentId('nope')).toBeUndefined()
    const refused = await mountMedia({ config: { refuseNamedPersons: ['Ann'] } })
    await failure(() => refused.media.generateImage({ prompt: 'Ann' }, live()))
    expect(refused.media.imageByAttachmentId(id)).toBeUndefined()
  })
})
