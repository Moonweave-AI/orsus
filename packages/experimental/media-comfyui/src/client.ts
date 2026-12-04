/**
 * ComfyUI HTTP API client: image upload, workflow submission, completion polling, output download, and cancellation.
 * Every failure is a typed {@link MediaError}; messages carry the server's short error text and no Host path.
 * @module @moonweaveai/dsh-experimental-media-comfyui/client
 */

import { MediaError, type ProviderImageOutput } from '@moonweaveai/dsh-experimental-media'
import { z } from 'zod'
import type { ComfyResponse, ComfyTransport } from './transport.ts'
import type { Workflow } from './template.ts'

/** Longest server-supplied text kept in an error message, in characters. */
const MAX_DETAIL_CHARS = 300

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
  /** Milliseconds a job may take before it is cancelled. */
  readonly jobTimeoutMs: number
  /** Epoch milliseconds; the job deadline is measured on it. */
  readonly now: () => number
  /** Resolves after the delay and rejects when the signal aborts. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<unknown>
  /** Mints the unique part of the client id and upload boundary. */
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
const queue = z.object({ queue_running: z.array(z.array(z.unknown())).default([]) })
const rejection = z.object({
  error: z.object({ message: z.string().optional(), type: z.string().optional() }).optional(),
  node_errors: z.record(z.string(), z.object({
    errors: z.array(z.object({ message: z.string().optional(), details: z.string().optional() })).optional(),
  })).optional(),
})

type HistoryEntry = z.infer<typeof historyEntry>

function failed(message: string, cause?: unknown): MediaError {
  return new MediaError('MEDIA_PROVIDER_FAILED', message, undefined, cause === undefined ? undefined : { cause })
}

function clip(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > MAX_DETAIL_CHARS ? `${flat.slice(0, MAX_DETAIL_CHARS)}...` : flat
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
   * @param signal - cancels the job; the server job is cancelled too.
   * @returns the images in output order.
   * @throws MediaError `MEDIA_PROVIDER_FAILED` when the server rejects or fails the workflow, times out, or returns no usable image.
   */
  async execute(workflow: Workflow, output: string, signal: AbortSignal): Promise<readonly ComfyImage[]> {
    const id = await this.submit(workflow, signal)
    let entry: HistoryEntry
    try {
      entry = await this.finish(id, signal)
    } catch (error) {
      await this.cancel(id)
      throw error
    }
    if (entry.status?.status_str === 'error') throw failed(`ComfyUI failed the workflow: ${this.executionDetail(entry)}`)
    const files = entry.outputs?.[output]?.images ?? []
    if (files.length === 0) throw failed('The ComfyUI workflow finished without images in its output node.')
    const images: ComfyImage[] = []
    for (const file of files) {
      const mediaType = IMAGE_TYPES[file.filename.slice(file.filename.lastIndexOf('.') + 1).toLowerCase()]
      if (mediaType === undefined) throw failed('ComfyUI returned a file that is not a supported image type.')
      const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })
      const response = await this.send({ method: 'GET', path: `/view?${query.toString()}` }, signal, 'the image download')
      if (response.status !== 200) throw failed(`ComfyUI could not return an output image (HTTP ${response.status}).`)
      images.push({ bytes: response.body, mediaType })
    }
    return images
  }

  private async submit(workflow: Workflow, signal: AbortSignal): Promise<string> {
    const body = Buffer.from(JSON.stringify({ prompt: workflow, client_id: this.clientId }))
    const response = await this.send(
      { method: 'POST', path: '/prompt', headers: { 'content-type': 'application/json' }, body }, signal, 'the workflow submission',
    )
    if (response.status !== 200) throw failed(`ComfyUI rejected the workflow (HTTP ${response.status}): ${this.rejectionDetail(response)}`)
    return this.parse(response, submitted, 'submission').prompt_id
  }

  private async finish(id: string, signal: AbortSignal): Promise<HistoryEntry> {
    const { jobTimeoutMs, pollIntervalMs, now, wait } = this.options
    const deadline = now() + jobTimeoutMs
    for (;;) {
      signal.throwIfAborted()
      const response = await this.send({ method: 'GET', path: `/history/${encodeURIComponent(id)}` }, signal, 'the job status check')
      if (response.status !== 200) throw failed(`ComfyUI could not report the job status (HTTP ${response.status}).`)
      const entry = this.parse(response, history, 'status')[id]
      if (entry !== undefined) return entry
      if (now() >= deadline) throw failed(`The ComfyUI job did not finish within ${Math.round(jobTimeoutMs / 1000)} seconds and was cancelled.`)
      await wait(pollIntervalMs, signal)
    }
  }

  /** Stop the server job: interrupt it when it runs, otherwise remove it from the queue. Failures are reported, not thrown. */
  private async cancel(id: string): Promise<void> {
    const detached = new AbortController().signal
    const json = { 'content-type': 'application/json' }
    try {
      const listing = await this.send({ method: 'GET', path: '/queue' }, detached, 'the queue listing')
      const running = this.parse(listing, queue, 'queue').queue_running.some(entry => entry[1] === id)
      await (running
        ? this.send({ method: 'POST', path: '/interrupt', headers: json, body: Buffer.from(JSON.stringify({ prompt_id: id })) }, detached, 'the interrupt')
        : this.send({ method: 'POST', path: '/queue', headers: json, body: Buffer.from(JSON.stringify({ delete: [id] })) }, detached, 'the queue removal'))
    } catch (error) {
      this.options.warn('media-comfyui: the ComfyUI job could not be cancelled and may keep running on the server.', error)
    }
  }

  private async send(request: Parameters<ComfyTransport>[0], signal: AbortSignal, what: string): Promise<ComfyResponse> {
    try {
      return await this.options.transport(request, signal)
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

  private rejectionDetail(response: ComfyResponse): string {
    let json: unknown
    try {
      json = JSON.parse(Buffer.from(response.body).toString('utf8'))
    } catch (error) {
      this.options.warn('media-comfyui: the rejection body is not JSON.', error)
      return 'no detail.'
    }
    const parsed = rejection.safeParse(json)
    if (!parsed.success) return 'no detail.'
    const first = Object.values(parsed.data.node_errors ?? {}).flatMap(node => node.errors ?? [])[0]
    const parts = [parsed.data.error?.message, first?.message, first?.details].filter((part): part is string => part !== undefined && part !== '')
    return parts.length === 0 ? 'no detail.' : clip(parts.join(': '))
  }

  private executionDetail(entry: HistoryEntry): string {
    for (const message of entry.status?.messages ?? []) {
      if (!Array.isArray(message) || !isRecord(message[1])) continue
      const detail = message[1]
      if (message[0] === 'execution_error' && typeof detail.exception_message === 'string') {
        return clip(`${typeof detail.node_type === 'string' ? `${detail.node_type}: ` : ''}${detail.exception_message}`)
      }
      if (message[0] === 'execution_interrupted') return 'the job was interrupted on the server.'
    }
    return 'no detail.'
  }
}
