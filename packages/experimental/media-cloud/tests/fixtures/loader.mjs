/** Boot the published plugins under Node with recorded HTTP responses. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { solidPng } from '@moonweaveai/cantilune-experimental-media/replay'
import Include from '../../../../../vendor/include/lib/index.js'
import Loader from '../../../../../vendor/loader/lib/index.js'
import { Session, SessionId } from '../../../../core/session/lib/index.js'

const runs = {
  openai: {
    base: 'https://api.openai.com/v1', fixture: 'openai-generate.json', model: 'gpt-image-1',
    header: 'authorization', auth: 'Bearer ', size: '1024x1024', count: 2,
  },
  google: {
    base: 'https://generativelanguage.googleapis.com/v1beta', fixture: 'google-imagen.json', model: 'imagen-4.0-generate-001',
    header: 'x-goog-api-key', auth: '', size: '1408x768', count: 2,
  },
  bfl: {
    base: 'https://api.bfl.ai/v1', fixture: 'bfl-direct.json', model: 'flux-pro-1.1',
    header: 'x-key', auth: '', size: '1024x1024', count: 1,
  },
}
const provider = process.argv[2]
const run = runs[provider]
assert.ok(run, 'a provider case is required')
const exchanges = JSON.parse(await readFile(new URL(run.fixture, import.meta.url), 'utf8')).exchanges
const image = solidPng(2, 2, [25, 50, 75])
const image2 = solidPng(2, 2, [75, 50, 25])
const fakeKey = 'loader-smoke-test-key'
globalThis.fetch = async (url, init) => {
  const exchange = exchanges.shift()
  assert.ok(exchange, 'unexpected outbound request')
  const { request, response } = exchange
  const target = request.path.startsWith('https:') ? request.path : run.base + request.path
  assert.equal(url, target)
  assert.equal(init.method, request.method)
  const expectedAuth = response.bodyBase64 === undefined ? run.auth + fakeKey : undefined
  assert.equal(init.headers[run.header], expectedAuth)
  const body = response.json === undefined ? image : JSON.stringify(response.json)
    .replaceAll('{{png}}', Buffer.from(image).toString('base64'))
    .replaceAll('{{png2}}', Buffer.from(image2).toString('base64'))
  return new Response(body, { status: response.status, headers: response.headers })
}

const home = process.cwd()
process.env.MEDIA_CLOUD_SMOKE_KEY = fakeKey
const ctx = new Context()
ctx.baseUrl = import.meta.url
try {
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  await ctx.loader.create({
    name: 'cordis:include',
    config: {
      path: new URL('./cordis.yml', import.meta.url).href,
      patches: [
        { id: 'json', config: { root: join(home, 'storage') } },
        { id: 'media', config: { provider } },
      ],
    },
  })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) {
    assert.ok(entry.fiber, `Loader did not mount ${entry.options.name}`)
    await entry.fiber.await()
  }
  const adapter = await import(`@moonweaveai/cantilune-experimental-media-cloud/${provider}`)
  assert.equal('default' in adapter, false)
  assert.equal(ctx.loader.unwrapExports(adapter), adapter)
  assert.deepEqual(adapter.inject, ['media', 'credentials'])

  const session = Session.create(SessionId('media-loader-smoke'))
  const scope = ctx.plugin(() => {})
  const agent = { id: session.id, session, ctx: scope.ctx, options: {}, status: 'idle' }
  await ctx.agents.register(agent)
  const result = await ctx.tools.execute({
    signal: new AbortController().signal,
    agent,
    name: 'image_generate',
    callId: 'media-loader-call',
    arguments: { prompt: 'a lighthouse at dusk', size: run.size, count: run.count },
  })
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.ok(result.content.some(block => block.type === 'text' && block.text.includes(`${provider}/${run.model}`)))
  const images = result.content.filter(block => block.type === 'image')
  assert.equal(images.length, run.count)
  for (const { attachment } of images) {
    assert.equal(attachment.mediaType, 'image/png')
    const stored = await ctx.attachments.readImage(attachment)
    assert.equal(stored.ref.attachmentId, attachment.attachmentId)
    assert.ok(stored.data.byteLength > 0)
  }
  assert.equal(exchanges.length, 0)
} finally {
  await ctx.fiber.dispose()
}
