import { afterEach, describe, expect, it } from 'vitest'
import {
  MOCK_LLM_SCRIPT_HEADER,
  parseMockLlmResponseScripts,
  startMockLlmServer,
} from '../src/index.ts'
import type { MockLlmServer, MockLlmServerEvent, MockLlmServerOptions } from '../src/index.ts'

const running: MockLlmServer[] = []

afterEach(async () => {
  await Promise.all(running.splice(0).map(server => server.close()))
})

async function start(options: Partial<MockLlmServerOptions>): Promise<MockLlmServer> {
  const server = await startMockLlmServer({ sequence: ['success'], ...options })
  running.push(server)
  return server
}

/** POST one Messages request, optionally tagged with a script name, and return status plus streamed text. */
async function ask(server: MockLlmServer, script?: string): Promise<{ status: number; text: string; body: string }> {
  const response = await fetch(`${server.baseURL}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...script === undefined ? {} : { [MOCK_LLM_SCRIPT_HEADER]: script },
    },
    body: JSON.stringify({ model: 'mock', messages: [], stream: true }),
  })
  const body = await response.text()
  const text = [...body.matchAll(/"text_delta","text":("(?:[^"\\]|\\.)*")/g)]
    .map(match => JSON.parse(match[1] as string) as string)
    .join('')
  return { status: response.status, text, body }
}

describe('named response scripts', () => {
  it('serves text and structured outputs from the script selected by the request tag', async () => {
    const events: MockLlmServerEvent[] = []
    const server = await start({
      chunkSize: 5,
      successText: 'shared sequence text',
      onEvent: (event) => { events.push(event) },
      scripts: {
        triage: { responses: [{ json: { decisions: [{ eventId: 'e1', act: true }] } }, { text: 'plain triage text' }] },
        summary: { responses: [{ json: ['episode', 1, null, true] }] },
      },
    })

    const first = await ask(server, 'triage')
    const second = await ask(server, 'triage')
    const summary = await ask(server, 'summary')

    expect(JSON.parse(first.text)).toEqual({ decisions: [{ eventId: 'e1', act: true }] })
    expect(second.text).toBe('plain triage text')
    expect(JSON.parse(summary.text)).toEqual(['episode', 1, null, true])
    expect(server.requests.map(({ scriptName, scriptIndex, behavior, outcome }) => ({
      scriptName, scriptIndex, behavior, outcome,
    }))).toEqual([
      { scriptName: 'triage', scriptIndex: 0, behavior: 'success', outcome: 'completed' },
      { scriptName: 'triage', scriptIndex: 1, behavior: 'success', outcome: 'completed' },
      { scriptName: 'summary', scriptIndex: 0, behavior: 'success', outcome: 'completed' },
    ])
    expect(events[0]).toEqual({
      type: 'request', attempt: 1, scriptBehavior: 'success', behavior: 'success', path: '/v1/messages', scriptName: 'triage',
    })
  })

  it('keeps untagged requests on the shared sequence with independent cursors per script', async () => {
    const server = await start({
      sequence: ['success', 'empty'],
      successText: 'shared',
      scripts: { extract: { responses: [{ text: 'fact one' }, { text: 'fact two' }] } },
    })

    expect((await ask(server, 'extract')).text).toBe('fact one')
    expect((await ask(server)).text).toBe('shared')
    expect((await ask(server, 'extract')).text).toBe('fact two')
    expect((await ask(server)).text).toBe('')
    expect(server.requests.map(request => [request.scriptName, request.behavior])).toEqual([
      ['extract', 'success'], [undefined, 'success'], ['extract', 'success'], [undefined, 'empty'],
    ])
    expect(server.requests[1]).not.toHaveProperty('scriptName')
    expect(server.requests[1]).not.toHaveProperty('scriptIndex')
  })

  it('runs a scripted wire fault and then a recovered answer', async () => {
    const server = await start({
      scripts: { triage: { responses: [{ behavior: 'rate_limit' }, { text: '{"decisions":[]}' }] } },
    })

    const limited = await ask(server, 'triage')
    const recovered = await ask(server, 'triage')

    expect(limited.status).toBe(429)
    expect(recovered.text).toBe('{"decisions":[]}')
    expect(server.requests[0]).toMatchObject({ scriptName: 'triage', scriptIndex: 0, behavior: 'rate_limit' })
  })

  it('fails loud on script exhaustion unless the final response repeats', async () => {
    const server = await start({
      scripts: {
        once: { responses: [{ text: 'only' }] },
        forever: { responses: [{ text: 'a' }, { text: 'b' }], repeatLast: true },
      },
    })

    expect((await ask(server, 'once')).text).toBe('only')
    const exhausted = await ask(server, 'once')
    expect(exhausted.status).toBe(500)
    expect(exhausted.body).toContain('MOCK_SCRIPT_EXHAUSTED')
    expect(server.requests[1]).toMatchObject({
      scriptName: 'once', scriptIndex: 1, scriptBehavior: 'script_exhausted', behavior: 'script_exhausted',
    })

    expect([
      (await ask(server, 'forever')).text,
      (await ask(server, 'forever')).text,
      (await ask(server, 'forever')).text,
      (await ask(server, 'forever')).text,
    ]).toEqual(['a', 'b', 'b', 'b'])
    expect(server.requests.at(-1)).toMatchObject({ scriptName: 'forever', scriptIndex: 1 })
  })

  it.each([
    ['an unconfigured name', 'missing'],
    ['an inherited object key', 'constructor'],
    ['the prototype key', '__proto__'],
  ])('rejects %s with HTTP 400 and consumes nothing', async (_label, tag) => {
    const server = await start({ scripts: { known: { responses: [{ text: 'x' }] } } })

    const rejected = await ask(server, tag)

    expect(rejected.status).toBe(400)
    expect(rejected.body).toContain('unknown_test_script')
    expect(server.requests).toEqual([])
    expect((await ask(server, 'known')).text).toBe('x')
  })

  it('rejects a tag when the server has no scripts at all', async () => {
    const server = await start({})

    expect((await ask(server, 'triage')).status).toBe(400)
    expect(server.requests).toEqual([])
  })
})

describe('response script validation', () => {
  it('copies valid scripts, including recorded JSON fixtures', () => {
    const recorded = JSON.parse(
      '{"triage":{"responses":[{"json":{"decisions":[]}},{"text":"t"},{"behavior":"stall"}],"repeatLast":true}}',
    ) as { triage: { responses: Array<{ json: { decisions: string[] } }> } }
    const parsed = parseMockLlmResponseScripts(recorded)

    expect(parsed).toEqual(recorded)
    recorded.triage.responses[0]?.json.decisions.push('late')
    expect(parsed.triage?.responses[0]).toEqual({ json: { decisions: [] } })
    expect(parseMockLlmResponseScripts({})).toEqual({})
  })

  it.each([
    ['scripts that are not an object', [], /scripts must be an object/],
    ['a null scripts value', null, /scripts must be an object/],
    ['an empty script name', { '': { responses: [{ text: 'x' }] } }, /names must not be empty/],
    ['a script that is not an object', { s: 'x' }, /script "s" must be an object/],
    ['an unknown script field', { s: { responses: [{ text: 'x' }], loop: true } }, /unknown field "loop"/],
    ['missing responses', { s: {} }, /non-empty array/],
    ['empty responses', { s: { responses: [] } }, /non-empty array/],
    ['a non-array responses value', { s: { responses: 'x' } }, /non-empty array/],
    ['a non-boolean repeatLast', { s: { responses: [{ text: 'x' }], repeatLast: 'yes' } }, /repeatLast must be a boolean/],
    ['a response that is not an object', { s: { responses: ['x'] } }, /responses\[0\] must be an object/],
    ['a response without a payload', { s: { responses: [{}] } }, /exactly one of/],
    ['a response with two payloads', { s: { responses: [{ text: 'x', json: 1 }] } }, /exactly one of/],
    ['an unknown response field', { s: { responses: [{ body: 'x' }] } }, /unknown field "body"/],
    ['an empty text', { s: { responses: [{ text: '' }] } }, /text must be a non-empty string/],
    ['a non-string text', { s: { responses: [{ text: 1 }] } }, /text must be a non-empty string/],
    ['an unserializable json', { s: { responses: [{ json: undefined }] } }, /JSON-serializable/],
    ['a non-string behavior', { s: { responses: [{ behavior: 1 }] } }, /concrete behavior, got 1/],
    ['the random behavior', { s: { responses: [{ behavior: 'random' }] } }, /concrete behavior, got "random"/],
    ['an unknown behavior', { s: { responses: [{ behavior: 'explode' }] } }, /concrete behavior, got "explode"/],
  ])('rejects %s', (_label, value, message) => {
    expect(() => parseMockLlmResponseScripts(value)).toThrow(message)
  })

  it('fails loud at server start when the scripts option is invalid', async () => {
    await expect(startMockLlmServer({
      sequence: ['success'],
      scripts: { s: { responses: [] } },
    })).rejects.toThrow(/non-empty array/)
  })
})
