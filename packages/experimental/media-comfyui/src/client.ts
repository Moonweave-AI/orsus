/**
 * ComfyUI HTTP API client: image upload, workflow submission, completion polling, output download, and cancellation.
 * Provider failures use {@link MediaError} with fixed diagnostics and protocol status codes.
 * @module @moonweaveai/cantilune-experimental-media-comfyui/client
 */

import { MediaError, type ProviderImageOutput } from '@moonweaveai/cantilune-experimental-media'
import { z } from 'zod'
import type { ComfyRequest, ComfyResponse, ComfyTransport } from './transport.ts'
import type { Workflow } from './template.ts'

/** Media types of the image files ComfyUI writes, by file extension. */
const IMAGE_TYPES: Readonly<Record<string, ProviderImageOutput['mediaType']>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

/** Settings and same-process dependencies of one {@link ComfyClient}. */
export interface ComfyClientOptions {
  /** Sends the HTTP requests. */
  readonly transport: ComfyTransport
  /** Milliseconds between checks of a submitted workflow. */
  readonly pollIntervalMs: number
  /** Milliseconds from submission through the last output, excluding cancellation cleanup. */
  readonly jobTimeoutMs: number
  /** Epoch milliseconds; the job deadline is measured on it. */
  readonly now: () => number
  /** Resolves after the delay and rejects when the signal aborts. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<unknown>
  /** Mints unique client IDs, prompt IDs, and upload boundaries. */
  readonly newId: () => string
  /** Records a failure that no caller can handle, such as a cancellation request that did not get through. */
  readonly warn: (message: string, error: unknown) => void
}

/** An input image to upload. */
export interface ComfyUpload {
  /** File name the server stores; the workflow refers to it. */
  readonly name: string
  readonly bytes: Uint8Array
  /** Media type of `bytes`. */
  readonly mediaType: string
}

const submitted = z.object({ prompt_id: z.string().min(1) })
const uploaded = z.object({ name: z.string().min(1), subfolder: z.string().optional() })
const historyEntry = z.object({
  status: z.object({ status_str: z.string().optional(), messages: z.array(z.unknown()).optional() }).optional(),
  outputs: z.record(z.string(), z.object({
    images: z.array(z.object({ filename: z.string().min(1), subfolder: z.string(), type: z.string() })).optional(),
  })).optional(),
})
const history = z.record(z.string(), historyEntry)
const queueEntry = z.tuple([z.number(), z.string()]).rest(z.unknown())
const queue = z.object({
  queue_running: z.array(queueEntry),
  queue_pending: z.array(queueEntry),
})
const JSON_HEADERS = { 'content-type': 'application/json' }

type HistoryEntry = z.infer<typeof historyEntry>

function failed(message: string, cause?: unknown): MediaError {
  return new MediaError('MEDIA_PROVIDER_FAILED', message, undefined, cause === undefined ? undefined : { cause })
}

/** One downloaded output image. */
export type ComfyImage = ProviderImageOutput

/** Client of one ComfyUI server. */
export class ComfyClient {
  private readonly clientId: string

  /** @param options - transport, timing, and failure reporting. */
  constructor(private readonly options: ComfyClientOptions) {
    this.clientId = options.newId()
  }

  /**
   * Store an input image on the server.
   * @param file - name, bytes, and media type.
   * @param signal - cancels the upload.
   * @returns the value to put into a workflow `LoadImage` input.
   * @throws MediaError `MEDIA_PROVIDER_FAILED` when the server is unreachable or rejects the file.
   */
  async upload(file: ComfyUpload, signal: AbortSignal): Promise<string> {
    const boundary = `cantilune-${this.options.newId()}`
    const field = (name: string, value: string): Buffer => Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    )
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${file.name}"\r\nContent-Type: ${file.mediaType}\r\n\r\n`),
      file.bytes,
      Buffer.from('\r\n'),
      field('type', 'input'),
      field('overwrite', 'true'),
      Buffer.from(`--${boundary}--\r\n`),
    ])
    const response = await this.send(
      { method: 'POST', path: '/upload/image', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body },
      signal, 'the image upload',
    )
    if (response.status !== 200) throw failed(`ComfyUI refused the image upload (HTTP ${response.status}).`)
    const stored = this.parse(response, uploaded, 'upload')
    return stored.subfolder === undefined || stored.subfolder === '' ? stored.name : `${stored.subfolder}/${stored.name}`
  }

  /**
   * Run a workflow and download the images of its output node.
   * @param workflow - API-format workflow with every parameter filled.
   * @param output - id of the node whose images are the result.
   * @param maxImages - maximum number of images allowed in the output node.
   * @param signal - stops the call and requests deletion if the workflow is still queued. A running workflow may continue.
   * @returns the images in output order.
   * @throws MediaError `MEDIA_PROVIDER_FAILED` when the server rejects or fails the workflow, times out, or returns no usable image.
   */
  async execute(workflow: Workflow, output: string, maxImages: number, signal: AbortSignal): Promise<readonly ComfyImage[]> {
    signal.throwIfAborted()
    // A caller-generated prompt ID identifies the job if submission loses its acknowledgement.
    let id = this.options.newId()
    const { jobTimeoutMs, now } = this.options
    const expiration = new AbortController()
    const guard = AbortSignal.any([signal, expiration.signal])
    const deadline = now() + jobTimeoutMs
    const expire = (): void => {
      expiration.abort(failed(`The ComfyUI job exceeded its ${jobTimeoutMs} ms time limit.`))
    }
    const timer = setTimeout(expire, jobTimeoutMs)
    const checkDeadline = (): void => {
      if (now() >= deadline) expire()
      guard.throwIfAborted()
    }
    let accepted = false
    let needsCancellation = false
    try {
      const body = Buffer.from(JSON.stringify({ prompt: workflow, client_id: this.clientId, prompt_id: id }))
      checkDeadline()
      needsCancellation = true
      const response = await this.send({ method: 'POST', path: '/prompt', headers: JSON_HEADERS, body }, guard, 'the workflow submission')
      if (response.status !== 200) {
        if (response.status === 400) needsCancellation = false
        throw failed(`ComfyUI rejected the workflow (HTTP ${response.status}). Check the workflow and the server's logs.`)
      }
      id = this.parse(response, submitted, 'submission').prompt_id
      accepted = true
      checkDeadline()
      const entry = await this.finish(id, guard, checkDeadline)
      needsCancellation = false
      if (entry.status?.status_str === 'error') {
        if (entry.status.messages?.some(message => Array.isArray(message) && message[0] === 'execution_interrupted') === true) {
          throw failed('ComfyUI interrupted the workflow.')
        }
        throw failed('ComfyUI failed to execute the workflow. Check the server logs for the failing node.')
      }
      return await this.download(entry, output, maxImages, guard, checkDeadline)
    } catch (error) {
      if (needsCancellation) await this.cancel(id, accepted)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  private async download(
    entry: HistoryEntry, output: string, maxImages: number, signal: AbortSignal, checkDeadline: () => void,
  ): Promise<readonly ComfyImage[]> {
    const files = entry.outputs?.[output]?.images ?? []
    if (files.length === 0) throw failed('The ComfyUI workflow finished without images in its output node.')
    if (files.length > maxImages) throw failed('ComfyUI returned more images than requested.')
    const images: ComfyImage[] = []
    for (const file of files) {
      checkDeadline()
      const mediaType = IMAGE_TYPES[file.filename.slice(file.filename.lastIndexOf('.') + 1).toLowerCase()]
      if (mediaType === undefined) throw failed('ComfyUI returned a file that is not a supported image type.')
      const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })
      const response = await this.send({ method: 'GET', path: `/view?${query.toString()}` }, signal, 'the image download')
      checkDeadline()
      if (response.status !== 200) throw failed(`ComfyUI could not return an output image (HTTP ${response.status}).`)
      images.push({ bytes: response.body, mediaType })
    }
    return images
  }

  private async finish(id: string, signal: AbortSignal, checkDeadline: () => void): Promise<HistoryEntry> {
    const { pollIntervalMs, wait } = this.options
    for (;;) {
      checkDeadline()
      const response = await this.send({ method: 'GET', path: `/history/${encodeURIComponent(id)}` }, signal, 'the job status check')
      checkDeadline()
      if (response.status !== 200) throw failed(`ComfyUI could not report the job status (HTTP ${response.status}).`)
      const entry = this.parse(response, history, 'status')[id]
      if (entry !== undefined) return entry
      try {
        await wait(pollIntervalMs, signal)
      } catch (error) {
        signal.throwIfAborted()
        throw error
      }
    }
  }

  private async cancel(id: string, accepted: boolean): Promise<void> {
    const detached = new AbortController().signal
    const getQueue = async (): Promise<z.infer<typeof queue>> => {
      const response = await this.send({ method: 'GET', path: '/queue' }, detached, 'the queue listing')
      if (response.status !== 200) throw failed(`ComfyUI could not list the queue (HTTP ${response.status}).`)
      return this.parse(response, queue, 'queue')
    }
    const containsJob = (entry: z.infer<typeof queueEntry>): boolean => entry[1] === id
    try {
      let listing = await getQueue()
      const pending = listing.queue_pending.some(containsJob)
      const running = listing.queue_running.some(containsJob)
      if (pending) {
        const body = Buffer.from(JSON.stringify({ delete: [id] }))
        const response = await this.send(
          { method: 'POST', path: '/queue', headers: JSON_HEADERS, body }, detached, 'the cancellation request',
        )
        if (response.status !== 200) throw failed(`ComfyUI refused the cancellation request (HTTP ${response.status}).`)
        listing = await getQueue()
      }
      // Some ComfyUI versions apply /interrupt to whichever workflow is running when the request arrives.
      if (listing.queue_running.some(containsJob)) {
        throw failed('ComfyUI still lists the workflow as running. It may continue on the server.')
      }
      if (listing.queue_pending.some(containsJob)) {
        throw failed('ComfyUI still lists the job after the cancellation request.')
      }
      if (!accepted && !pending && !running) {
        const response = await this.send({ method: 'GET', path: `/history/${encodeURIComponent(id)}` }, detached, 'the cancellation status check')
        if (response.status !== 200 || this.parse(response, history, 'status')[id] === undefined) {
          throw failed('ComfyUI did not confirm whether the workflow was submitted.')
        }
      }
    } catch (error) {
      this.options.warn('media-comfyui: cancellation could not be confirmed. Check the ComfyUI queue before retrying.', error)
    }
  }

  private async send(request: ComfyRequest, signal: AbortSignal, what: string): Promise<ComfyResponse> {
    signal.throwIfAborted()
    try {
      const response = await this.options.transport(request, signal)
      signal.throwIfAborted()
      return response
    } catch (error) {
      signal.throwIfAborted()
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      throw failed(`The ComfyUI server ${timedOut ? 'timed out during' : 'could not be reached for'} ${what}.`, error)
    }
  }

  private parse<T>(response: ComfyResponse, schema: z.ZodType<T>, what: string): T {
    let json: unknown
    try {
      json = JSON.parse(Buffer.from(response.body).toString('utf8'))
    } catch (error) {
      throw failed(`ComfyUI returned an unreadable ${what} response.`, error)
    }
    const parsed = schema.safeParse(json)
    if (!parsed.success) throw failed(`ComfyUI returned an unexpected ${what} response.`, parsed.error)
    return parsed.data
  }
}
