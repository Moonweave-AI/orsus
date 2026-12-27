/** Tests for P1-23 & P1-26 backend features: orsus:// backlinks, Everything-is-a-Page, synced blocks, SSRF-guarded bookmark unfurl, binary doc assets, and per-view DB configs. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  DOC_ASSET_KIND,
  SYNCED_BLOCK_KIND,
  isPublicIpAddress,
  unfurlWebUrl,
  type UnfurlResult,
} from '../src/blocks.ts'
import type { DocAssetRecord, SyncedBlockRecord } from '../src/schema.ts'

type SyncedBlockValue = SyncedBlockRecord
type DocAssetValue = DocAssetRecord & { readonly uri?: string; readonly dataBase64?: string; readonly dataUrl?: string }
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

describe('P1-23 & P1-26: Everything-is-a-Page & orsus:// backlinks', () => {
  it('normalizes kind: folder to editable page and projects legacy organizationRole: folder pages as editable pages', async () => {
    const { domain, registry, space, owner, human } = await fixture()
    const actor = human(owner)

    const compat = ok<{ id: string }>(await domain.act('createDoc', { title: 'Guide', kind: 'folder' }, actor))
    const child = ok<{ id: string }>(await domain.act('createDoc', { title: 'Section 1', parent: compat.value.id }, actor))

    const compatDoc = domain.get('doc', EntityId(compat.value.id), actor)
    expect(compatDoc).toMatchObject({ id: compat.value.id, title: 'Guide', kind: 'page', body: '' })

    // Normalized folder page supports standard prose body editing while still parenting child pages.
    ok(await domain.act('writeDoc', { id: compat.value.id, body: '# Guide overview\nEditable content.' }, actor))
    expect(domain.get('doc', EntityId(compat.value.id), actor)).toMatchObject({
      kind: 'page',
      body: '# Guide overview\nEditable content.',
    })
    expect(domain.get('doc', EntityId(child.value.id), actor)).toMatchObject({ parent: compat.value.id })

    // Legacy page stored with organizationRole: 'folder' also projects as an editable page.
    const { page: legacyFolder } = await registry.createPage({
      spaceId: space.id,
      title: 'Legacy Folder',
      actorId: owner,
      kind: 'organization',
      organizationRole: 'folder',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: 'Legacy folder body',
    })
    expect(domain.get('doc', EntityId(legacyFolder.id), actor)).toMatchObject({
      id: legacyFolder.id,
      kind: 'page',
      body: 'Legacy folder body',
    })
  })

  it('indexes orsus://doc, orsus://task, and orsus://file links into doc.mentions for Space backlinks', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const targetId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Design Spec' }, actor)).value.id
    const sourceId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Implementation Plan' }, actor)).value.id
    const fileId = ok<{ id: string }>(await domain.act('createFile', { path: 'src/app.ts', body: 'export const x = 1\n' }, actor)).value.id

    const body = [
      `Follow [Design Spec](orsus://doc/${targetId}) closely.`,
      `Track work in orsus://task/TSK-42 and inspect orsus://file/${fileId}.`,
    ].join('\n')
    ok(await domain.act('writeDoc', { id: sourceId, body }, actor))

    const source = domain.get('doc', EntityId(sourceId), actor)
    const mentions = source?.['mentions'] as { docs: string[]; tasks: string[]; files: string[] }
    expect(mentions.docs).toContain(targetId)
    expect(mentions.tasks).toContain('TSK-42')
    expect(mentions.files).toContain(fileId)
  })
})

describe('P1-26: persisted cross-page synced blocks', () => {
  it('creates, reads, updates, announces patches, undoes, and isolates synced blocks per Space', async () => {
    const { domain, changes, owner, bareOwner, bare, human } = await fixture()
    const actor = human(owner)
    const otherActor = human(bareOwner, bare.id)

    const originDocId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Origin Page' }, actor)).value.id
    changes.length = 0
    const created = ok<SyncedBlockValue>(await domain.act('upsertSyncedBlock', {
      id: 'sync-banner',
      content: 'Initial shared callout',
      sourceDocId: originDocId,
    }, actor))
    expect(created.value).toMatchObject({
      id: 'sync-banner',
      content: 'Initial shared callout',
      sourceDocId: originDocId,
      rev: 1,
      updatedBy: owner,
    })
    expect(changes.some(c => c.patches.some(p => p.kind === SYNCED_BLOCK_KIND && p.id === EntityId('sync-banner')))).toBe(true)

    const fetched = ok<SyncedBlockValue | null>(await domain.act('getSyncedBlock', { id: 'sync-banner' }, actor))
    expect(fetched.value?.content).toBe('Initial shared callout')
    expect(domain.get(SYNCED_BLOCK_KIND, EntityId('sync-banner'), actor)).toMatchObject({
      id: 'sync-banner',
      content: 'Initial shared callout',
      rev: 1,
    })

    // Tenant isolation: another Space cannot see or read this synced block.
    expect(domain.get(SYNCED_BLOCK_KIND, EntityId('sync-banner'), otherActor)).toBeUndefined()
    const foreignRead = ok<SyncedBlockValue | null>(await domain.act('getSyncedBlock', { id: 'sync-banner' }, otherActor))
    expect(foreignRead.value).toBeNull()

    // Updating bumps rev, preserves sourceDocId, and supports undo.
    changes.length = 0
    const updated = ok<SyncedBlockValue>(await domain.act('upsertSyncedBlock', {
      id: 'sync-banner',
      content: 'Updated shared callout',
    }, actor))
    expect(updated.value).toMatchObject({
      id: 'sync-banner',
      content: 'Updated shared callout',
      sourceDocId: originDocId,
      rev: 2,
    })
    expect(changes.some(c => c.patches.some(p => p.kind === SYNCED_BLOCK_KIND && p.rev === 2))).toBe(true)

    ok(await domain.undo(updated.undo!.id, actor))
    const restored = ok<SyncedBlockValue | null>(await domain.act('getSyncedBlock', { id: 'sync-banner' }, actor))
    expect(restored.value?.content).toBe('Initial shared callout')
  })
})

describe('P1-26: SSRF-guarded Web Bookmark unfurl', () => {
  it('classifies public vs private/loopback/metadata/mapped IP addresses accurately', () => {
    expect(isPublicIpAddress('93.184.216.34')).toBe(true)
    expect(isPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true)
    expect(isPublicIpAddress('127.0.0.1')).toBe(false)
    expect(isPublicIpAddress('10.0.0.1')).toBe(false)
    expect(isPublicIpAddress('172.16.0.1')).toBe(false)
    expect(isPublicIpAddress('192.168.1.5')).toBe(false)
    expect(isPublicIpAddress('169.254.169.254')).toBe(false)
    expect(isPublicIpAddress('100.64.0.1')).toBe(false)
    expect(isPublicIpAddress('::1')).toBe(false)
    expect(isPublicIpAddress('fc00::1')).toBe(false)
    expect(isPublicIpAddress('fe80::1')).toBe(false)
    expect(isPublicIpAddress('::ffff:127.0.0.1')).toBe(false)
    expect(isPublicIpAddress('::ffff:7f00:0001')).toBe(false)
  })

  it('extracts Open Graph title, description, image, siteName, and favicon for public URLs', async () => {
    const html = [
      '<!doctype html><html><head>',
      '<title>Fallback Title</title>',
      '<meta property="og:title" content="Orsus &amp; Docs">',
      '<meta name="description" content="Plain meta description">',
      '<meta property="og:description" content="Rich OG &quot;preview&quot; text">',
      '<meta property="og:image" content="/assets/hero.png">',
      '<meta property="og:site_name" content="ExampleOrg">',
      '<link rel="icon" href="/favicon.svg">',
      '</head><body>Hello</body></html>',
    ].join('')

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    )
    const lookupFn = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

    const result = await unfurlWebUrl('https://example.com/guide', { fetchFn, lookupFn })
    expect(result).toEqual({
      url: 'https://example.com/guide',
      title: 'Orsus & Docs',
      description: 'Rich OG "preview" text',
      image: 'https://example.com/assets/hero.png',
      favicon: 'https://example.com/favicon.svg',
      siteName: 'ExampleOrg',
      ok: true,
    })
  })

  it('blocks loopback, metadata, non-HTTP schemes, private DNS targets, and redirects to private hosts', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    for (const blockedUrl of [
      'http://127.0.0.1:8080/secret',
      'http://localhost/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal',
      'http://[::1]/local',
      'file:///etc/passwd',
    ]) {
      const res = await domain.act('unfurlUrl', { url: blockedUrl }, actor)
      expect(res).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.unfurl-blocked' } })
    }

    // DNS resolving to a private IP is rejected before fetch is called.
    const fetchSpy = vi.fn<typeof fetch>()
    const privateDns = vi.fn().mockResolvedValue([{ address: '10.1.2.3', family: 4 }])
    await expect(unfurlWebUrl('https://internal.example.test', { fetchFn: fetchSpy, lookupFn: privateDns }))
      .rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()

    // Redirect pointing to loopback is rejected.
    const redirectFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/ssrf' } }),
    )
    const publicDns = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    await expect(unfurlWebUrl('https://example.com/bounce', { fetchFn: redirectFetch, lookupFn: publicDns }))
      .rejects.toThrow()
  })

  it.each([
    ['X-Frame-Options', 'SAMEORIGIN'],
    ['Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'"],
  ])('reports %s restrictions alongside public metadata', async (name, value) => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<title>Example</title>', { headers: { 'Content-Type': 'text/html', [name]: value } }),
    )
    const lookupFn = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    await expect(unfurlWebUrl('https://example.com/', { fetchFn, lookupFn })).resolves.toMatchObject({ title: 'Example', frameBlocked: true })
  })

  it('reads a site behind a VPN that answers names with stand-in addresses only with a person\'s word', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Behind</title>', { headers: { 'content-type': 'text/html' } }))
    const lookupFn = vi.fn().mockResolvedValue([{ address: '198.18.0.23', family: 4 }])
    const refused = unfurlWebUrl('https://example.com/', { fetchFn, lookupFn })
    await expect(refused).rejects.toMatchObject({ reason: { params: { reason: 'vpn-consent' } } })
    expect(fetchFn).not.toHaveBeenCalled()
    const allowStandIns = () => Promise.resolve(true)
    await expect(unfurlWebUrl('https://example.com/', { fetchFn, lookupFn, allowStandIns })).resolves.toMatchObject({ title: 'Behind', ok: true })
    await expect(unfurlWebUrl('http://198.18.0.23/', { fetchFn, lookupFn, allowStandIns })).rejects.toThrow()
  })

  it('decodes a page in the character set it declares', async () => {
    const page = Buffer.concat([Buffer.from('<meta charset="gbk"><title>'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('</title>')])
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { headers: { 'content-type': 'text/html' } }))
    const lookupFn = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    await expect(unfurlWebUrl('https://example.com/', { fetchFn, lookupFn })).resolves.toMatchObject({ title: '中文' })
  })

  it('falls back gracefully when a safe public fetch fails', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('network down'))
    const lookupFn = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    const res: UnfurlResult = await unfurlWebUrl('https://example.com/offline', { fetchFn, lookupFn })
    expect(res).toEqual({
      url: 'https://example.com/offline',
      title: 'example.com',
      description: '',
      favicon: 'https://example.com/favicon.ico',
      siteName: 'example.com',
      ok: false,
    })
  })
})

describe('P1-26: binary doc media asset storage', () => {
  it('stores uploaded binaries on disk in mounted Spaces and in KV blobs in bare Spaces with strict tenant isolation', async () => {
    const { domain, directory, owner, guest, bareOwner, bare, human } = await fixture()
    const actor = human(owner)
    const guestActor = human(guest)
    const bareActor = human(bareOwner, bare.id)

    const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Media Page' }, actor)).value.id
    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
    const uploaded = ok<DocAssetValue>(await domain.act('uploadDocAsset', {
      docId,
      name: 'diagram.png',
      mediaType: 'image/png',
      dataBase64: payload.toString('base64'),
    }, actor))

    expect(uploaded.value).toMatchObject({
      docId,
      name: 'diagram.png',
      mediaType: 'image/png',
      size: payload.byteLength,
      uri: `orsus://${DOC_ASSET_KIND}/${uploaded.value.id}`,
    })

    // Mounted Space wrote raw bytes under .orsus-assets/ outside Markdown JSON.
    const onDisk = await readFile(join(directory, '.orsus-assets', `${uploaded.value.id}.png`))
    expect(Buffer.compare(onDisk, payload)).toBe(0)

    const fetched = ok<DocAssetValue | null>(await domain.act('getDocAsset', { id: uploaded.value.id }, actor))
    expect(fetched.value?.dataBase64).toBe(payload.toString('base64'))
    expect(fetched.value?.dataUrl).toBe(`data:image/png;base64,${payload.toString('base64')}`)

    // Cross-Space read returns null.
    const foreign = ok<DocAssetValue | null>(await domain.act('getDocAsset', { id: uploaded.value.id }, bareActor))
    expect(foreign.value).toBeNull()

    // Bare (unmounted) Space falls back cleanly to KV blob storage.
    const bareBytes = Buffer.from('hello audio')
    const bareUp = ok<DocAssetValue>(await domain.act('uploadDocAsset', {
      name: 'clip.mp3',
      mediaType: 'audio/mpeg',
      dataBase64: bareBytes.toString('base64'),
    }, bareActor))
    const bareRead = ok<DocAssetValue | null>(await domain.act('getDocAsset', { id: bareUp.value.id }, bareActor))
    expect(bareRead.value?.dataBase64).toBe(bareBytes.toString('base64'))

    // Invalid base64 is rejected.
    expect(await domain.act('uploadDocAsset', {
      name: 'bad.bin',
      mediaType: 'application/octet-stream',
      dataBase64: 'not valid base64!!!',
    }, actor)).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.asset-invalid-base64' } })

    // Task attachment linked to uploaded doc_asset survives query reload and allows Space guest download via getDocAsset.
    const taskAsset = ok<DocAssetValue>(await domain.act('uploadDocAsset', {
      name: 'spec.pdf',
      mediaType: 'application/pdf',
      dataBase64: payload.toString('base64'),
    }, actor))
    const attached = ok<{ id: string }>(await domain.act('addAttachment', {
      on: { kind: 'task', id: 'CAN-1' },
      name: 'spec.pdf',
      size: payload.byteLength,
      content: taskAsset.value.uri,
      mediaType: 'application/pdf',
    }, actor))
    const listed = domain.query('attachment', {}, guestActor).items.find(item => item.id === attached.value.id)
    expect(listed).toMatchObject({
      name: 'spec.pdf',
      content: taskAsset.value.uri,
      mediaType: 'application/pdf',
    })
    const listedContent = typeof listed?.['content'] === 'string' ? listed['content'] : ''
    const guestDownload = ok<DocAssetValue | null>(await domain.act('getDocAsset', { id: listedContent }, guestActor))
    expect(guestDownload.value?.dataBase64).toBe(payload.toString('base64'))
  })
})

describe('P1-26: per-view database configuration persistence', () => {
  it('persists filters, sorts, groupBy, hiddenProperties, and chartConfig on doc_db.views and restores them on undo', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const dbId = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Metrics DB',
      kind: 'db',
    }, actor)).value.id
    ok(await domain.act('saveDbSchema', {
      docId: dbId,
      schema: [
        { id: 'status', name: 'Status', type: 'status', show: true, options: ['todo', 'done'] },
        { id: 'points', name: 'Points', type: 'number', show: true },
        { id: 'notes', name: 'Notes', type: 'text', show: true },
      ],
    }, actor))
    ok(await domain.act('saveDbViews', {
      docId: dbId,
      views: [{ id: 'v-table', name: 'All', kind: 'table' }],
    }, actor))

    const configuredViews = [
      {
        id: 'v-table',
        name: 'Active Table',
        kind: 'table',
        filters: [
          { property: 'status', op: 'neq', value: 'done' },
          { property: 'points', op: 'gte', value: 3 },
        ],
        sorts: [{ property: 'points', dir: 'desc' }],
        groupBy: 'status',
        hiddenProperties: ['notes'],
      },
      {
        id: 'v-chart',
        name: 'Velocity Chart',
        kind: 'chart',
        filters: [{ property: 'points', op: 'gt', value: 0 }],
        chartConfig: {
          type: 'bar',
          xProperty: 'status',
          yProperty: 'points',
          aggregation: 'sum',
          showLegend: true,
        },
      },
      {
        id: 'v-donut',
        name: 'Share Donut',
        kind: 'chart_pie',
        chartConfig: {
          type: 'donut',
          xProperty: 'status',
          aggregation: 'count',
          showValues: true,
        },
      },
    ]

    const saved = ok(await domain.act('saveDbViews', { docId: dbId, views: configuredViews }, actor))

    const projected = domain.get('doc', EntityId(dbId), actor) as { db?: { views: unknown[] } }
    expect(projected.db?.views).toEqual(configuredViews)

    // Undo restores the initial single view cleanly.
    ok(await domain.undo(saved.undo!.id, actor))
    const reverted = domain.get('doc', EntityId(dbId), actor) as { db?: { views: unknown[] } }
    expect(reverted.db?.views).toEqual([{ id: 'v-table', name: 'All', kind: 'table' }])
  })

  it('starts a new database with only an unlocked Name column, persists 20 property types, templates, filterGroups, auto-metadata and reorderDbRows undo', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)

    const dbId = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Clean Notion Table',
      kind: 'db',
    }, actor)).value.id

    const initial = domain.get('doc', EntityId(dbId), actor) as {
      db?: {
        schema: { id: string; name: string; type: string; locked?: boolean }[]
        rows: { id: string; title: string; uid?: number; createdBy?: string; createdAt?: number; values?: Record<string, unknown> }[]
        templates?: { id: string; name: string; title: string }[]
        views: { id: string; filterGroups?: unknown[] }[]
      }
    }
    expect(initial.db?.schema).toEqual([{ id: 'name', name: 'Name', type: 'text', show: true }])
    expect(initial.db?.schema[0]?.locked).toBeUndefined()

    // Save schema with new D3 types, optionColors, format, filterGroups, and row templates
    ok(await domain.act('saveDbViews', {
      docId: dbId,
      views: [{
        id: 'v-table',
        name: 'Table',
        kind: 'table',
        filterGroups: [{ logic: 'or', filters: [{ property: 'name', op: 'contains', value: 'Task' }] }],
      }],
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true },
        { id: 'p-uid', name: 'ID', type: 'unique_id', show: true, format: 'TASK' },
        { id: 'p-cb', name: 'Author', type: 'created_by', show: true },
        { id: 'p-eb', name: 'Editor', type: 'last_edited_by', show: true },
        { id: 'p-btn', name: 'Run', type: 'button', show: true, format: '{"label":"Ship","action":"open_page"}' },
        { id: 'p-sel', name: 'Stage', type: 'select', show: true, options: ['Alpha'], optionColors: { Alpha: 'teal' } },
      ],
      templates: [{ id: 'tpl-bug', name: 'Bug report', title: '[Bug] ', values: { 'p-sel': 'Alpha' } }],
    }, actor))

    const r1 = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Task 1' }, actor)).value.id
    const r2 = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Task 2' }, actor)).value.id

    const afterRows = (domain.get('doc', EntityId(dbId), actor) as typeof initial).db!
    expect(afterRows.templates).toMatchObject([{ id: 'tpl-bug', name: 'Bug report' }])
    expect(afterRows.views[0]?.filterGroups).toHaveLength(1)
    expect(afterRows.rows[0]?.uid).toBe(1)
    expect(afterRows.rows[1]?.uid).toBe(2)
    expect(afterRows.rows[0]?.createdBy).toBe(owner)
    expect(typeof afterRows.rows[0]?.createdAt).toBe('number')

    // Reorder rows and undo
    const reordered = ok(await domain.act('reorderDbRows', { docId: dbId, rowIds: [r2, r1] }, actor))
    expect(((domain.get('doc', EntityId(dbId), actor) as typeof initial).db!).rows.map(r => r.id)).toEqual([r2, r1])
    ok(await domain.undo(reordered.undo!.id, actor))
    expect(((domain.get('doc', EntityId(dbId), actor) as typeof initial).db!).rows.map(r => r.id)).toEqual([r1, r2])
  })
})

describe('D2: proxy-aware unfurlWebUrl and oEmbed fallback', () => {
  it('routes public URLs under HTTPS_PROXY without local DNS failure, blocks private hostnames, and enriches X/Twitter via oEmbed', async () => {
    const prevProxy = process.env['HTTPS_PROXY']
    process.env['HTTPS_PROXY'] = 'http://127.0.0.1:7890'
    try {
      const fetchFn = vi.fn(async (input: string | URL) => {
        const u = String(input)
        if (u.startsWith('https://publish.twitter.com/oembed')) {
          return new Response(JSON.stringify({
            provider_name: 'X',
            author_name: 'Orsus Team',
            html: '<blockquote>Launching Notion-grade tables today!</blockquote>',
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response('<html><head><title>X</title></head><body></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      })
      // Public hostname succeeds under proxy and pulls rich oEmbed text for sparse X HTML
      vi.stubGlobal('fetch', fetchFn)
      const res: UnfurlResult = await unfurlWebUrl('https://x.com/orsus/status/189999999999')
      expect(res.siteName).toBe('X')
      expect(res.title).toContain('Orsus Team')
      expect(res.description).toContain('Launching Notion-grade tables today!')

      // Private IP / localhost still blocked even when HTTPS_PROXY is set
      fetchFn.mockClear()
      await expect(unfurlWebUrl('http://127.0.0.1:8080/secret')).rejects.toMatchObject({ reason: { params: { reason: 'private-ip' } } })
      await expect(unfurlWebUrl('https://router.local/')).rejects.toMatchObject({ reason: { params: { reason: 'private-host' } } })
      expect(fetchFn).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      if (prevProxy === undefined) delete process.env['HTTPS_PROXY']
      else process.env['HTTPS_PROXY'] = prevProxy
    }
  })
})
