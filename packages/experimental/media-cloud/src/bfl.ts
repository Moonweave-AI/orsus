/**
 * Black Forest Labs FLUX provider for `ctx.media`, reached directly at `api.bfl.ai` or through fal's queue.
 * Each request submits a job, polls it, and downloads the signed result URL without the credential.
 * @module @moonweaveai/cantilune-experimental-media-cloud/bfl
 */

import type { Context } from '@moonweaveai/cordis'
import {
  MediaError, type ProviderEditRequest, type ProviderGenerateRequest,
  type ProviderImageInput, type ProviderImageOutput, type ProviderImages,
} from '@moonweaveai/cantilune-experimental-media'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import {
  rejectUnknownKeys, selectModels, transportFields, validateHosted,
  type CatalogModel, type ImageProvider, type TransportConfig,
} from './config.ts'
import {
  CloudClient, contextDeps, parseBody, parseErrorBody, providerRefusal, sniffImageType,
  type CloudDeps, type CloudHttpRequest,
} from './http.ts'

/** Cordis plugin name. */
export const name = 'media-cloud-bfl'

/** Services the plugin needs before it starts. */
export const inject = ['media', 'credentials']

/** Where requests go: BFL's own API, or fal's queue that serves the same models. */
export type BflRoute = 'direct' | 'fal'

/** Endpoint and credential reference a route uses when the config names none. */
export const BFL_ROUTES: Readonly<Record<BflRoute, { readonly baseUrl: string; readonly apiKeyRef: string }>> = {
  direct: { baseUrl: 'https://api.bfl.ai/v1', apiKeyRef: 'BFL_API_KEY' },
  fal: { baseUrl: 'https://queue.fal.run', apiKeyRef: 'FAL_KEY' },
}

/** What a model does: text to image, instruction edit, or mask inpainting. */
export type BflKind = 'generate' | 'kontext' | 'fill'

/** One FLUX model: its catalog entry, kind, and the path of each route. */
export interface BflModel {
  readonly catalog: CatalogModel
  readonly kind: BflKind
  readonly paths: Readonly<Record<BflRoute, string>>
}

const SIZES = ['1024x1024', '1344x768', '768x1344', '1152x896', '896x1152']
const FORMATS = ['image/png', 'image/jpeg']

/** Default price of one FLUX 1.1 or Kontext image in micros. An estimate; override with `priceMicros`. */
export const BFL_IMAGE_MICROS = 40_000

/** Default price of one FLUX fill image in micros. An estimate; override with `priceMicros`. */
export const BFL_FILL_MICROS = 50_000

/** Models this adapter can offer. The first model serving an operation is its default. */
export const BFL_MODELS: readonly BflModel[] = [
  {
    kind: 'generate',
    paths: { direct: '/flux-pro-1.1', fal: '/fal-ai/flux-pro/v1.1' },
    catalog: {
      id: 'flux-pro-1.1', operations: ['generateImage'], sizes: SIZES, formats: FORMATS, voices: [], factors: [], maxReferences: 0,
      prices: { generateImage: { unit: 'image', micros: BFL_IMAGE_MICROS } }, moderation: 'refuses',
    },
  },
  {
    kind: 'kontext',
    paths: { direct: '/flux-kontext-pro', fal: '/fal-ai/flux-pro/kontext' },
    catalog: {
      id: 'flux-kontext-pro', operations: ['editImage'], sizes: [], formats: FORMATS, voices: [], factors: [], maxReferences: 0,
      prices: { editImage: { unit: 'image', micros: BFL_IMAGE_MICROS } }, moderation: 'refuses',
    },
  },
  {
    kind: 'fill',
    paths: { direct: '/flux-pro-1.0-fill', fal: '/fal-ai/flux-pro/v1/fill' },
    catalog: {
      id: 'flux-pro-1.0-fill', operations: ['editImage'], sizes: [], formats: FORMATS, voices: [], factors: [], maxReferences: 0,
      prices: { editImage: { unit: 'image', micros: BFL_FILL_MICROS } }, moderation: 'refuses',
    },
  },
]

const CATALOG: readonly CatalogModel[] = BFL_MODELS.map(model => model.catalog)

/** Deployment settings of the BFL provider. */
export interface Config extends TransportConfig {
  /** Provider id that the `media` config selects. */
  id: string
  /** `direct` calls `api.bfl.ai`; `fal` calls fal's queue. */
  route: BflRoute
  /** Credential reference holding the key; defaults by route to `BFL_API_KEY` or `FAL_KEY`. */
  apiKeyRef?: string | undefined
  /** API endpoint; defaults by route. */
  baseUrl?: string | undefined
  /** Model ids offered; at least one of the catalog. */
  models: string[]
  /** Price override in micros per model id and image. */
  priceMicros: Record<string, number>
  /** Moderation strictness, 0 (strictest) to 6, sent to the API. */
  safetyTolerance: number
  /** Wait between status polls, in milliseconds. */
  pollIntervalMs: number
  /** Deadline in milliseconds for polling and reading the job result after submission. */
  pollTimeoutMs: number
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config schema. Defaults: id `bfl`, route `direct`, all models, tolerance 2, poll every 1 s for up to 120 s. */
export const Config: z<ConfigInput, Config> = z.object({
  id: z.string().default('bfl'),
  route: z.union([z.const('direct'), z.const('fal')]).default('direct'),
  apiKeyRef: z.union([z.string().role('credential-ref'), z.const(undefined)]),
  baseUrl: z.union([z.string(), z.const(undefined)]),
  models: z.array(z.string()).default(CATALOG.map(model => model.id)),
  priceMicros: z.dict(z.number()).default({}),
  safetyTolerance: z.number().step(1).min(0).max(6).default(2),
  pollIntervalMs: z.number().step(1).min(100).max(60_000).default(1000),
  pollTimeoutMs: z.number().step(1).min(1000).max(1_800_000).default(120_000),
  ...transportFields,
})

/** Endpoint and credential reference after route defaults. */
export interface ResolvedRoute {
  readonly route: BflRoute
  readonly baseUrl: string
  readonly apiKeyRef: string
}

/**
 * Fill the endpoint and credential reference that the config leaves out from its route.
 * @param config - schema output.
 * @returns the settings a provider call uses.
 */
export function resolveRoute(config: Pick<Config, 'route' | 'baseUrl' | 'apiKeyRef'>): ResolvedRoute {
  const defaults = BFL_ROUTES[config.route]
  return { route: config.route, baseUrl: config.baseUrl ?? defaults.baseUrl, apiKeyRef: config.apiKeyRef ?? defaults.apiKeyRef }
}

/**
 * Refuse settings the schema cannot check.
 * @param config - schema output.
 * @throws Error naming the offending setting.
 */
export function validateConfig(config: Config): void {
  const own = ['id', 'route', 'apiKeyRef', 'baseUrl', 'models', 'priceMicros', 'safetyTolerance', 'pollIntervalMs', 'pollTimeoutMs']
  rejectUnknownKeys('media-cloud/bfl', config, own)
  const { apiKeyRef, baseUrl } = resolveRoute(config)
  validateHosted('media-cloud/bfl', { id: config.id, apiKeyRef, baseUrl, models: config.models, priceMicros: config.priceMicros }, CATALOG)
}

const errorSchema = zod.object({
  detail: zod.array(zod.object({ type: zod.string().optional() })).optional(),
})

function readError(body: Uint8Array): boolean {
  const detail = parseErrorBody(errorSchema, body)?.detail
  return detail?.some(entry => entry.type === 'content_policy_violation') ?? false
}

const directSubmit = zod.object({ polling_url: zod.string() })
const directPoll = zod.object({ status: zod.string(), result: zod.object({ sample: zod.string().optional() }).nullish() })
const falSubmit = zod.object({ status_url: zod.string(), response_url: zod.string() })
const falStatus = zod.object({ status: zod.string() })
const falResult = zod.object({ images: zod.array(zod.object({ url: zod.string() })) })

const DIRECT_MODERATED: readonly string[] = ['Request Moderated', 'Content Moderated']
const DIRECT_FAILED: readonly string[] = ['Error', 'Task not found']

const DIRECT_API_HOST = /^api(?:\.[a-z0-9-]+)?\.bfl\.ai$/u
const DIRECT_DELIVERY_HOST = /^delivery(?:[.-][a-z0-9-]+)?\.bfl\.ai$/u
const FAL_DELIVERY_HOST = /^(?:[a-z0-9-]+\.)?fal\.media$/u

function defaultHttpsPort(url: URL): boolean {
  return url.protocol === 'https:' && url.port === ''
}

function parseProviderUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (url === null || url.username !== '' || url.password !== '' || url.hash !== '') return undefined
  return url
}

/** One submitted job: where to poll and, for fal, where the finished result lives. */
interface Handles {
  readonly statusUrl: string
  readonly resultUrl: string | undefined
}

/** A decoded job request. */
interface Job {
  readonly model: BflModel
  readonly prompt: string
  readonly format: string
  readonly size?: string | undefined
  readonly image?: ProviderImageInput | undefined
  readonly mask?: ProviderImageInput | undefined
}

function wireImage(route: BflRoute, input: ProviderImageInput): string {
  const data = Buffer.from(input.bytes).toString('base64')
  return route === 'fal' ? `data:${input.mediaType};base64,${data}` : data
}

function requestBody(resolved: ResolvedRoute, tolerance: number, job: Job): Record<string, unknown> {
  const fal = resolved.route === 'fal'
  const fields: Record<string, unknown> = {
    prompt: job.prompt,
    output_format: job.format,
    safety_tolerance: fal ? String(tolerance) : tolerance,
    ...fal ? { num_images: 1 } : {},
  }
  const image = (input: ProviderImageInput | undefined): string => wireImage(resolved.route, input as ProviderImageInput)
  switch (job.model.kind) {
    case 'generate': {
      const [width, height] = (job.size as string).split('x').map(Number)
      if (fal) fields.image_size = { width, height }
      else Object.assign(fields, { width, height })
      return fields
    }
    case 'kontext':
      fields[fal ? 'image_url' : 'input_image'] = image(job.image)
      return fields
    case 'fill':
      fields[fal ? 'image_url' : 'image'] = image(job.image)
      fields[fal ? 'mask_url' : 'mask'] = image(job.mask)
      return fields
  }
}

/**
 * Build the BFL provider.
 * @param config - validated settings.
 * @param deps - `fetch`, `sleep` and credential lookup.
 * @returns a provider whose calls read the API key from the credential store each time.
 */
export function createBflProvider(config: Config, deps: CloudDeps): ImageProvider {
  const resolved = resolveRoute(config)
  const base = resolved.baseUrl.replace(/\/+$/u, '')
  const endpoint = new URL(base)
  const fal = resolved.route === 'fal'
  const client = new CloudClient(config.id, resolved.apiKeyRef, config, deps, readError)
  const failed = (message: string): MediaError => new MediaError('MEDIA_PROVIDER_FAILED', `${config.id} ${message}`)
  const auth = (key: string): Record<string, string> => (fal ? { authorization: `Key ${key}` } : { 'x-key': key })

  const statusUrl = (value: string): string => {
    const url = parseProviderUrl(value)
    if (url !== undefined && ((url.protocol === endpoint.protocol && url.origin === endpoint.origin)
      || (!fal && defaultHttpsPort(endpoint) && DIRECT_API_HOST.test(endpoint.hostname)
        && defaultHttpsPort(url) && DIRECT_API_HOST.test(url.hostname)))) return url.href
    throw failed('returned a status URL outside the configured endpoint.')
  }

  const submit = async (key: string, job: Job, signal: AbortSignal): Promise<Handles> => {
    const response = await client.fetchOk(`${base}${job.model.paths[resolved.route]}`, {
      method: 'POST',
      headers: { ...auth(key), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(requestBody(resolved, config.safetyTolerance, job)),
    }, signal)
    if (fal) {
      const parsed = parseBody(config.id, falSubmit, response)
      return { statusUrl: statusUrl(parsed.status_url), resultUrl: statusUrl(parsed.response_url) }
    }
    return { statusUrl: statusUrl(parseBody(config.id, directSubmit, response).polling_url), resultUrl: undefined }
  }

  const poll = async (key: string, url: string, signal: AbortSignal): Promise<'pending' | { readonly imageUrl: string | undefined }> => {
    const request: CloudHttpRequest = { method: 'GET', headers: auth(key), idempotent: true }
    const body = await client.fetchOk(url, request, signal)
    if (fal) return parseBody(config.id, falStatus, body).status === 'COMPLETED' ? { imageUrl: undefined } : 'pending'
    const parsed = parseBody(config.id, directPoll, body)
    if (DIRECT_MODERATED.includes(parsed.status)) throw providerRefusal(config.id)
    if (DIRECT_FAILED.includes(parsed.status)) throw failed(`could not finish the job (${parsed.status}).`)
    if (parsed.status !== 'Ready') return 'pending'
    return { imageUrl: parsed.result?.sample }
  }

  const finish = async (key: string, handles: Handles, signal: AbortSignal): Promise<string> => {
    const deadline = new AbortController()
    const timer = setTimeout(() => {
      deadline.abort(failed(`did not finish the job within ${config.pollTimeoutMs} ms.`))
    }, config.pollTimeoutMs)
    const polling = AbortSignal.any([signal, deadline.signal])
    try {
      for (;;) {
        const state = await poll(key, handles.statusUrl, polling)
        if (state !== 'pending') {
          if (state.imageUrl !== undefined) return state.imageUrl
          if (handles.resultUrl === undefined) throw failed('finished the job without an image URL.')
          const result = parseBody(config.id, falResult, await client.fetchOk(handles.resultUrl, { method: 'GET', headers: auth(key), idempotent: true }, polling))
          const [first] = result.images
          if (first === undefined) throw failed('finished the job without an image.')
          return first.url
        }
        await deps.sleep(config.pollIntervalMs, polling)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  const run = async (job: Job, signal: AbortSignal): Promise<ProviderImageOutput> => {
    const key = await client.key()
    const imageUrl = await finish(key, await submit(key, job, signal), signal)
    const url = parseProviderUrl(imageUrl)
    const deliveryHost = fal ? FAL_DELIVERY_HOST : DIRECT_DELIVERY_HOST
    if (url === undefined || !defaultHttpsPort(url) || !deliveryHost.test(url.hostname)) {
      throw failed('returned an image URL outside its trusted delivery hosts.')
    }
    const bytes = await client.fetchOk(url.href, { method: 'GET', headers: {}, idempotent: true }, signal)
    return { bytes, mediaType: sniffImageType(config.id, bytes) }
  }

  const modelOf = (id: string): BflModel => BFL_MODELS.find(model => model.catalog.id === id) as BflModel

  return {
    id: config.id,
    models: selectModels(CATALOG, config.models, config.priceMicros),
    async generateImage(request: ProviderGenerateRequest, signal: AbortSignal): Promise<ProviderImages> {
      const prompt = request.style === undefined ? request.prompt : `${request.prompt}\n\nStyle: ${request.style}`
      const job: Job = { model: modelOf(request.model), prompt, format: request.format.slice('image/'.length), size: request.size }
      const outputs: ProviderImageOutput[] = []
      for (let index = 0; index < request.count; index += 1) outputs.push(await run(job, signal))
      return { outputs }
    },
    async editImage(request: ProviderEditRequest, signal: AbortSignal): Promise<ProviderImages> {
      const model = modelOf(request.model)
      if (model.kind === 'fill' && request.mask === undefined) {
        throw new MediaError('MEDIA_INVALID_REQUEST', `Model "${request.model}" edits only inside a mask. Provide a mask or choose flux-kontext-pro.`)
      }
      if (model.kind === 'kontext' && request.mask !== undefined) {
        throw new MediaError('MEDIA_UNSUPPORTED', `Model "${request.model}" does not accept a mask. Choose flux-pro-1.0-fill to edit inside a mask.`)
      }
      const job: Job = { model, prompt: request.prompt, format: request.format.slice('image/'.length), image: request.image, mask: request.mask }
      return { outputs: [await run(job, signal)] }
    },
  }
}

/**
 * Register the BFL provider with `ctx.media`.
 * @param ctx - host context with `media` and `credentials`.
 * @param config - validated settings.
 * @throws Error when a setting is unusable, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  validateConfig(config)
  const provider = createBflProvider(config, contextDeps(ctx))
  ctx.effect(() => ctx.media.registerProvider(provider), 'media-cloud-bfl.provider')
}
