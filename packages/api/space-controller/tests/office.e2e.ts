/** Real Office conversion retains the original downloadable bytes. */
import { readFile } from 'node:fs/promises'
import { Context } from '@moonweaveai/cordis'
import OfficeToPdf from '@moonweaveai/cantilune-office-to-pdf'
import { expect, it } from 'vitest'
import { documentInputText } from '../src/input.ts'
import { previewOfficeFile } from '../src/office.ts'

it('renders an authorized document and retains its original after conversion failure', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(OfficeToPdf, { maxConcurrentConversions: 1 })
    const bytes = await readFile(new URL('../../../bundle/web-app/tests/fixtures/document-conversion.docx', import.meta.url))
    const original = { kind: 'bytes' as const, mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: bytes.toString('base64') }
    const rendered = await previewOfficeFile(ctx.officeToPdf, 'document-revision', 'notes.docx', original, AbortSignal.timeout(30_000))
    expect(rendered).toMatchObject(original)
    if (rendered.kind !== 'bytes') throw new Error('expected downloadable original bytes')
    expect(rendered.previewError).toBeUndefined()
    expect(rendered.preview?.mediaType).toBe('application/pdf')
    expect(Buffer.from(rendered.preview?.data ?? '', 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    const input = await documentInputText(rendered, 1_000_000, AbortSignal.timeout(30_000))
    expect(input).toContain('Office preview ready')
    await expect(documentInputText(rendered, 1, AbortSignal.timeout(30_000))).rejects.toThrow('input limit')

    const invalid = { ...original, data: Buffer.from('not an Office file').toString('base64') }
    const failed = await previewOfficeFile(ctx.officeToPdf, 'invalid-revision', 'notes.docx', invalid, AbortSignal.timeout(30_000))
    expect(failed).toMatchObject(invalid)
    if (failed.kind !== 'bytes') throw new Error('expected downloadable original bytes')
    expect(failed.preview).toBeUndefined()
    expect(failed.previewError).toBeTruthy()
  } finally {
    await ctx.fiber.dispose()
  }
})
