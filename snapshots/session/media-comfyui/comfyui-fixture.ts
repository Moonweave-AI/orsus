/** Scenario services: the ComfyUI provider over its bundled templates and an in-process simulated server. */

import type { Context } from '@moonweaveai/cordis'
import type { ComfyTransport, ComfyResponse } from '@moonweaveai/orsus-experimental-media-comfyui'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { solidPng } = await loadFixtureModule('packages/experimental/media/src/replay.ts') as typeof import('@moonweaveai/orsus-experimental-media/replay')
const { BUNDLED_TEMPLATE_DIRECTORY, createComfyProvider, loadTemplates } = await loadFixtureModule('packages/experimental/media-comfyui/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-media-comfyui')
export const name = 'media-comfyui-fixture'

export const inject = ['media']

interface Job {
  readonly width: number
  readonly height: number
  readonly count: number
}

const json = (value: unknown): Promise<ComfyResponse> => Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify(value)) })

/**
 * A ComfyUI server that answers the endpoints the provider uses: it reads the image size and batch size from the
 * submitted workflow and serves one solid-color PNG per image.
 * @returns the transport.
 */
function simulatedServer(): ComfyTransport {
  const jobs = new Map<string, Job>()
  return (request) => {
    if (request.method === 'POST' && request.path === '/prompt') {
      const submitted = JSON.parse(new TextDecoder().decode(request.body)) as { prompt: Record<string, { inputs: Record<string, number> }> }
      const latent = submitted.prompt['5']?.inputs ?? {}
      const id = `job-${jobs.size + 1}`
      jobs.set(id, { width: latent.width ?? 64, height: latent.height ?? 64, count: latent.batch_size ?? 1 })
      return json({ prompt_id: id, number: jobs.size, node_errors: {} })
    }
    const history = /^\/history\/(job-\d+)$/u.exec(request.path)
    if (history !== null) {
      const id = history[1] as string
      const count = jobs.get(id)?.count ?? 0
      const images = Array.from({ length: count }, (_unused, index) => ({ filename: `${id}_${index + 1}.png`, subfolder: '', type: 'output' }))
      return json({ [id]: { outputs: { 9: { images } }, status: { status_str: 'success', completed: true, messages: [] } } })
    }
    const view = /^\/view\?filename=(job-\d+)_(\d+)\.png/u.exec(request.path)
    if (view !== null) {
      const job = jobs.get(view[1] as string) as Job
      const shade = 40 * Number(view[2])
      return Promise.resolve({ status: 200, body: solidPng(job.width, job.height, [shade, 90, 200 - shade]) })
    }
    return Promise.reject(new Error(`The simulated server does not serve ${request.method} ${request.path}.`))
  }
}

/**
 * Register the ComfyUI provider with the media service.
 * @param ctx - the scenario's Host context.
 */
export async function apply(ctx: Context): Promise<void> {
  const transport = simulatedServer()
  let ids = 0
  const { provider } = createComfyProvider({
    id: 'comfyui',
    templates: await loadTemplates(BUNDLED_TEMPLATE_DIRECTORY),
    imageMicros: 20_000,
    maxUploadBytes: 1 << 20,
    openChannel: () => Promise.resolve({ transport, close: () => Promise.resolve() }),
    seed: () => 7,
    client: { pollIntervalMs: 10, jobTimeoutMs: 1000, now: () => 0, wait: () => Promise.resolve(), newId: () => `id${++ids}`, warn: () => {} },
  })
  ctx.effect(() => ctx.media.registerProvider(provider), 'media-comfyui-fixture.provider')
}
