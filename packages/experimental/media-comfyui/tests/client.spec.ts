import { describe, expect, it, vi } from 'vitest'
import { MediaError } from '@moonweaveai/dsh-experimental-media'
import { ComfyClient, type ComfyClientOptions } from '../src/client.ts'
import type { ComfyTransport } from '../src/transport.ts'
import { bodyJson, recorded, replay, type Exchange } from './support/replay.ts'

const ID = '5a1d7a4e-9c0b-4b1f-8f43-0c2f1e6a7b11'
const WORKFLOW = { 9: { class_type: 'SaveImage', inputs: { images: ['8', 0] } } }

interface Built {
  readonly client: ComfyClient
  readonly waits: number[]
  readonly warn: ReturnType<typeof vi.fn>
}

function build(transport: ComfyTransport, overrides: Partial<ComfyClientOptions> = {}): Built {
  let time = 0
  const waits: number[] = []
  const warn = vi.fn()
  let ids = 0
  const client = new ComfyClient({
    transport, pollIntervalMs: 1000, jobTimeoutMs: 5000, now: () => time,
    wait: (ms) => { time += ms; waits.push(ms); return Promise.resolve() },
    newId: () => `id${++ids}`, warn, ...overrides,
  })
  return { client, waits, warn }
}

const reply = (method: 'GET' | 'POST', path: string, status: number, json: unknown): Exchange => ({ request: { method, path }, response: { status, json } })
const submitted = reply('POST', '/prompt', 200, { prompt_id: ID })
const history = (json: unknown): Exchange => reply('GET', `/history/${ID}`, 200, json)
const finished = (outputs: unknown, status: unknown = { status_str: 'success' }): Exchange => history({ [ID]: { outputs, status } })
const signal = (): AbortSignal => new AbortController().signal

async function failure(promise: Promise<unknown>): Promise<MediaError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(MediaError)
  expect(error).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
  return error as MediaError
}

describe('recorded text-to-image exchange', () => {
  it('submits, polls until the history entry appears, and downloads both images', async () => {
    const recording = replay(recorded('text-to-image.json'))
    const { client, waits } = build(recording.transport)
    const images = await client.execute(WORKFLOW, '9', signal())
    expect(images.map(image => image.mediaType)).toEqual(['image/png', 'image/png'])
    expect(Buffer.from(images[0]?.bytes as Uint8Array).subarray(1, 4).toString()).toBe('PNG')
    expect(images[0]?.bytes).not.toEqual(images[1]?.bytes)
    expect(waits).toEqual([1000, 1000])
    expect(recording.remaining()).toBe(0)
    const submit = bodyJson(recording.requests[0])
    expect(submit.prompt).toEqual(WORKFLOW)
    expect(submit.client_id).toBe('id1')
  })
})

describe('upload', () => {
  it('posts a multipart form and returns the stored name', async () => {
    const recording = replay(recorded('image-to-image.json').slice(0, 1))
    const { client } = build(recording.transport)
    const name = await client.upload({ name: 'in.png', bytes: Buffer.from('PIXELS'), mediaType: 'image/png' }, signal())
    expect(name).toBe('input-image.png')
    const request = recording.requests[0]
    expect(request?.headers?.['content-type']).toBe('multipart/form-data; boundary=cantilune-id2')
    const text = Buffer.from(request?.body as Uint8Array).toString('latin1')
    expect(text).toContain('name="image"; filename="in.png"')
    expect(text).toContain('Content-Type: image/png\r\n\r\nPIXELS\r\n')
    expect(text).toContain('name="type"\r\n\r\ninput')
    expect(text).toContain('name="overwrite"\r\n\r\ntrue')
    expect(text.endsWith('--cantilune-id2--\r\n')).toBe(true)
  })

  it('prefixes a subfolder', async () => {
    const recording = replay(recorded('inpainting.json').slice(1, 2))
    expect(await build(recording.transport).client.upload({ name: 'm.png', bytes: Buffer.from('M'), mediaType: 'image/png' }, signal())).toBe('masks/input-mask.png')
  })

  it('maps a refusal, unreadable JSON, and an unexpected shape to provider failures', async () => {
    const file = { name: 'in.png', bytes: Buffer.from('P'), mediaType: 'image/png' }
    const refused = build(replay([reply('POST', '/upload/image', 413, {})]).transport)
    expect((await failure(refused.client.upload(file, signal()))).message).toBe('ComfyUI refused the image upload (HTTP 413).')
    const unreadable = build(() => Promise.resolve({ status: 200, body: Buffer.from('<html>') }))
    expect((await failure(unreadable.client.upload(file, signal()))).message).toBe('ComfyUI returned an unreadable upload response.')
    const unexpected = build(replay([reply('POST', '/upload/image', 200, { name: 3 })]).transport)
    expect((await failure(unexpected.client.upload(file, signal()))).message).toBe('ComfyUI returned an unexpected upload response.')
  })
})

describe('workflow failures', () => {
  it('reports the server validation error and its node error without a Host path', async () => {
    const { client } = build(replay(recorded('rejected-workflow.json')).transport)
    const error = await failure(client.execute(WORKFLOW, '9', signal()))
    expect(error.message).toContain('ComfyUI rejected the workflow (HTTP 400): Prompt outputs failed validation: Value not in list: ckpt_name')
  })

  it('keeps the rejection text short and tolerates bodies it cannot read', async () => {
    const long = build(replay([reply('POST', '/prompt', 400, { error: { message: 'x'.repeat(1000) } })]).transport)
    const longError = await failure(long.client.execute(WORKFLOW, '9', signal()))
    expect(longError.message.length).toBeLessThan(400)
    expect(longError.message).toMatch(/\.\.\.$/u)
    const text = build(() => Promise.resolve({ status: 500, body: Buffer.from('boom') }))
    expect((await failure(text.client.execute(WORKFLOW, '9', signal()))).message).toBe('ComfyUI rejected the workflow (HTTP 500): no detail.')
    expect(text.warn).toHaveBeenCalledOnce()
    const shape = build(replay([reply('POST', '/prompt', 400, { error: 'plain' })]).transport)
    expect((await failure(shape.client.execute(WORKFLOW, '9', signal()))).message).toBe('ComfyUI rejected the workflow (HTTP 400): no detail.')
    const bare = build(replay([reply('POST', '/prompt', 400, { node_errors: { 4: {} }, error: { message: 'bad' } })]).transport)
    expect((await failure(bare.client.execute(WORKFLOW, '9', signal()))).message).toBe('ComfyUI rejected the workflow (HTTP 400): bad')
    const empty = build(replay([reply('POST', '/prompt', 400, { node_errors: {} })]).transport)
    expect((await failure(empty.client.execute(WORKFLOW, '9', signal()))).message).toBe('ComfyUI rejected the workflow (HTTP 400): no detail.')
  })

  it('reports the exception message of a failed execution', async () => {
    const { client } = build(replay(recorded('execution-error.json')).transport)
    const error = await failure(client.execute(WORKFLOW, '9', signal()))
    expect(error.message).toBe('ComfyUI failed the workflow: KSampler: CUDA out of memory. Tried to allocate 2.00 GiB')
    expect(error.message).not.toContain('traceback')
  })

  it.each([
    ['an exception without a node type', [['execution_error', { exception_message: 'bad' }]], 'ComfyUI failed the workflow: bad'],
    ['an interruption', [['execution_interrupted', { prompt_id: ID }]], 'ComfyUI failed the workflow: the job was interrupted on the server.'],
    ['messages without detail', [['execution_start', { prompt_id: ID }], 'text', ['execution_error', 'oops'], ['execution_error', {}]], 'ComfyUI failed the workflow: no detail.'],
    ['no messages', undefined, 'ComfyUI failed the workflow: no detail.'],
  ])('describes %s', async (_label, messages, expected) => {
    const { client } = build(replay([submitted, finished({}, { status_str: 'error', messages })]).transport)
    expect((await failure(client.execute(WORKFLOW, '9', signal()))).message).toBe(expected)
  })

  it('fails when the output node has no images or an unsupported file', async () => {
    const none = build(replay([submitted, finished({})]).transport)
    expect((await failure(none.client.execute(WORKFLOW, '9', signal()))).message).toBe('The ComfyUI workflow finished without images in its output node.')
    const noOutputs = build(replay([submitted, history({ [ID]: {} })]).transport)
    expect((await failure(noOutputs.client.execute(WORKFLOW, '9', signal()))).message).toContain('without images')
    const video = build(replay([submitted, finished({ 9: { images: [{ filename: 'out.mp4', subfolder: '', type: 'output' }] } })]).transport)
    expect((await failure(video.client.execute(WORKFLOW, '9', signal()))).message).toBe('ComfyUI returned a file that is not a supported image type.')
    const bare = build(replay([submitted, finished({ 9: { images: [{ filename: 'noextension', subfolder: '', type: 'output' }] } })]).transport)
    await failure(bare.client.execute(WORKFLOW, '9', signal()))
  })

  it('maps every image extension to its media type and sends the file location', async () => {
    const files = ['a.PNG', 'b.jpg', 'c.jpeg', 'd.webp', 'e.gif'].map(filename => ({ filename, subfolder: 'sub dir', type: 'output' }))
    const views = files.map(file => reply('GET', `/view?filename=${file.filename}&subfolder=sub+dir&type=output`, 200, {}))
    const recording = replay([submitted, finished({ 9: { images: files } }), ...views])
    const images = await build(recording.transport).client.execute(WORKFLOW, '9', signal())
    expect(images.map(image => image.mediaType)).toEqual(['image/png', 'image/jpeg', 'image/jpeg', 'image/webp', 'image/gif'])
  })

  it('fails on non-200 answers and unreadable bodies at every step', async () => {
    const file = { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } }
    const cases: [Exchange[], string][] = [
      [[submitted, reply('GET', `/history/${ID}`, 502, {})], 'ComfyUI could not report the job status (HTTP 502).'],
      [[submitted, finished(file), reply('GET', '/view?filename=a.png&subfolder=&type=output', 404, {})], 'ComfyUI could not return an output image (HTTP 404).'],
      [[reply('POST', '/prompt', 200, { prompt_id: '' })], 'ComfyUI returned an unexpected submission response.'],
      [[submitted, history([])], 'ComfyUI returned an unexpected status response.'],
    ]
    for (const [exchanges, message] of cases) {
      expect((await failure(build(replay(exchanges).transport).client.execute(WORKFLOW, '9', signal()))).message).toBe(message)
    }
  })
})

describe('transport failures and cancellation', () => {
  it('reports an unreachable server and a request timeout without the transport detail', async () => {
    const down = build(() => Promise.reject(new Error('relay: ECONNREFUSED 10.0.0.5')))
    const downError = await failure(down.client.execute(WORKFLOW, '9', signal()))
    expect(downError.message).toBe('The ComfyUI server could not be reached for the workflow submission.')
    expect(downError.cause).toBeInstanceOf(Error)
    const timeout = Object.assign(new Error('slow'), { name: 'TimeoutError' })
    expect((await failure(build(() => Promise.reject(timeout)).client.execute(WORKFLOW, '9', signal()))).message).toBe('The ComfyUI server timed out during the workflow submission.')
    // A transport may reject with a non-Error value; the client still reports an unreachable server.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    expect((await failure(build(() => Promise.reject('plain')).client.execute(WORKFLOW, '9', signal()))).message).toContain('could not be reached')
  })

  it('rethrows the abort reason instead of a provider failure', async () => {
    const controller = new AbortController()
    const { client } = build(() => { controller.abort(new Error('caller stopped')); return Promise.reject(new Error('socket closed')) })
    await expect(client.execute(WORKFLOW, '9', controller.signal)).rejects.toThrow('caller stopped')
  })

  it('removes a queued job from the queue when the job times out', async () => {
    const recording = replay([
      submitted, history({}), history({}), history({}), history({}), history({}), history({}),
      reply('GET', '/queue', 200, { queue_running: [], queue_pending: [[4, ID, {}, {}, ['9']]] }),
      reply('POST', '/queue', 200, {}),
    ])
    const { client, waits } = build(recording.transport)
    expect((await failure(client.execute(WORKFLOW, '9', signal()))).message).toBe('The ComfyUI job did not finish within 5 seconds and was cancelled.')
    expect(waits).toEqual([1000, 1000, 1000, 1000, 1000])
    expect(bodyJson(recording.requests.at(-1))).toEqual({ delete: [ID] })
    expect(recording.remaining()).toBe(0)
  })

  it('interrupts a running job when the caller aborts while it waits', async () => {
    const controller = new AbortController()
    const recording = replay([
      submitted, history({}),
      reply('GET', '/queue', 200, { queue_running: [[3, 'other', {}], [4, ID, {}]], queue_pending: [] }),
      reply('POST', '/interrupt', 200, {}),
    ])
    const { client } = build(recording.transport, { wait: (_ms, waitSignal) => { controller.abort(new Error('user cancelled')); return Promise.reject(waitSignal.reason as Error) } })
    await expect(client.execute(WORKFLOW, '9', controller.signal)).rejects.toThrow('user cancelled')
    expect(recording.requests.map(request => `${request.method} ${request.path}`)).toEqual(['POST /prompt', `GET /history/${ID}`, 'GET /queue', 'POST /interrupt'])
    expect(bodyJson(recording.requests.at(-1))).toEqual({ prompt_id: ID })
  })

  it('cancels with a signal the caller cannot abort, and also stops before the first status check', async () => {
    const controller = new AbortController()
    const seen: AbortSignal[] = []
    const transport: ComfyTransport = (request, requestSignal) => {
      seen.push(requestSignal)
      if (request.path === '/prompt') {
        controller.abort(new Error('early'))
        return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ prompt_id: ID })) })
      }
      return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ queue_running: [], queue_pending: [] })) })
    }
    await expect(build(transport).client.execute(WORKFLOW, '9', controller.signal)).rejects.toThrow('early')
    expect(seen[0]?.aborted).toBe(true)
    expect(seen.at(-1)?.aborted).toBe(false)
  })

  it('reports a cancellation that fails and still throws the original error', async () => {
    const transport: ComfyTransport = (request) => {
      if (request.path === '/prompt') return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ prompt_id: ID })) })
      if (request.path === '/queue') return Promise.resolve({ status: 200, body: Buffer.from('{"queue_running":"bad"}') })
      return Promise.reject(new Error('server gone'))
    }
    const { client, warn } = build(transport)
    expect((await failure(client.execute(WORKFLOW, '9', signal()))).message).toBe('The ComfyUI server could not be reached for the job status check.')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be cancelled'), expect.anything())
  })
})
