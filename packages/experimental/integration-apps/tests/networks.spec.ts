/** Validate authorized routes, provider responses and file operations against an isolated HTTP server. */
import { describe, expect, it } from 'vitest'
import { networkApps } from '../src/apps/networks.ts'
import { obsidian } from '../src/apps/obsidian.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const endpoints = [
  {
    id: 'netbird', path: '/api/peers', header: 'authorization', auth: 'Token test-key', operation: 'peers.list',
    json: [{ id: 'p', name: 'Laptop', ip: '100.70.20.1', os: 'macOS', connected: false, extra: 'discard' }],
    expected: { name: 'Laptop', status: 'offline', address: '100.70.20.1' },
  },
  {
    id: 'tailscale', path: '/api/v2/tailnet/-/devices', header: 'authorization', auth: 'Bearer test-key', operation: 'devices.list',
    json: { devices: [{ id: 'p', name: 'Host', addresses: ['100.68.1.1', '::1'], os: 'linux', extra: 'discard' }] },
    expected: { name: 'Host', address: '100.68.1.1, ::1' },
  },
  {
    id: 'headscale', path: '/api/v1/node', header: 'authorization', auth: 'Bearer test-key', operation: 'nodes.list',
    json: { nodes: [{ id: '3', name: 'pc', givenName: 'Desktop', ipAddresses: ['100.68.1.2'], extra: 'discard' }] },
    expected: { name: 'Desktop', address: '100.68.1.2', online: null },
  },
  {
    id: 'syncthing', path: '/rest/config/folders', header: 'x-api-key', auth: 'test-key', operation: 'folders.list',
    json: [{ id: 'a', label: 'Notes', type: 'sendreceive', paused: false, path: 'discard' }],
    expected: { name: 'Notes', paused: false },
  },
  {
    id: 'rclone', path: '/config/listremotes', header: 'authorization', auth: 'Basic dTpw', operation: 'remotes.list',
    json: { remotes: ['drive', 'photos'] }, expected: { name: 'drive' },
  },
]
describe.each(endpoints)('$id', ({ id, path, header, auth, operation, json, expected }) => {
  const app = networkApps.find(item => item.id === id)!
  it('checks the actual list endpoint and retains only documented fields', async () => {
    const server = await appServer(request => request.path === path ? { json } : undefined)
    const ctx = appContext(app, { baseUrl: server.url, values: { token: 'test-key', user: 'u', password: 'p' }, maxItems: 1 })
    expect((await app.check(ctx)).account).toBe(new URL(server.url).host)
    const result = await run(app, operation, {}, ctx)
    expect(result.data).toMatchObject([expected])
    expect(JSON.stringify(result)).not.toContain('discard')
    expect(result.more).toBe(id === 'rclone')
    expect(server.received.map(r => r.headers[header])).toEqual([auth, auth])
  })
  it('rejects a 200 with an unrelated response', async () => {
    const server = await appServer(() => ({ json: { success: true } }))
    await expect(app.check(appContext(app, { baseUrl: server.url }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })
})

it('reports Syncthing connections without exposing traffic totals', async () => {
  const app = networkApps.find(item => item.id === 'syncthing')!
  const server = await appServer(r => r.path === '/rest/system/connections'
    ? { json: { connections: { desktop: { connected: true, inBytesTotal: 100 } } } } : undefined)
  expect(await run(app, 'devices.connections', {}, appContext(app, { baseUrl: server.url })))
    .toEqual({ data: [{ id: 'desktop', connected: true }], more: false })
})

it('browses a named rclone remote and rejects paths outside it', async () => {
  const app = networkApps.find(item => item.id === 'rclone')!
  const server = await appServer(r => r.method === 'POST' && r.path === '/operations/list'
    ? { json: { list: [{ Name: 'a', Path: 'notes/a', IsDir: false, Size: 6 }] } } : undefined)
  const ctx = appContext(app, { baseUrl: server.url })
  const result = await run(app, 'files.list', { remote: 'drive', path: 'notes' }, ctx)
  expect(result.data).toEqual([{ name: 'a', path: 'notes/a', folder: false, size: 6 }])
  expect(JSON.parse(server.received[0]!.body.toString())).toEqual({ fs: 'drive:', remote: 'notes' })
  for (const input of [{ remote: ':local:' }, { remote: 'drive', path: '../notes' }]) {
    await expect(run(app, 'files.list', input, ctx)).rejects.toThrow()
  }
  expect(server.received).toHaveLength(1)
})

it('retains Unicode note paths, parses wiki links and only appends the reviewed text', async () => {
  const server = await appServer((r) => {
    if (r.path === '/vault/') return { json: { files: ['笔记/'] } }
    if (r.path === '/vault/笔记/') return { json: { files: ['A #1.md', 'B.md'] } }
    if (r.path !== '/vault/笔记/A #1.md') return undefined
    if (r.method === 'POST') return { status: 204 }
    return { body: '[[Alpha#Today|A]] [[Alpha]] [[Beta]]', headers: { 'content-type': 'text/markdown; charset=UTF-8' } }
  })
  const ctx = appContext(obsidian, { baseUrl: server.url, values: { token: 'vault-key' }, maxItems: 1 })
  await obsidian.check(ctx)
  expect(await run(obsidian, 'folders.list', { folder: '笔记' }, ctx)).toMatchObject({ more: true, data: [{ name: 'A #1.md' }] })
  const path = '笔记/A #1.md'
  expect(await run(obsidian, 'notes.read', { path }, ctx)).toMatchObject({ more: true, data: { links: ['Alpha'] } })
  const markdown = '## 摘要\n内容'
  const result = await run(obsidian, 'notes.append', { path, markdown }, ctx)
  expect(result.preview).toBe('Obsidian · ' + path + '\n\n' + markdown)
  expect(server.received.at(-1)?.body.toString()).toBe(markdown)
  expect(server.received.every(r => r.headers['authorization'] === 'Bearer vault-key')).toBe(true)
  for (const invalid of ['../draft.md', '.obsidian/settings.md', 'a/b.bin', 'folder/./a.md', '/root.md']) {
    await expect(run(obsidian, 'notes.append', { path: invalid, markdown }, ctx)).rejects.toThrow()
  }
  expect(server.received).toHaveLength(4)
})
