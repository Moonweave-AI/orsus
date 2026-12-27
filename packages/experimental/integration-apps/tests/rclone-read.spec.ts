/** Read one named remote file through an isolated RC fixture. */
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { networkApps } from '../src/apps/networks.ts'
import { appContext, appServer, run, runLimited, type Answer } from './support/app-server.ts'

const app = networkApps.find(item => item.id === 'rclone')!
const input = { remote: 'Main Drive', path: '资料/日报 1.md' }
const object = { Path: input.path, Size: 3, IsDir: false }
const headers = { 'content-type': 'text/plain; charset=utf-8' }

async function fixture(item: typeof object | null, file: Answer) {
  const server = await appServer((request) => {
    if (request.path === '/config/listremotes') return { json: { remotes: [input.remote] } }
    if (request.path === '/operations/stat') return { json: { item } }
    if (request.path === '/[Main Drive:]/' + input.path) return file
    return undefined
  })
  const context = appContext(app, { baseUrl: server.url, values: { user: 'u', password: 'p' } })
  return { context, requests: server.received, read: (params: unknown) => run(app, 'files.read', params, context) }
}

it('reads an exact-limit UTF-8 document from the authenticated server and verifies the digest', async () => {
  const body = '字'.repeat(5461) + '\n'
  const sha256 = createHash('sha256').update(body).digest('hex')
  const { requests, read } = await fixture({ ...object, Size: 16384 }, { headers: { 'content-type': 'text/markdown' }, body })
  expect(await read({ ...input, sha256 })).toEqual({ data: { ...input, size: 16384, sha256, text: body } })
  expect(requests.map(r => [r.method, r.path])).toEqual([
    ['POST', '/config/listremotes'], ['POST', '/operations/stat'], ['GET', '/[Main Drive:]/资料/日报 1.md'],
  ])
  expect(requests.every(r => r.headers['authorization'] === 'Basic dTpw' && !r.query.size)).toBe(true)
  expect(JSON.parse(requests[1]!.body.toString())).toEqual({ fs: 'Main Drive:', remote: input.path, opt: { filesOnly: true } })
})

it('rejects invalid names, paths and extra options before making any request, including direct calls', async () => {
  const { requests, read, context } = await fixture(object, {})
  for (const remote of [':local:', 'C', 'a:b', 'foo,host=example', '/root', '[drive]', ' ', 'drive\n']) {
    await expect(read({ ...input, remote })).rejects.toThrow()
  }
  for (const path of ['', '.', '..', '/a', 'a/../b', 'x//y', 'dir/', 'a\\b', 'file?a', 'file#b', '%2f', 'https://host/a', '--x']) {
    await expect(read({ ...input, path })).rejects.toThrow()
  }
  const operation = app.operations.find(op => op.id === 'files.read')!
  expect(operation.effect).toBe('read')
  await expect(operation.run(context, { ...input, _config: {} })).rejects.toThrow()
  expect(requests).toHaveLength(0)
})

it('does not stat unconfigured remotes', async () => {
  const { requests, read } = await fixture(object, {})
  await expect(read({ ...input, remote: 'unlisted' })).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  expect(requests.map(r => r.path)).toEqual(['/config/listremotes'])
})

it.each([null, { ...object, Size: -1 }, { ...object, Size: 16385 }, { ...object, IsDir: true }, { ...object, Path: 'other' }])(
  'does not download when stat returns %j', async (item) => {
    const { requests, read } = await fixture(item, {})
    await expect(read(input)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    expect(requests).toHaveLength(2)
  },
)

it.each([
  { body: 'bad', headers: { 'content-type': 'text/html' } },
  { body: 'bad', headers: { 'content-type': 'text/plain;charset=latin1' } },
  { body: 'bad', headers, status: 206 },
  { body: 'bad\n', headers },
  { body: 'x\0y', headers },
  { body: Uint8Array.of(255, 0, 10), headers },
])('refuses unverified response $body', async (response) => {
  const { read } = await fixture(object, response)
  await expect(read(input)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('refuses a same-size file with a different digest', async () => {
  const { read } = await fixture(object, { body: 'abc', headers })
  await expect(read({ ...input, sha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('does not follow a redirect or try another route when serving is unavailable', async () => {
  const { requests, read } = await fixture(object, { status: 302, headers: { location: '/other' } })
  await expect(read(input)).rejects.toMatchObject({ code: 'INTEGRATION_FAILED' })
  expect(requests).toHaveLength(3)
})

it('enforces the selected remotes on both browsing and reading before sending credentials', async () => {
  const { requests, context } = await fixture(object, { body: 'abc', headers })
  for (const id of ['files.read', 'files.list']) {
    await expect(runLimited(app, id, input, context, ['other'])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  }
  expect(requests).toHaveLength(0)
  expect(await runLimited(app, 'remotes.list', {}, context, ['other'])).toMatchObject({ data: [] })
  expect(await runLimited(app, 'files.read', input, context, [input.remote])).toMatchObject({ data: { text: 'abc' } })
})
