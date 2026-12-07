/** Workspace-domain v2 integration tests for workspace-knowledge kinds, schemaKit, concurrency, paths, and backlinks. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('kind descriptors and reference resolution', () => {
  it('summarizes and resolves docs, files, tabs, notices, comments, and attachments without raw opaque IDs', async () => {
    const { domain, owner, member, human } = await fixture()
    const actor = human(owner)

    const pageId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Architecture Spec' }, actor)).value.id
    const folderId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Engineering', kind: 'folder' }, actor)).value.id
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Roadmap DB', kind: 'db' }, actor)).value.id

    expect(domain.summarizeEntity('doc', EntityId(pageId), actor)).toEqual({
      title: 'Architecture Spec',
      icon: 'doc',
      href: `cantilune://doc/${pageId}`,
    })
    expect(domain.summarizeEntity('doc', EntityId(folderId), actor)).toEqual({
      title: 'Engineering',
      badge: 'folder',
      icon: 'folder',
      href: `cantilune://doc/${folderId}`,
    })
    expect(domain.summarizeEntity('doc', EntityId(dbId), actor)).toEqual({
      title: 'Roadmap DB',
      badge: 'db',
      icon: 'db',
      href: `cantilune://doc/${dbId}`,
    })

    expect(domain.resolveEntityRef('doc', 'architecture spec', actor)).toMatchObject({
      status: 'exact',
      id: pageId,
      summary: { title: 'Architecture Spec', href: `cantilune://doc/${pageId}` },
    })
    expect(domain.resolveEntityRef('doc', `cantilune://doc/${dbId}`, actor)).toMatchObject({
      status: 'exact',
      id: dbId,
    })
    expect(domain.resolveEntityRef('doc', `dsh://doc/${dbId}`, actor)).toMatchObject({
      status: 'exact',
      id: dbId,
    })

    const fileId = ok<{ id: string }>(await domain.act('createFile', { path: 'reports/q4/summary.md', body: 'hi', open: true }, actor)).value.id
    const folderRow = domain.query('file', {}, actor).items.find(item => item['name'] === 'reports')!
    expect(domain.summarizeEntity('file', EntityId(fileId), actor)).toEqual({
      title: 'summary.md',
      badge: 'md',
      icon: 'file',
      href: `cantilune://file/${fileId}`,
    })
    expect(domain.summarizeEntity('file', folderRow.id, actor)).toEqual({
      title: 'reports',
      badge: 'folder',
      icon: 'folder',
      href: `cantilune://file/${String(folderRow.id)}`,
    })
    expect(domain.resolveEntityRef('file', 'reports/q4/summary.md', actor)).toMatchObject({
      status: 'exact',
      id: fileId,
      summary: { title: 'summary.md' },
    })

    const tabId = EntityId(`${owner}:${fileId}`)
    expect(domain.summarizeEntity('tab', tabId, actor)).toEqual({
      title: 'summary.md',
      icon: 'tab',
      href: `cantilune://tab/${String(tabId)}`,
    })

    // Open member tab then force-delete file to generate a notice
    ok(await domain.act('openTab', { fileId }, human(member)))
    ok(await domain.act('deleteFile', { id: fileId }, actor, { force: true }))
    const notice = domain.query('notice', {}, human(member)).items[0]!
    const noticeSummary = domain.summarizeEntity('notice', notice.id, human(member))
    expect(noticeSummary).toMatchObject({
      title: 'File closed: summary.md',
      badge: 'file-closed',
      icon: 'notice',
      href: `cantilune://notice/${String(notice.id)}`,
    })
    expect(noticeSummary?.title).not.toBe(String(notice.id))

    const commentId = ok<{ id: string }>(await domain.act('createComment', {
      docId: pageId,
      body: 'Looks solid!\nSecond line.',
    }, actor)).value.id
    expect(domain.summarizeEntity('comment', EntityId(commentId), actor)).toMatchObject({
      title: 'Looks solid!',
      icon: 'comment',
      href: `cantilune://comment/${commentId}`,
    })

    const attId = ok<{ id: string }>(await domain.act('addAttachment', {
      docId: pageId,
      name: 'diagram.svg',
      mediaType: 'image/svg+xml',
      content: '<svg/>',
    }, actor)).value.id
    expect(domain.summarizeEntity('attachment', EntityId(attId), actor)).toEqual({
      title: 'diagram.svg',
      badge: 'image/svg+xml',
      icon: 'attachment',
      href: `cantilune://attachment/${attId}`,
    })
    expect(domain.resolveEntityRef('attachment', 'diagram.svg', actor)).toMatchObject({
      status: 'exact',
      id: attId,
    })
  })
})

describe('docs v2 upgrades', () => {
  it('supports one-shot createDoc for prose with backlinks and populated db docs', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const targetId = ok<{ id: string }>(await domain.act('createDoc', {
      name: 'Target Doc',
      markdown: '# Target\nOverview.',
    }, actor)).value.id
    expect(domain.get('doc', EntityId(targetId), actor)).toMatchObject({
      title: 'Target Doc',
      body: '# Target\nOverview.',
    })

    const sourceId = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Source Doc',
      content: `References dsh://doc/${targetId} directly.`,
    }, actor)).value.id
    const backlinks = domain.backlinksOf({ kind: 'doc', id: EntityId(targetId) }, actor)
    expect(backlinks).toMatchObject([{ fromKind: 'doc', fromId: sourceId, fromTitle: 'Source Doc' }])

    // One-shot populated database doc
    const dbId = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'OKR Tracker',
      kind: 'db',
      views: [{ id: 'v-main', name: 'Main Table', kind: 'table' }],
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
        { id: 'p-score', name: 'Score', type: 'number', show: true },
      ],
      rows: [
        { title: 'Ship v2', status: 'progress', values: { 'p-score': 95 } },
        { title: 'Zero Lost Writes', status: 'done', values: { 'p-score': 100 } },
      ],
    }, actor)).value.id

    const dbDoc = domain.get('doc', EntityId(dbId), actor) as {
      db?: {
        views: { id: string; name: string }[]
        schema: { id: string; name: string }[]
        rows: { title: string; status: string; values?: Record<string, unknown> }[]
      }
    }
    expect(dbDoc.db?.views).toEqual([{ id: 'v-main', name: 'Main Table', kind: 'table' }])
    expect(dbDoc.db?.schema.map(c => c.id)).toEqual(['name', 'p-score'])
    expect(dbDoc.db?.rows).toHaveLength(2)
    expect(dbDoc.db?.rows[0]).toMatchObject({ title: 'Ship v2', status: 'progress', values: { 'p-score': 95 } })
    expect(dbDoc.db?.rows[1]).toMatchObject({ title: 'Zero Lost Writes', status: 'done', values: { 'p-score': 100 } })
  })

  it('supports declarative aliases, concurrent writeDoc appends, replace-section, and backlink updates', async () => {
    const { domain, owner, member, human } = await fixture()
    const actor = human(owner)

    const refId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Referenced Spec' }, actor)).value.id
    const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Living Doc', text: 'Intro' }, actor)).value.id

    // Action & field aliases on setDocMeta, writeDoc (updateDoc/editDoc), deleteDoc (archiveDoc)
    ok(await domain.act('setDocMeta', { docId, projectId: 'proj-1', goalId: 'goal-1', ownerId: member }, actor))
    expect(domain.get('doc', EntityId(docId), actor)).toMatchObject({ project: 'proj-1', goal: 'goal-1', owner: member })

    const writeSchema = domain.describeAction('updateDoc')
    expect(writeSchema).toMatchObject({ name: 'writeDoc', area: 'knowledge', kind: 'doc' })
    expect(writeSchema?.aliases).toEqual(expect.arrayContaining(['editDoc', 'updateDoc']))

    // 3 concurrent appends preserve ALL 3 appends with zero lost updates
    const results = await Promise.all([
      domain.act('updateDoc', { pageId: docId, mode: 'append', content: 'Append 1' }, actor),
      domain.act('editDoc', { docId, mode: 'append', body: 'Append 2' }, actor),
      domain.act('writeDoc', { id: docId, mode: 'append', markdown: `Append 3 -> dsh://doc/${refId}` }, actor),
    ])
    for (const res of results) expect(res.ok).toBe(true)

    const rawBody = domain.get('doc', EntityId(docId), actor)?.['body']
    const bodyAfterAppends = typeof rawBody === 'string' ? rawBody : ''
    expect(bodyAfterAppends).toContain('Intro')
    expect(bodyAfterAppends).toContain('Append 1')
    expect(bodyAfterAppends).toContain('Append 2')
    expect(bodyAfterAppends).toContain('Append 3')
    expect(domain.backlinksOf({ kind: 'doc', id: EntityId(refId) }, actor)).toMatchObject([
      { fromKind: 'doc', fromId: docId, fromTitle: 'Living Doc' },
    ])

    // replace-section appends missing section and replaces existing section up to next same/higher heading
    ok(await domain.act('writeDoc', {
      id: docId,
      text: '# Plan\n\n## Goals\nOld goal\n### Sub-goal\nOld sub\n\n## Risks\nKeep this risk',
    }, actor))
    ok(await domain.act('writeDoc', {
      id: docId,
      mode: 'replace-section',
      sectionHeading: 'Goals',
      text: 'New unified goal',
    }, actor))
    expect(domain.get('doc', EntityId(docId), actor)?.['body']).toBe(
      '# Plan\n\n## Goals\nNew unified goal\n\n## Risks\nKeep this risk',
    )
    ok(await domain.act('writeDoc', {
      id: docId,
      mode: 'replace-section',
      sectionHeading: 'Milestones',
      text: '- M1 shipped',
    }, actor))
    expect(domain.get('doc', EntityId(docId), actor)?.['body']).toBe(
      '# Plan\n\n## Goals\nNew unified goal\n\n## Risks\nKeep this risk\n\n## Milestones\n- M1 shipped',
    )

    // deleteDoc alias archiveDoc
    ok(await domain.act('archiveDoc', { pageId: docId }, actor))
    expect(domain.get('doc', EntityId(docId), actor)).toMatchObject({ trashed: true })
  })
})

describe('db v2 concurrency and schemaKit upgrades', () => {
  it('merges concurrent createDbRow and updateDbRow calls with zero lost updates and accepts flat patchEnvelope fields', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Concurrent DB', kind: 'db' }, actor)).value.id

    // 4 concurrent createDbRow calls using docId, id, and pageId aliases
    const created = await Promise.all([
      domain.act('createDbRow', { docId: dbId, title: 'Row 1', values: { a: '1' } }, actor),
      domain.act('createDbRow', { id: dbId, title: 'Row 2', values: { a: '2' } }, actor),
      domain.act('createDbRow', { pageId: dbId, title: 'Row 3', values: { a: '3' } }, actor),
      domain.act('createDbRow', { docId: dbId, title: 'Row 4', values: { a: '4' } }, actor),
    ])
    const rowIds = created.map(res => ok<{ id: string }>(res).value.id)

    const readRows = () => (domain.get('doc', EntityId(dbId), actor) as {
      db?: { rows: { id: string; title: string; status: string; risk: string; values?: Record<string, unknown> }[] }
    }).db!.rows
    expect(readRows()).toHaveLength(4)

    // Concurrent updates on DIFFERENT cells of the SAME row + flat patchEnvelope on another row
    const updates = await Promise.all([
      domain.act('updateDbRow', { docId: dbId, rowId: rowIds[0]!, values: { c1: 'v1' }, status: 'progress' }, actor),
      domain.act('updateDbRow', { id: dbId, rowId: rowIds[0]!, patch: { values: { c2: 'v2' }, risk: 'high' } }, actor),
      domain.act('updateDbRow', { pageId: dbId, rowId: rowIds[0]!, values: { c3: 42 } }, actor),
      domain.act('updateDbRow', { id: dbId, rowId: rowIds[1]!, status: 'done' }, actor),
    ])
    for (const res of updates) expect(res.ok).toBe(true)

    const rows = readRows()
    expect(rows.find(r => r.id === rowIds[0])).toMatchObject({
      status: 'progress',
      risk: 'high',
      values: { a: '1', c1: 'v1', c2: 'v2', c3: 42 },
    })
    expect(rows.find(r => r.id === rowIds[1])).toMatchObject({ status: 'done' })
  })
})

describe('files v2 path creation, upsert, and serialization', () => {
  it('creates nested paths auto-creating intermediate folders, supports upsert with undo, and rejects invalid paths', async () => {
    const { domain, owner, human, directory } = await fixture()
    const actor = human(owner)

    const created = ok<{ id: string }>(await domain.act('createFile', {
      path: 'reports/q4/summary.md',
      body: 'v1',
    }, actor))
    expect(await readFile(join(directory, 'reports', 'q4', 'summary.md'), 'utf8')).toBe('v1')
    expect(domain.query('file', {}, actor).items.map(item => item['name']).toSorted()).toEqual(['q4', 'reports', 'summary.md'])

    // Sibling in same nested folder reuses existing folders cleanly
    const sibling = ok<{ id: string }>(await domain.act('createFile', {
      path: 'reports/q4/notes.md',
      content: 'notes',
    }, actor))
    expect(sibling.value.id).not.toBe(created.value.id)

    // Without upsert, existing path fails with file.exists
    expect(await domain.act('createFile', { path: 'reports/q4/summary.md', body: 'v2' }, actor)).toMatchObject({
      status: 'invalid',
      reason: { key: 'file.exists' },
    })

    // With upsert: true, existing file is updated in-place and undo restores prior body
    const upserted = ok<{ id: string }>(await domain.act('createFile', {
      path: 'reports/q4/summary.md',
      body: 'v2',
      upsert: true,
    }, actor))
    expect(upserted.value.id).toBe(created.value.id)
    expect(await readFile(join(directory, 'reports', 'q4', 'summary.md'), 'utf8')).toBe('v2')
    ok(await domain.undo(upserted.undo!.id, actor))
    expect(await readFile(join(directory, 'reports', 'q4', 'summary.md'), 'utf8')).toBe('v1')

    // Invalid multi-segment paths fail with file.bad-name
    for (const badPath of ['../escape.md', '/abs.md', 'reports/.git/cfg', 'reports//x.md']) {
      expect(await domain.act('createFile', { path: badPath, body: 'x' }, actor)).toMatchObject({
        status: 'invalid',
        reason: { key: 'file.bad-name' },
      })
    }

    // Concurrent nested creates in same Space serialize safely
    const concurrent = await Promise.all([
      domain.act('createFile', { path: 'shared/a.md', body: 'a' }, actor),
      domain.act('createFile', { path: 'shared/b.md', body: 'b' }, actor),
    ])
    expect(concurrent.every(r => r.ok)).toBe(true)
    expect(await readFile(join(directory, 'shared', 'a.md'), 'utf8')).toBe('a')
    expect(await readFile(join(directory, 'shared', 'b.md'), 'utf8')).toBe('b')
  })
})

describe('comments v2 aliases and backlinks', () => {
  it('accepts doc/docId/pageId and body/content aliases and indexes comment backlinks', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const specId = ok<{ id: string }>(await domain.act('createDoc', { title: 'API Spec' }, actor)).value.id
    const targetId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Design Doc' }, actor)).value.id

    const c1 = ok<{ id: string }>(await domain.act('createComment', {
      pageId: specId,
      content: `Compare with dsh://doc/${targetId}`,
    }, actor)).value.id

    const backlinks = domain.backlinksOf({ kind: 'doc', id: EntityId(targetId) }, actor)
    expect(backlinks).toMatchObject([{ fromKind: 'comment', fromId: c1, fromTitle: 'API Spec' }])

    ok(await domain.act('editComment', { commentId: c1, body: 'Updated without ref' }, actor))
    expect(domain.backlinksOf({ kind: 'doc', id: EntityId(targetId) }, actor)).toEqual([])
  })
})
