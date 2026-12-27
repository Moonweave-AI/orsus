/** Document graphs use the same input scope as individual page reads. */
import { expect, it } from 'vitest'
import { knowledgeApps } from '../src/apps/knowledge-services.ts'
import { obsidian } from '../src/apps/obsidian.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

const values = { token: 'fixture' }
const logseq = knowledgeApps.find(app => app.id === 'logseq')!
const siyuan = knowledgeApps.find(app => app.id === 'siyuan')!
const focus = '20210808180303-6yi0dv5'
const other = '20210808180303-6yi0dv6'

it('cites wiki links and relative Markdown without fetching unselected notes or counting code', async () => {
  const server = await appServer(({ path }) => ({
    headers: { 'content-type': 'text/markdown' },
    body: path === '/vault/库/A B.md' ? '[[Unselected]]' :
      '片段\n[[A B#Heading|别名]]\n[link](../库/A%20B.md#Heading)\n[remote](https://example.invalid/A.md)\n`[[Ignored]]`\n~~~\n[[Code]]\n~~~',
  }))
  const context = appContext(obsidian, { baseUrl: server.url, values })
  const path = ['库/A B.md', 'Notes/Other.md']
  await expect(run(obsidian, 'notes.read', { path: [...path, '../secret.md'] }, context)).rejects.toThrow()
  expect(await run(obsidian, 'notes.read', { path: [...path, path[1]] }, context)).toMatchObject({
    more: false,
    data: {
      path: path[0], sources: path, text: '[[Unselected]]',
      references: [{ target: 'Unselected' }, { target: 'A B' }, { target: path[0] }],
      backlinks: [
        { source: path[1], line: 2, quote: '[[A B#Heading|别名]]', kind: 'wiki' },
        { source: path[1], line: 3, kind: 'path' },
      ],
    },
  })
  expect(server.received.map(entry => entry.path)).toEqual(path.map(name => '/vault/' + name))
  expect(await run(obsidian, 'notes.read', { path: [...path, 'Else/A B.md'] }, context)).toMatchObject({
    data: { backlinks: [{ kind: 'path' }, { kind: 'path' }] },
  })
})

it('checks every Logseq source before reading and refuses a graph change between pages', async () => {
  let current = 'Work'
  const uuid = '01234567-1234-4567-8901-0123456789ab'
  const server = await appServer(({ body }) => {
    if (body.includes('logseq.App.getCurrentGraph')) return { json: { name: current } }
    if (body.includes('logseq.Editor.getPageBlocksTree')) {
      if (body.includes('Switch')) current = 'Elsewhere'
      return { json: body.includes('Second') ? [{ content: 'child', children: [{ content: `[[FIRST]] ((${uuid}))` }] }] :
        [{ uuid, content: '[[unselected]]' }] }
    }
    return undefined
  })
  const base = appContext(logseq, { baseUrl: server.url, values })
  const context = { ...base, connection: { ...base.connection, account: 'Work' } }
  const id = ['First', 'Second']
  await expect(runLimited(logseq, 'pages.read', { id }, context, ['First'])).rejects.toThrow()
  expect(server.received).toHaveLength(0)
  expect(await runLimited(logseq, 'pages.read', { id }, context, id)).toMatchObject({
    data: {
      references: [{ kind: 'wiki' }, { kind: 'wiki' }, { kind: 'block' }],
      backlinks: [{ line: 2, source: 'Second', target: 'FIRST' }, { target: uuid }],
    },
  })
  await expect(run(logseq, 'pages.read', { id: ['Switch', 'Second'] }, context)).rejects.toThrow()
  expect(server.received.filter(entry => entry.body.includes('Second'))).toHaveLength(1)
})

it('reads only selected SiYuan Kramdown, rejects mismatched identifiers and flags clipped results', async () => {
  const block = '20210808180303-6yi0dv8'
  const server = await appServer(({ path, body }) => {
    if (path !== '/api/block/getBlockKramdown') return undefined
    const data = body.includes(other)
      ? { id: other, kramdown: `((${focus} "quote"))\n[See](siyuan://blocks/${block})\n((${focus}))` }
      : { id: focus, kramdown: `{: id="${block}"}\n` + 'A'.repeat(21_000) }
    return { json: { code: 0, data } }
  })
  const context = appContext(siyuan, { baseUrl: server.url, values, maxItems: 2 })
  const id = [focus, other]
  await expect(runLimited(siyuan, 'pages.read', { id }, context, [other])).rejects.toThrow()
  const third = '20210808180303-6yi0dv7'
  await expect(run(siyuan, 'pages.read', { id: [...id, third] }, context)).rejects.toThrow()
  expect(server.received).toHaveLength(0)
  expect(await runLimited(siyuan, 'pages.read', { id }, context, id)).toMatchObject({
    more: true, data: { backlinks: [{ target: focus, line: 1 }, { target: block, line: 2 }] },
  })
  expect(server.received.map(entry => entry.body.toString())).toEqual(id.map(name => JSON.stringify({ id: name })))
  await expect(run(siyuan, 'pages.read', { id: [third] }, context)).rejects.toThrow()
})
