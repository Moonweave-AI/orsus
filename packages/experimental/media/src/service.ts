/**
 * `ctx.media`: provider registry, explicit resolution, and the four media operations.
 * @module @moonweaveai/cantilune-experimental-media/service
 */

import type { Context } from '@moonweaveai/cordis'
import type { FileAttachmentRef, ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import type {} from '@moonweaveai/cantilune-attachment'
import type {} from '@moonweaveai/cantilune-experimental-budget'
import { residentBindingForSession } from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-session'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { Config } from './config.ts'
import { isMediaError, MediaError } from './errors.ts'
import { namesRefusedPerson } from './policy.ts'
import { isImageMediaType, resolveMedia, type MediaRequest, type ResolvedMedia, type ResolvedSpec } from './resolve.ts'
import type { mediaJobDomainSpec } from './schema.ts'
import {
  MediaJobId,
  type EditImageRequest, type GenerateImageRequest, type ImageJobResult, type MediaCall, type MediaImageOutput,
  type MediaJobRecord, type MediaJobStatus, type MediaModel, type MediaOperation, type MediaProvider,
  type ProviderImageInput, type ProviderImages, type ProviderSpeech, type SpeechJobResult, type StoredImageRef,
  type SynthesizeSpeechRequest, type UpscaleRequest,
} from './types.ts'

/**
 * First budget ledger turn that media spend uses. The ledger keys a row by account, Session, and turn, and a
 * later report for the same key replaces the row, so media spend uses turn numbers that no model turn reaches.
 */
export const MEDIA_LEDGER_TURN_BASE = 2 ** 40

/** Same-process dependencies of the service. */
export interface MediaServiceDeps {
  /** Opened `media_job` domain. The service does not close it. */
  readonly jobs: Domain<typeof mediaJobDomainSpec>
  /** Time of job records and ledger rows. */
  readonly clock: Pick<Clock, 'now'>
  /** Mints the unique part of a job id. */
  readonly newId: () => string
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
}

function costOf(micros: number, units: number): number {
  return micros * units
}

/** The provider method of an operation. Registration guarantees every operation a model lists has one. */
function methodOf<K extends MediaOperation>(provider: MediaProvider, operation: K): NonNullable<MediaProvider[K]> {
  const method = provider[operation]
  /* v8 ignore next 3 -- validateProvider rejects a model whose operation has no method. */
  if (method === undefined) {
    throw new MediaError('MEDIA_INVALID_PROVIDER', `Media provider "${provider.id}" has no ${operation} method.`)
  }
  return method.bind(provider) as NonNullable<MediaProvider[K]>
}

/** The resolved fields of an operation; `resolve` returns the spec that matches the request's operation. */
function specOf<O extends ResolvedSpec['operation']>(resolved: ResolvedMedia, operation: O): Extract<ResolvedSpec, { operation: O }> {
  const { spec } = resolved
  /* v8 ignore next 3 -- resolve tags the spec with the operation of its request. */
  if (spec.operation !== operation) throw new MediaError('MEDIA_INVALID_REQUEST', 'Resolved request does not match its operation.')
  return spec as Extract<ResolvedSpec, { operation: O }>
}

function stored(ref: ImageAttachmentRef): StoredImageRef {
  return { attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height }
}

/** Provider-bound instructions subject to the deployment's named-person policy. */
function subjectOf(spec: ResolvedSpec): string {
  switch (spec.operation) {
    case 'generateImage':
      return spec.style === undefined ? spec.prompt : `${spec.prompt}\n${spec.style}`
    case 'editImage':
      return spec.prompt
    case 'synthesizeSpeech':
      return spec.text
    case 'upscale':
      return ''
    /* v8 ignore start -- the union is closed; this default only ends the switch. */
    default:
      return assertNever(spec)
    /* v8 ignore stop */
  }
}

function refusal(model: MediaModel, reason: 'provider' | 'policy'): MediaError {
  return new MediaError(
    'MEDIA_PROVIDER_REFUSED',
    reason === 'policy'
      ? 'This deployment does not allow media that depicts the named person. Describe a different subject.'
      : `The provider refused this request under model "${model.id}" moderation. Change the prompt and try again.`,
    reason,
  )
}

/**
 * Validate the models of a provider before it registers, so a bad declaration fails at load and not on a call.
 * @param provider - candidate provider.
 * @throws MediaError `MEDIA_INVALID_PROVIDER` naming the first problem.
 */
export function validateProvider(provider: MediaProvider): void {
  const fail = (message: string): never => {
    throw new MediaError('MEDIA_INVALID_PROVIDER', `Media provider "${provider.id}": ${message}`)
  }
  if (provider.id.trim().length === 0) throw new MediaError('MEDIA_INVALID_PROVIDER', 'Media provider id must not be empty.')
  if (provider.models.length === 0) fail('declares no models.')
  const seen = new Set<string>()
  for (const model of provider.models) {
    if (model.id.trim().length === 0 || seen.has(model.id)) fail(`model id "${model.id}" is empty or repeated.`)
    seen.add(model.id)
    if (model.operations.length === 0) fail(`model "${model.id}" serves no operation.`)
    if (!Number.isInteger(model.maxReferences) || model.maxReferences < 0) fail(`model "${model.id}" has an invalid maxReferences.`)
    for (const operation of model.operations) {
      if (typeof provider[operation] !== 'function') fail(`model "${model.id}" lists ${operation} but the provider has no such method.`)
      const price = model.prices[operation]
      if (price === undefined || !Number.isSafeInteger(price.micros) || price.micros < 0) {
        fail(`model "${model.id}" has no valid price for ${operation}.`)
      }
      validateOperationFields(model, operation, fail)
    }
  }
}

function validateOperationFields(model: MediaModel, operation: MediaOperation, fail: (message: string) => never): void {
  const label = `model "${model.id}" ${operation}`
  switch (operation) {
    case 'generateImage':
      if (model.sizes.length === 0 || !model.sizes.every(size => /^[1-9]\d*x[1-9]\d*$/u.test(size))) fail(`${label} needs WIDTHxHEIGHT sizes.`)
      if (model.formats.length === 0 || !model.formats.every(isImageMediaType)) fail(`${label} needs image media-type formats.`)
      return
    case 'editImage':
      if (model.formats.length === 0 || !model.formats.every(isImageMediaType)) fail(`${label} needs image media-type formats.`)
      return
    case 'upscale':
      if (model.factors.length === 0 || !model.factors.every(factor => Number.isInteger(factor) && factor >= 2)) fail(`${label} needs integer factors of 2 or more.`)
      if (model.formats.length === 0 || !model.formats.every(isImageMediaType)) fail(`${label} needs image media-type formats.`)
      return
    case 'synthesizeSpeech':
      if (model.voices.length === 0 || model.formats.length === 0) fail(`${label} needs voices and formats.`)
      return
    /* v8 ignore start -- the union is closed; this default only ends the switch. */
    default:
      return assertNever(operation)
    /* v8 ignore stop */
  }
}

/** The media service. Providers register into it; the configured one serves every call. */
export class MediaService {
  private readonly providers = new Map<string, MediaProvider>()
  private readonly inFlight = new Set<Promise<unknown>>()
  private nextLedgerTurn: number
  private closed = false

  /**
   * @param ctx - host context; supplies attachments, the optional budget, and the logger.
   * @param settings - validated settings.
   * @param deps - opened domain, clock, and id source.
   */
  constructor(
    private readonly ctx: Context,
    private readonly settings: Config,
    private readonly deps: MediaServiceDeps,
  ) {
    let highest = MEDIA_LEDGER_TURN_BASE - 1
    for (const [, job] of deps.jobs.table('jobs').entries()) {
      if (job.ledgerTurn !== undefined && job.ledgerTurn > highest) highest = job.ledgerTurn
    }
    this.nextLedgerTurn = highest + 1
  }

  /**
   * Register a provider.
   * @param provider - provider with its declared models.
   * @returns a disposer. Calling it again has no effect.
   * @throws MediaError `MEDIA_INVALID_PROVIDER` when the declaration is unusable or the id is taken.
   */
  registerProvider(provider: MediaProvider): () => void {
    validateProvider(provider)
    if (this.providers.has(provider.id)) {
      throw new MediaError('MEDIA_INVALID_PROVIDER', `Media provider "${provider.id}" is already registered.`)
    }
    this.providers.set(provider.id, provider)
    return () => {
      if (this.providers.get(provider.id) === provider) this.providers.delete(provider.id)
    }
  }

  /**
   * Bind a request to the configured provider and model, fill defaults, validate, and price it.
   * @param input - request tagged by operation.
   * @returns the resolved request; nothing has run and nothing is recorded.
   * @throws MediaError when the configured provider is not registered, the operation is not served, or the request is invalid.
   */
  resolve(input: MediaRequest): ResolvedMedia {
    return resolveMedia(this.providers, this.settings, input)
  }

  /**
   * Generate images.
   * @param request - prompt and options.
   * @param call - cancellation and the calling Session.
   * @returns stored images with cost.
   * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
   */
  generateImage(request: GenerateImageRequest, call: MediaCall): Promise<ImageJobResult> {
    return this.runImages({ operation: 'generateImage', request }, call)
  }

  /**
   * Edit an image.
   * @param request - source image, optional mask, and prompt.
   * @param call - cancellation and the calling Session.
   * @returns stored images with cost.
   * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
   */
  editImage(request: EditImageRequest, call: MediaCall): Promise<ImageJobResult> {
    return this.runImages({ operation: 'editImage', request }, call)
  }

  /**
   * Upscale an image.
   * @param request - source image and factor.
   * @param call - cancellation and the calling Session.
   * @returns the stored image with cost.
   * @throws MediaError for budget limits, provider failures, and storage failures.
   */
  upscale(request: UpscaleRequest, call: MediaCall): Promise<ImageJobResult> {
    return this.runImages({ operation: 'upscale', request }, call)
  }

  /**
   * Synthesize speech.
   * @param request - text, voice, and format.
   * @param call - cancellation and the calling Session.
   * @returns the stored audio file with cost.
   * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
   */
  synthesizeSpeech(request: SynthesizeSpeechRequest, call: MediaCall): Promise<SpeechJobResult> {
    return this.run({ operation: 'synthesizeSpeech', request }, call, async (job) => {
      const spec = specOf(job.resolved, 'synthesizeSpeech')
      const speech = await this.callProvider(job, call, () => methodOf(job.resolved.provider, 'synthesizeSpeech')({
        model: job.resolved.model.id, text: spec.text, voice: spec.voice, format: spec.format,
      }, call.signal))
      return this.storeSpeech(job, spec.format, speech)
    })
  }

  /**
   * Read one stored job record.
   * @param id - job id.
   * @returns the record, or `undefined` when none has that id.
   */
  job(id: MediaJobId): MediaJobRecord | undefined {
    return this.deps.jobs.table('jobs').get(id)
  }

  /**
   * Find a stored image that an earlier job produced, by its attachment id.
   * @param attachmentId - id the model read from an earlier tool result.
   * @param sessionId - when given, only jobs of that Session qualify.
   * @returns the image reference, or `undefined` when no qualifying job produced it.
   */
  imageByAttachmentId(attachmentId: string, sessionId?: string): ImageAttachmentRef | undefined {
    for (const [, job] of this.deps.jobs.table('jobs').entries()) {
      if (job.status !== 'succeeded' || (sessionId !== undefined && job.sessionId !== sessionId)) continue
      const found = job.images.find(image => image.attachmentId === attachmentId)
      if (found !== undefined) return found
    }
    return undefined
  }

  /**
   * Sum the cost of the succeeded jobs of one Session.
   * @param sessionId - Session to total.
   * @returns micros of one US dollar.
   */
  spendMicros(sessionId: string): number {
    let total = 0
    for (const [, job] of this.deps.jobs.table('jobs').entries()) {
      if (job.status === 'succeeded' && job.sessionId === sessionId) total += job.costMicros
    }
    return total
  }

  /**
   * Stop accepting calls and drain existing calls before the plugin closes the job domain.
   * @returns after all calls have settled, including their job writes.
   */
  async close(): Promise<void> {
    this.closed = true
    await Promise.allSettled(this.inFlight)
  }

  private runImages(input: MediaRequest, call: MediaCall): Promise<ImageJobResult> {
    return this.run(input, call, async (job) => {
      const images = await this.callProvider(job, call, () => this.invokeImages(job.resolved, call))
      return this.storeImages(job, images)
    })
  }

  private async run<R extends ImageJobResult | SpeechJobResult>(
    input: MediaRequest, call: MediaCall, execute: (job: OpenJob) => Promise<StoredOutput<R>>,
  ): Promise<R> {
    this.assertOpen()
    const operation = this.begin(input, call).then(job => this.finish(job, call, () => execute(job)))
    this.inFlight.add(operation)
    try {
      return await operation
    } finally {
      this.inFlight.delete(operation)
    }
  }

  private async invokeImages(resolved: ResolvedMedia, call: MediaCall): Promise<ProviderImages> {
    const { spec, provider } = resolved
    const model = resolved.model.id
    switch (spec.operation) {
      case 'generateImage':
        return methodOf(provider, 'generateImage')({
          model, prompt: spec.prompt, size: spec.size, count: spec.count, format: spec.format, style: spec.style,
          references: await this.readAll(spec.references, call),
        }, call.signal)
      case 'editImage':
        return methodOf(provider, 'editImage')({
          model, prompt: spec.prompt, image: await this.read(spec.image, call),
          mask: spec.mask === undefined ? undefined : await this.read(spec.mask, call),
          format: spec.format, references: await this.readAll(spec.references, call),
        }, call.signal)
      case 'upscale':
        return methodOf(provider, 'upscale')({ model, image: await this.read(spec.image, call), factor: spec.factor, format: spec.format }, call.signal)
      /* v8 ignore start -- runImages receives image operations only. */
      case 'synthesizeSpeech':
        throw new MediaError('MEDIA_INVALID_REQUEST', 'Speech is not an image operation.')
      /* v8 ignore stop */
      /* v8 ignore start -- the union is closed; this default only ends the switch. */
      default:
        return assertNever(spec)
      /* v8 ignore stop */
    }
  }

  /** Resolve, check policy, cost cap, and budget admission; nothing has reached the provider when this returns. */
  private async begin(input: MediaRequest, call: MediaCall): Promise<OpenJob> {
    call.signal.throwIfAborted()
    const resolved = this.resolve(input)
    const job: OpenJob = { id: MediaJobId(`media-${this.deps.newId()}`), operation: input.operation, resolved }
    const subject = subjectOf(resolved.spec)
    if (namesRefusedPerson(subject, this.settings.refuseNamedPersons)) {
      await this.record(job, call, 'refused', { code: 'MEDIA_PROVIDER_REFUSED' })
      throw refusal(resolved.model, 'policy')
    }
    if (resolved.costMicros > Math.round(this.settings.maxJobCostUsd * 1_000_000)) {
      await this.record(job, call, 'refused', { code: 'MEDIA_BUDGET_REFUSED' })
      throw new MediaError(
        'MEDIA_BUDGET_REFUSED',
        `This call would cost about $${(resolved.costMicros / 1_000_000).toFixed(4)}, above the $${this.settings.maxJobCostUsd} per-call limit.`,
      )
    }
    const reason = this.admissionRefusal(call)
    if (reason !== undefined) {
      await this.record(job, call, 'refused', { code: 'MEDIA_BUDGET_REFUSED' })
      throw new MediaError('MEDIA_BUDGET_REFUSED', `The budget refuses new media spend: ${reason}`)
    }
    return job
  }

  private async finish<R extends ImageJobResult | SpeechJobResult>(
    job: OpenJob, call: MediaCall, run: () => Promise<StoredOutput<R>>,
  ): Promise<R> {
    try {
      const output = await run()
      const costMicros = costOf(job.resolved.price.micros, output.units)
      const ledgerTurn = await this.charge(call, costMicros)
      await this.record(job, call, 'succeeded', {
        units: output.units, costMicros, ledgerTurn, images: output.images, files: output.files,
      })
      return output.build({
        jobId: job.id, provider: job.resolved.provider.id, model: job.resolved.model.id, units: output.units, costMicros,
      })
    } catch (error) {
      if (!call.signal.aborted && isMediaError(error)) {
        await this.record(job, call, error.code === 'MEDIA_PROVIDER_REFUSED' ? 'refused' : 'failed', { code: error.code })
      }
      throw error
    }
  }

  private async callProvider<T>(job: OpenJob, call: MediaCall, invoke: () => Promise<T>): Promise<T> {
    try {
      const result = await invoke()
      call.signal.throwIfAborted()
      return result
    } catch (error) {
      call.signal.throwIfAborted()
      const provider = job.resolved.provider.id
      const code = isMediaError(error) ? error.code : 'MEDIA_PROVIDER_FAILED'
      switch (code) {
        case 'MEDIA_PROVIDER_REFUSED':
          throw refusal(job.resolved.model, 'provider')
        case 'MEDIA_PROVIDER_NOT_CONFIGURED':
          throw new MediaError(code, `Provider "${provider}" could not authenticate. Check its configuration and credentials.`)
        case 'MEDIA_INVALID_REQUEST':
          throw new MediaError(code, `Provider "${provider}" rejected the request. Check the requested inputs and try again.`)
        case 'MEDIA_UNSUPPORTED':
          throw new MediaError(code, `Provider "${provider}" does not support these options. Change the request or select another model.`)
        case 'MEDIA_INVALID_PROVIDER':
        case 'MEDIA_BUDGET_REFUSED':
        case 'MEDIA_STORAGE_FAILED':
        case 'MEDIA_NOT_FOUND':
        case 'MEDIA_PROVIDER_FAILED':
          this.ctx.logger.warn(`media: provider "${provider}" failed during ${job.operation}.`)
          throw new MediaError('MEDIA_PROVIDER_FAILED', `Provider "${provider}" failed to complete the request.`)
        default:
          return assertNever(code)
      }
    }
  }

  private async storeImages(job: OpenJob, images: ProviderImages): Promise<StoredOutput<ImageJobResult>> {
    const { spec } = job.resolved
    const wanted = spec.operation === 'generateImage' ? spec.count : 1
    const outputs = images.outputs
    if (outputs.length === 0) {
      throw job.resolved.model.moderation === 'filters'
        ? refusal(job.resolved.model, 'provider')
        : new MediaError('MEDIA_PROVIDER_FAILED', `Provider "${job.resolved.provider.id}" returned no images.`)
    }
    if (outputs.length > wanted) {
      throw new MediaError('MEDIA_PROVIDER_FAILED', `Provider "${job.resolved.provider.id}" returned more images than requested.`)
    }
    const attachments = this.ctx.attachments
    try {
      const refs = await attachments.saveImages(outputs.map(output => ({ data: output.bytes, mediaType: output.mediaType })))
      const files: FileAttachmentRef[] = []
      const results: MediaImageOutput[] = []
      for (const [index, output] of outputs.entries()) {
        const manifest = output.c2pa
        // saveImages returns one reference per input, in order.
        const ref = refs[index] as ImageAttachmentRef
        let c2pa: FileAttachmentRef | undefined
        if (manifest !== undefined) {
          c2pa = await attachments.saveFile({ data: manifest, name: `image-${index + 1}.c2pa` })
          files.push(c2pa)
        }
        results.push({ attachment: ref, c2pa })
      }
      return {
        units: outputs.length, images: refs.map(stored), files,
        build: summary => ({ ...summary, images: results }),
      }
    } catch {
      throw this.storageFailure()
    }
  }

  private async storeSpeech(job: OpenJob, format: string, speech: ProviderSpeech): Promise<StoredOutput<SpeechJobResult>> {
    if (speech.bytes.byteLength === 0) {
      throw new MediaError('MEDIA_PROVIDER_FAILED', `Provider "${job.resolved.provider.id}" returned no audio.`)
    }
    const attachments = this.ctx.attachments
    try {
      const audio = await attachments.saveFile({ data: speech.bytes, name: `speech.${EXTENSIONS[speech.mediaType] ?? format}` })
      const c2pa = speech.c2pa === undefined ? undefined
        : await attachments.saveFile({ data: speech.c2pa, name: 'speech.c2pa' })
      return {
        units: job.resolved.units, images: [], files: c2pa === undefined ? [audio] : [audio, c2pa],
        build: summary => ({ ...summary, audio, mediaType: speech.mediaType, format, c2pa }),
      }
    } catch {
      throw this.storageFailure()
    }
  }

  private storageFailure(): MediaError {
    this.ctx.logger.warn('media: storing a provider output failed.')
    return new MediaError('MEDIA_STORAGE_FAILED', 'The generated media could not be stored. Nothing was charged to the resident budget.')
  }

  private async read(ref: ImageAttachmentRef, call: MediaCall): Promise<ProviderImageInput> {
    const image = await this.ctx.attachments.readImage(ref, call.signal)
    return { bytes: image.data, mediaType: image.ref.mediaType }
  }

  private readAll(refs: readonly ImageAttachmentRef[], call: MediaCall): Promise<ProviderImageInput[]> {
    return Promise.all(refs.map(ref => this.read(ref, call)))
  }

  /** The Session's resident, when the budget is mounted and the Session belongs to one. */
  private residentOf(call: MediaCall) {
    const bindings = this.ctx.get('residentBindings')
    if (call.session === undefined || bindings === undefined) return undefined
    return residentBindingForSession(bindings, call.session, id => this.ctx.get('sessions')?.get(id))
  }

  private admissionRefusal(call: MediaCall): string | undefined {
    const budget = this.ctx.get('budget')
    const binding = this.residentOf(call)
    if (budget === undefined || binding === undefined) return undefined
    return budget.admissionRefusal(binding.residentId)
  }

  /** Record the cost under a ledger turn that no model turn uses; a failed write is logged and the call still succeeds. */
  private async charge(call: MediaCall, costMicros: number): Promise<number | undefined> {
    const budget = this.ctx.get('budget')
    const binding = this.residentOf(call)
    if (budget === undefined || binding === undefined || costMicros === 0) return undefined
    const turn = this.nextLedgerTurn
    this.nextLedgerTurn += 1
    try {
      await budget.recordUsage({
        residentId: binding.residentId, sessionId: binding.sessionId, turn,
        at: this.deps.clock.now().getTime(), tokensIn: 0, tokensOut: 0, costMicros,
      })
      return turn
    } catch {
      this.ctx.logger.error(`media: the budget did not record ${costMicros} micros for session "${binding.sessionId}".`)
      return undefined
    }
  }

  private async record(
    job: OpenJob, call: MediaCall, status: MediaJobStatus,
    fields: Partial<Pick<MediaJobRecord, 'units' | 'costMicros' | 'ledgerTurn' | 'images' | 'files' | 'code'>>,
  ): Promise<void> {
    const record: MediaJobRecord = {
      id: job.id, operation: job.operation, status, provider: job.resolved.provider.id, model: job.resolved.model.id,
      at: this.deps.clock.now().getTime(),
      ...call.session === undefined ? {} : { sessionId: call.session.id },
      units: fields.units ?? 0, costMicros: fields.costMicros ?? 0,
      ...fields.ledgerTurn === undefined ? {} : { ledgerTurn: fields.ledgerTurn },
      images: fields.images ?? [], files: fields.files ?? [],
      ...fields.code === undefined ? {} : { code: fields.code },
    }
    try {
      await this.deps.jobs.transaction((tx) => { tx.table('jobs').put(record.id, record) })
    } catch {
      this.ctx.logger.error(`media: job "${job.id}" finished but its record was not stored.`)
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', 'The media service has stopped.')
  }
}

interface OpenJob {
  readonly id: MediaJobId
  readonly operation: MediaOperation
  readonly resolved: ResolvedMedia
}

interface StoredOutput<R> {
  readonly units: number
  readonly images: readonly StoredImageRef[]
  readonly files: readonly FileAttachmentRef[]
  readonly build: (summary: { jobId: MediaJobId; provider: string; model: string; units: number; costMicros: number }) => R
}
