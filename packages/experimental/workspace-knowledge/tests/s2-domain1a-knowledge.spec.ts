/**
 * Unit tests for Domain 1A workspace-knowledge upgrades: organization isDoc, legacy URI resolveRef,
 * nested blocks, and Office/text document preview.
 */

import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  extractDocumentPreview,
  flattenNestedBlocksText,
  isDoc,
  normalizeNestedBlocks,
} from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

const mk = async () => {
  const host = await setup()
  hosts.push(host)
  return host
}

function buildMinimalZip(entries: readonly { readonly name: string; readonly content: string; readonly deflate?: boolean }[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.from(entry.content, 'utf8')
    const method = entry.deflate ? 8 : 0
    const compBuf = entry.deflate ? deflateRawSync(rawBuf) : rawBuf

    const local = Buffer.alloc(30 + nameBuf.byteLength)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(compBuf.byteLength, 18)
    local.writeUInt32LE(rawBuf.byteLength, 22)
    local.writeUInt16LE(nameBuf.byteLength, 26)
    nameBuf.copy(local, 30)
    localParts.push(local, compBuf)

    const central = Buffer.alloc(46 + nameBuf.byteLength)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(compBuf.byteLength, 20)
    central.writeUInt32LE(rawBuf.byteLength, 24)
    central.writeUInt16LE(nameBuf.byteLength, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.byteLength + compBuf.byteLength
  }

  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.byteLength, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

describe('workspace-knowledge Domain 1A upgrades', () => {
  it('treats all active organization pages (project, wiki, collection, folder, null) as editable docs', async () => {
    const { domain, owner, human, registry, space } = await mk()
    const created = await registry.createPage({
      spaceId: space.id,
      title: 'Project Hub',
      parentId: null,
      actorId: owner,
      kind: 'organization',
      organizationRole: 'project',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: 'Hello',
    })
    expect(isDoc(created.page)).toBe(true)
    expect(isDoc({ ...created.page, organizationRole: 'wiki' })).toBe(true)
    expect(isDoc({ ...created.page, organizationRole: 'collection' })).toBe(true)
    expect(isDoc({ ...created.page, organizationRole: null })).toBe(true)

    const fetched = domain.get('doc', EntityId(created.page.id), human(owner))
    expect(fetched?.['kind']).toBe('page')
    expect(fetched?.['title']).toBe('Project Hub')
    // Non-prose project container records are excluded from docs.
    expect(isDoc({ ...created.page, organizationRole: 'project', bodyKind: 'structured' as never })).toBe(false)
  })

  it('resolves the ledger owner sentinel to the Space owner principal id instead of emitting raw owner', async () => {
    const { domain, owner, human, registry, space } = await mk()
    const created = await registry.createPage({
      spaceId: space.id,
      title: 'Seeded Overview',
      parentId: null,
      actorId: 'owner',
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: '# Seeded\n\nBody text.',
    })
    const fetched = domain.get('doc', EntityId(created.page.id), human(owner))
    expect(fetched?.['by']).toBe(owner)
    expect(fetched?.['by']).not.toBe('owner')
  })

  it('resolves legacy cantilune://, dsh://, and two-segment workspace/<kind>/<id> URIs for docs, files, and attachments', async () => {
    const { domain, owner, human } = await mk()
    const actor = human(owner)
    const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Spec Doc', text: 'body' }, actor)).value.id
    expect(domain.resolveEntityRef('doc', `cantilune://workspace/doc/${docId}`, actor).status).toBe('exact')
    expect(domain.resolveEntityRef('doc', `dsh://doc/${docId}`, actor).status).toBe('exact')
    expect(domain.resolveEntityRef('doc', `orsus://workspace/page/${docId}`, actor).status).toBe('exact')

    const fileId = ok<{ id: string }>(await domain.act('createFile', { name: 'notes.md', body: 'hi' }, actor)).value.id
    expect(domain.resolveEntityRef('file', `cantilune://workspace/file/${fileId}`, actor).status).toBe('exact')
    expect(domain.resolveEntityRef('file', `dsh://file/${fileId}`, actor).status).toBe('exact')

    const attId = ok<{ id: string }>(await domain.act('addAttachment', { doc: docId, name: 'spec.pdf', size: 10 }, actor)).value.id
    expect(domain.resolveEntityRef('attachment', `cantilune://workspace/attachment/${attId}`, actor).status).toBe('exact')
    expect(domain.resolveEntityRef('attachment', `dsh://attachment/${attId}`, actor).status).toBe('exact')
  })

  it('normalizes recursive nested blocks (children, columns, tabs) and preserves legacy string compatibility', () => {
    const legacy = normalizeNestedBlocks('Line 1\nLine 2')
    expect(legacy.map(b => b.text)).toEqual(['Line 1', 'Line 2'])

    const nested = normalizeNestedBlocks([
      {
        id: 't1',
        type: 'toggle',
        text: 'Parent',
        children: [{ id: 'c1', type: 'p', text: 'Nested child' }],
      },
      {
        id: 'col1',
        type: 'columns',
        text: '',
        columns: [
          [{ id: 'l1', type: 'p', text: 'Left col' }],
          [{ id: 'r1', type: 'p', text: 'Right col' }],
        ],
      },
      {
        id: 'tab1',
        type: 'tabs',
        text: '',
        tabs: [
          { id: 'a', label: 'Tab A', blocks: [{ id: 'ta1', type: 'p', text: 'Inside Tab A' }] },
        ],
      },
    ])
    expect(nested).toHaveLength(3)
    expect(nested[0]?.children?.[0]?.text).toBe('Nested child')
    expect(nested[1]?.columns?.[1]?.[0]?.text).toBe('Right col')
    expect(nested[2]?.tabs?.[0]?.blocks[0]?.text).toBe('Inside Tab A')
    expect(flattenNestedBlocksText(nested)).toContain('Inside Tab A')
  })

  it('extracts inline HTML/table/text previews for .docx, .xlsx, .pptx, .csv, .md, .json, and previewDocAsset RPC', async () => {
    const docxBytes = buildMinimalZip([
      {
        name: 'word/document.xml',
        content: '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Design Spec</w:t></w:r></w:p><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p></w:body></w:document>',
        deflate: true,
      },
    ])
    const docxPreview = extractDocumentPreview('spec.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docxBytes)
    expect(docxPreview).toMatchObject({ format: 'docx', kind: 'html' })
    expect(docxPreview.html).toContain('<h1>Design Spec</h1>')
    expect(docxPreview.text).toContain('Hello & welcome')

    const xlsxBytes = buildMinimalZip([
      { name: 'xl/sharedStrings.xml', content: '<sst><si><t>Name</t></si><si><t>Score</t></si><si><t>Alice</t></si></sst>', deflate: true },
      { name: 'xl/workbook.xml', content: '<workbook><sheets><sheet name="Summary" sheetId="1"/></sheets></workbook>', deflate: true },
      { name: 'xl/worksheets/sheet1.xml', content: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>98</v></c></row></sheetData></worksheet>', deflate: true },
    ])
    const xlsxPreview = extractDocumentPreview('metrics.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsxBytes)
    expect(xlsxPreview).toMatchObject({ format: 'xlsx', kind: 'table' })
    expect(xlsxPreview.sheets?.[0]?.name).toBe('Summary')
    expect(xlsxPreview.sheets?.[0]?.rows).toEqual([['Name', 'Score'], ['Alice', '98']])

    const pptxBytes = buildMinimalZip([
      { name: 'ppt/slides/slide1.xml', content: '<p:sld><a:p><a:r><a:t>Q4 Launch</a:t></a:r></a:p><a:p><a:r><a:t>Key milestones</a:t></a:r></a:p></p:sld>', deflate: true },
    ])
    const pptxPreview = extractDocumentPreview('deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pptxBytes)
    expect(pptxPreview).toMatchObject({ format: 'pptx', kind: 'html' })
    expect(pptxPreview.slides?.[0]?.lines).toEqual(['Q4 Launch', 'Key milestones'])

    const csvPreview = extractDocumentPreview('data.csv', 'text/csv', Buffer.from('A,B\n1,"two,2"\n', 'utf8'))
    expect(csvPreview).toMatchObject({ format: 'csv', kind: 'table' })
    expect(csvPreview.sheets?.[0]?.rows).toEqual([['A', 'B'], ['1', 'two,2']])

    const jsonPreview = extractDocumentPreview('cfg.json', 'application/json', Buffer.from('{"ok":true}', 'utf8'))
    expect(jsonPreview).toMatchObject({ format: 'json', kind: 'json' })
    expect(extractDocumentPreview('broken.docx', '', Buffer.from('not a zip'))).toMatchObject({ format: 'unsupported', kind: 'unsupported' })
    expect(jsonPreview.text).toContain('"ok": true')

    const { domain, owner, human } = await mk()
    const actor = human(owner)
    const uploaded = ok<{ id: string }>(await domain.act('uploadDocAsset', {
      name: 'spec.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      dataBase64: docxBytes.toString('base64'),
    }, actor)).value
    const preview = ok<{ format: string; kind: string; text?: string }>(await domain.act('previewDocAsset', { id: uploaded.id }, actor)).value
    expect(preview).toMatchObject({ format: 'docx', kind: 'html' })
    expect(preview.text).toContain('Design Spec')

    const fetched = ok<{ preview?: { kind: string } }>(await domain.act('getDocAsset', { id: uploaded.id, includePreview: true }, actor)).value
    expect(fetched.preview?.kind).toBe('html')

    const createdDoc = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Excerpt Check',
      text: '# Heading\n\nConcise **plain** summary for [Guide](orsus://workspace/doc/other).',
    }, actor)).value
    const listed = domain.query('doc', {}, actor)
    const listedDoc = listed.items.find(item => item.id === createdDoc.id)
    expect(listedDoc?.['body']).toBeUndefined()
    expect(listedDoc?.['excerpt']).toBe('Heading Concise plain summary for Guide.')
  })
})
