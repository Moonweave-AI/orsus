import { describe, expect, it, vi } from 'vitest'
import { MediaError } from '@moonweaveai/cantilune-experimental-media'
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
const listing = (running: unknown[] = [], pending: unknown[] = []): Exchange =>
  reply('GET', '/queue', 200, { queue_running: running, queue_pending: pending })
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
    const images = await client.execute(WORKFLOW, '9', 5, signal())
    expect(images.map(image => image.mediaType)).toEqual(['image/png', 'image/png'])
    expect(Buffer.from(images[0]?.bytes as Uint8Array).subarray(1, 4).toString()).toBe('PNG')
    expect(images[0]?.bytes).not.toEqual(images[1]?.bytes)
    expect(waits).toEqual([1000, 1000])
    expect(recording.remaining()).toBe(0)
    const submit = bodyJson(recording.requests[0])
    expect(submit.prompt).toEqual(WORKFLOW)
    expect(submit.client_id).toBe('id1')
    expect(submit.prompt_id).toBe('id2')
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
  it('excludes server validation text, Host paths, and credentials from the provider error', async () => {
    const hostPath = '/Users/alice/checkpoints/private.safetensors'
    const credential = 'secret-cookie-value'
    const recording = replay([reply('POST', '/prompt', 400, {
      error: { message: `Prompt validation: Cookie: session=${credential}`, type: hostPath },
      node_errors: { 4: { errors: [{ message: credential, details: hostPath }] } },
    })])
    const error = await failure(build(recording.transport).client.execute(WORKFLOW, '9', 1, signal()))
    expect(error.message).toBe("ComfyUI rejected the workflow (HTTP 400). Check the workflow and the server's logs.")
    expect(error.message).not.toContain(hostPath)
    expect(error.message).not.toContain(credential)
    expect(recording.remaining()).toBe(0)
  })

  it('excludes execution diagnostics, Host paths, and credentials from the provider error', async () => {
    const hostPath = 'C:\\Users\\Alice\\private.safetensors'
    const credential = 'bearer-credential-value'
    const status = { status_str: 'error', messages: [['execution_error', {
      node_type: credential, exception_message: `Could not load ${hostPath} with token ${credential}`,
    }]] }
    const { client } = build(replay([submitted, finished({}, status)]).transport)
    const error = await failure(client.execute(WORKFLOW, '9', 1, signal()))
    expect(error.message).toBe('ComfyUI failed to execute the workflow. Check the server logs for the failing node.')
    expect(error.message).not.toContain(hostPath)
    expect(error.message).not.toContain(credential)
  })

  it('reports the same safe failure for unreadable rejection bodies', async () => {
    const transport: ComfyTransport = () => Promise.resolve({ status: 400, body: Buffer.from('boom') })
    const error = await failure(build(transport).client.execute(WORKFLOW, '9', 1, signal()))
    expect(error.message).toBe("ComfyUI rejected the workflow (HTTP 400). Check the workflow and the server's logs.")
  })

  it('reports a known execution interruption', async () => {
    const { client } = build(replay([submitted, finished({}, {
      status_str: 'error', messages: [['execution_interrupted', { prompt_id: ID }]],
    })]).transport)
    expect((await failure(client.execute(WORKFLOW, '9', 1, signal()))).message).toBe('ComfyUI interrupted the workflow.')
  })

  it('fails when the output node has no images or an unsupported file', async () => {
    const none = build(replay([submitted, finished({})]).transport)
    expect((await failure(none.client.execute(WORKFLOW, '9', 5, signal()))).message).toBe('The ComfyUI workflow finished without images in its output node.')
    const noOutputs = build(replay([submitted, history({ [ID]: {} })]).transport)
    expect((await failure(noOutputs.client.execute(WORKFLOW, '9', 5, signal()))).message).toContain('without images')
    const video = build(replay([submitted, finished({ 9: { images: [{ filename: 'out.mp4', subfolder: '', type: 'output' }] } })]).transport)
    expect((await failure(video.client.execute(WORKFLOW, '9', 5, signal()))).message).toBe('ComfyUI returned a file that is not a supported image type.')
    const bare = build(replay([submitted, finished({ 9: { images: [{ filename: 'noextension', subfolder: '', type: 'output' }] } })]).transport)
    await failure(bare.client.execute(WORKFLOW, '9', 5, signal()))
  })

  it('maps every image extension to its media type and sends the file location', async () => {
    const files = ['a.PNG', 'b.jpg', 'c.jpeg', 'd.webp', 'e.gif'].map(filename => ({ filename, subfolder: 'sub dir', type: 'output' }))
    const views = files.map(file => reply('GET', `/view?filename=${file.filename}&subfolder=sub+dir&type=output`, 200, {}))
    const recording = replay([submitted, finished({ 9: { images: files } }), ...views])
    const images = await build(recording.transport).client.execute(WORKFLOW, '9', 5, signal())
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
      expect((await failure(build(replay(exchanges).transport).client.execute(WORKFLOW, '9', 5, signal()))).message).toBe(message)
    }
  })
})

describe('transport failures and cancellation', () => {
  it('reports an unreachable server and a request timeout without the transport detail', async () => {
    const down = build(() => Promise.reject(new Error('relay: ECONNREFUSED 10.0.0.5')))
    const downError = await failure(down.client.execute(WORKFLOW, '9', 5, signal()))
    expect(downError.message).toBe('The ComfyUI server could not be reached for the workflow submission.')
    expect(downError.cause).toBeInstanceOf(Error)
    const timeout = Object.assign(new Error('slow'), { name: 'TimeoutError' })
    expect((await failure(build(() => Promise.reject(timeout)).client.execute(WORKFLOW, '9', 5, signal()))).message).toBe('The ComfyUI server timed out during the workflow submission.')
    // A transport may reject with a non-Error value; the client still reports an unreachable server.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    expect((await failure(build(() => Promise.reject('plain')).client.execute(WORKFLOW, '9', 5, signal()))).message).toContain('could not be reached')
  })

  it('rethrows the abort reason instead of a provider failure', async () => {
    const controller = new AbortController()
    const { client } = build(() => { controller.abort(new Error('caller stopped')); return Promise.reject(new Error('socket closed')) })
    await expect(client.execute(WORKFLOW, '9', 5, controller.signal)).rejects.toThrow('caller stopped')
  })

  it('removes a queued job from the queue when the job times out', async () => {
    const recording = replay([
      submitted, history({}), history({}), history({}), history({}), history({}),
      listing([], [[4, ID, {}, {}, ['9']]]), reply('POST', '/queue', 200, {}), listing(),
    ])
    const { client, waits } = build(recording.transport)
    expect((await failure(client.execute(WORKFLOW, '9', 5, signal()))).message).toBe('The ComfyUI job exceeded its 5000 ms time limit.')
    expect(waits).toEqual([1000, 1000, 1000, 1000, 1000])
    expect(bodyJson(recording.requests.find(request => request.method === 'POST' && request.path === '/queue'))).toEqual({ delete: [ID] })
    expect(recording.remaining()).toBe(0)
  })

  it('warns about a running workflow when the caller aborts while waiting', async () => {
    const controller = new AbortController()
    const recording = replay([
      submitted, history({}),
      listing([[4, ID, {}]], [[5, 'other', {}]]),
    ])
    const { client, warn } = build(recording.transport, { wait: (_ms, waitSignal) => { controller.abort(new Error('user cancelled')); return Promise.reject(waitSignal.reason as Error) } })
    await expect(client.execute(WORKFLOW, '9', 5, controller.signal)).rejects.toThrow('user cancelled')
    expect(recording.requests.map(request => `${request.method} ${request.path}`)).toEqual(['POST /prompt', `GET /history/${ID}`, 'GET /queue'])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('cancellation could not be confirmed'),
      expect.objectContaining({ code: 'MEDIA_PROVIDER_FAILED', message: 'ComfyUI still lists the workflow as running. It may continue on the server.' }),
    )
  })

  it('cancels an accepted job by the posted prompt id when submission loses its response', async () => {
    const controller = new AbortController()
    const afterSubmit = replay([
      listing([], [[4, 'id2']]), reply('POST', '/queue', 200, {}), listing(),
    ])
    const transport: ComfyTransport = (request, requestSignal) => {
      if (request.path === '/prompt') {
        expect(bodyJson(request).prompt_id).toBe('id2')
        controller.abort(new Error('submission acknowledgement lost'))
        return Promise.reject(new Error('socket closed'))
      }
      expect(requestSignal.aborted).toBe(false)
      return afterSubmit.transport(request, requestSignal)
    }
    const { client, warn } = build(transport)
    await expect(client.execute(WORKFLOW, '9', 1, controller.signal)).rejects.toThrow('submission acknowledgement lost')
    expect(afterSubmit.remaining()).toBe(0)
    expect(bodyJson(afterSubmit.requests[1])).toEqual({ delete: ['id2'] })
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves the next job alone when a queued workflow starts before removal', async () => {
    const recording = replay([
      submitted, reply('GET', `/history/${ID}`, 502, {}),
      listing([], [[4, ID]]), reply('POST', '/queue', 200, {}),
      listing([[4, ID]], [[5, 'other']]),
    ])
    const interrupted: string[] = []
    const transport: ComfyTransport = (request, guard) => {
      if (request.path === '/interrupt') {
        // The listed workflow finishes before the global interrupt reaches the server.
        interrupted.push('other')
        return Promise.resolve({ status: 200, body: Buffer.from('{}') })
      }
      return recording.transport(request, guard)
    }
    const { client, warn } = build(transport)
    expect((await failure(client.execute(WORKFLOW, '9', 1, signal()))).message)
      .toBe('ComfyUI could not report the job status (HTTP 502).')
    expect(recording.remaining()).toBe(0)
    expect(bodyJson(recording.requests[3])).toEqual({ delete: [ID] })
    expect(interrupted).toEqual([])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('cancellation could not be confirmed'),
      expect.objectContaining({ code: 'MEDIA_PROVIDER_FAILED', message: 'ComfyUI still lists the workflow as running. It may continue on the server.' }),
    )
  })

  it('reports an HTTP 500 during queue removal without claiming cancellation', async () => {
    const recording = replay([submitted, history({}), listing([], [[4, ID]]), reply('POST', '/queue', 500, {})])
    const { client, warn } = build(recording.transport, { jobTimeoutMs: 1000 })
    const error = await failure(client.execute(WORKFLOW, '9', 1, signal()))
    expect(error.message).toBe('The ComfyUI job exceeded its 1000 ms time limit.')
    expect(recording.remaining()).toBe(0)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cancellation could not be confirmed'),
      expect.objectContaining({ code: 'MEDIA_PROVIDER_FAILED', message: expect.stringContaining('HTTP 500') as string }),
    )
  })

  it('warns when a lost submission cannot be found in the queue or history', async () => {
    const recording = replay([listing(), reply('GET', '/history/id2', 200, {})])
    const { client, warn } = build((request, guard) => request.path === '/prompt'
      ? Promise.reject(new Error('submission acknowledgement lost'))
      : recording.transport(request, guard))
    expect((await failure(client.execute(WORKFLOW, '9', 1, signal()))).message).toContain('workflow submission')
    expect(recording.remaining()).toBe(0)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cancellation could not be confirmed'),
      expect.objectContaining({ message: 'ComfyUI did not confirm whether the workflow was submitted.' }),
    )
  })

  it('reports a cancellation that fails and still throws the original error', async () => {
    const transport: ComfyTransport = (request) => {
      if (request.path === '/prompt') return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ prompt_id: ID })) })
      if (request.path === '/queue') return Promise.resolve({ status: 200, body: Buffer.from('{"queue_running":"bad"}') })
      return Promise.reject(new Error('server gone'))
    }
    const { client, warn } = build(transport)
    expect((await failure(client.execute(WORKFLOW, '9', 5, signal()))).message).toBe('The ComfyUI server could not be reached for the job status check.')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cancellation could not be confirmed'), expect.anything())
  })
})

describe('submission-to-download deadline', () => {
  const file = { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } }
  const view = '/view?filename=a.png&subfolder=&type=output'
  const completed = [submitted, finished(file), reply('GET', view, 200, {})]

  it.each(['/prompt', `/history/${ID}`, view])('rejects a successful response arriving past the deadline at %s', async (path) => {
    let time = 0
    const recording = replay(completed)
    const transport: ComfyTransport = (request, guard) => {
      if (request.path === '/queue') return replay([listing()]).transport(request, guard)
      if (request.path === path) time = 1001
      return recording.transport(request, guard)
    }
    const { client } = build(transport, { now: () => time, jobTimeoutMs: 1000 })
    expect((await failure(client.execute(WORKFLOW, '9', 1, signal()))).message)
      .toBe('The ComfyUI job exceeded its 1000 ms time limit.')
    expect(recording.requests.at(-1)?.path).toBe(path)
  })

  it('aborts an in-flight download at the job deadline', async () => {
    vi.useFakeTimers()
    try {
      const recording = replay(completed.slice(0, 2))
      const downloading = Promise.withResolvers<AbortSignal>()
      const transport: ComfyTransport = (request, guard) => request.path === view
        ? new Promise((_resolve, reject) => {
          guard.addEventListener('abort', () => { reject(new Error('stream closed')) }, { once: true })
          downloading.resolve(guard)
        })
        : recording.transport(request, guard)
      const { client } = build(transport, { jobTimeoutMs: 1000 })
      const execution = client.execute(WORKFLOW, '9', 1, signal())
      const assertion = expect(execution).rejects.toMatchObject({
        code: 'MEDIA_PROVIDER_FAILED', message: 'The ComfyUI job exceeded its 1000 ms time limit.',
      })
      const guard = await downloading.promise
      await vi.advanceTimersByTimeAsync(1000)
      // Fail promptly on a regression even if the transfer would otherwise wait forever.
      expect(guard.aborted).toBe(true)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})
