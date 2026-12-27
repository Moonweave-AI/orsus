/** A store written without the `doc_template` and `doc_revision_name` tables opens unchanged on both durable backends. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { defineDomain } from '@moonweaveai/orsus-storage-domain'
import * as domainPlugin from '@moonweaveai/orsus-storage-domain'
import * as jsonStorage from '@moonweaveai/orsus-storage-json'
import * as sqliteStorage from '@moonweaveai/orsus-storage-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { workspaceKnowledgeSpec } from '../src/schema.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const {
  doc_template: templates, doc_revision_name: names, agent_write: marks, comment_signer: _signers, ...earlierTables
} = workspaceKnowledgeSpec.tables
const earlierSpec = defineDomain({ name: workspaceKnowledgeSpec.name, version: 1, tables: earlierTables })

const space = { spaceId: 's1' }
const stored: Record<keyof typeof earlierTables, Record<string, unknown>> = {
  file: {
    f1: { id: 'f1', ...space, parentId: null, name: 'a.md', kind: 'md', size: 3, mod: 1, by: 'ada', rev: 2 },
    f2: { id: 'f2', ...space, parentId: null, name: 'old.csv', kind: 'csv', size: 0, mod: 1, trashed: { with: 'f2', at: 5, by: 'ada' }, rev: 3 },
  },
  tab: { t1: { id: 't1', ...space, owner: 'ada', fileId: 'f1', openedAt: 1, rev: 1 } },
  notice: { n1: { id: 'n1', ...space, recipient: 'ada', kind: 'info', text: { key: 'knowledge.note' }, at: 1, rev: 1 } },
  doc_trash: { p2: { pageId: 'p2', ...space, with: 'p2', by: 'ada' } },
  doc_meta: { p1: { pageId: 'p1', ...space, status: 'active', owner: 'ada', cover: 'blue', rev: 4 } },
  doc_db: {
    p3: {
      pageId: 'p3', ...space, rev: 2,
      views: [{ id: 'v1', name: 'Table', kind: 'table' }],
      schema: [{ id: 'title', name: 'Name', type: 'text', show: true }],
      rows: [{ id: 'r1', title: 'Row', status: 'todo', owner: 'ada', date: '2026-01-01', area: [], risk: 'low' }],
    },
  },
  goal_comment: { c1: { id: 'c1', ...space, goalId: 'g1', by: 'ada', text: 'Hi', at: 1, rev: 1 } },
  attachment: { a1: { id: 'a1', ...space, on: { kind: 'doc', id: 'p1' }, name: 'x.txt', size: 1, content: 'x', by: 'ada', at: 1, rev: 1 } },
  comment_anchor: { m1: { commentId: 'm1', ...space, block: 'b1', from: 0, to: 2, quote: 'Hi', detached: false, rev: 1 } },
  synced_block: { y1: { id: 'y1', ...space, content: 'shared', updatedBy: 'ada', updatedAt: 1, rev: 1 } },
  doc_asset: { d1: { id: 'd1', ...space, docId: 'p1', name: 'i.png', mediaType: 'image/png', size: 1, sha256: 'abc', by: 'ada', at: 1, rev: 1 } },
  doc_asset_blob: { d1: { id: 'd1', ...space, dataBase64: 'eA==' } },
}

async function mount(backend: 'json' | 'sqlite', root: string): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  if (backend === 'json') await ctx.plugin(jsonStorage, { root })
  else await ctx.plugin(sqliteStorage, sqliteStorage.Config({ path: join(root, 'storage.db') }))
  await ctx.plugin(domainPlugin, domainPlugin.Config({ backend }))
  return ctx
}

describe.each(['json', 'sqlite'] as const)('a knowledge store without templates on the %s backend', (backend) => {
  it('opens with every record unchanged and accepts templates', async () => {
    expect(templates).toBeDefined()
    expect(marks).toBeDefined()
    expect(names).toBeDefined()
    const root = await mkdtemp(join(tmpdir(), 'orsus-knowledge-'))
    roots.push(root)

    const seeding = await mount(backend, root)
    const seed = await seeding.storageDomain.open(earlierSpec)
    for (const [table, rows] of Object.entries(stored)) {
      for (const [key, value] of Object.entries(rows)) await seed.table(table as keyof typeof earlierTables).put(key, value as never)
    }
    await seed.close()
    await seeding.fiber.dispose()

    const medium = () => readFile(join(root, backend === 'json' ? `${earlierSpec.name}.json` : 'storage.db'))
    const before = await medium()
    for (let restart = 0; restart < 2; restart += 1) {
      const reading = await mount(backend, root)
      const domain = await reading.storageDomain.open(workspaceKnowledgeSpec)
      for (const [table, rows] of Object.entries(stored)) {
        expect(Object.fromEntries(domain.table(table as keyof typeof earlierTables).entries())).toEqual(rows)
      }
      expect([...domain.table('doc_template').entries()]).toEqual([])
      expect([...domain.table('doc_revision_name').entries()]).toEqual([])
      await domain.close()
      await reading.fiber.dispose()
      if (backend === 'json') expect(await medium()).toEqual(before)
    }

    const writing = await mount(backend, root)
    const domain = await writing.storageDomain.open(workspaceKnowledgeSpec)
    const template = { id: 'tp1', ...space, title: 'T', body: '', isDefault: false, used: 0, createdBy: 'ada', updatedBy: 'ada', createdAt: 1, updatedAt: 1, rev: 1 }
    await domain.table('doc_template').put('tp1', template)
    const name = { revisionId: 'r1', pageId: 'p1', spaceId: 's1', name: 'First draft' }
    await domain.table('doc_revision_name').put('r1', name)
    await domain.close()
    await writing.fiber.dispose()

    const after = await mount(backend, root)
    const reopened = await after.storageDomain.open(workspaceKnowledgeSpec)
    expect(reopened.table('doc_template').get('tp1')).toEqual(template)
    expect(reopened.table('doc_revision_name').get('r1')).toEqual(name)
    expect(Object.fromEntries(reopened.table('file').entries())).toEqual(stored.file)
    await reopened.close()
    await after.fiber.dispose()
  })
})
