/** Office previews retain the authorized source bytes alongside the derived PDF. */
import { extname } from 'node:path'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { OfficeToPdf, OfficeSourceKey } from '@moonweaveai/cantilune-office-to-pdf'
import type { SpaceBodyValue } from './types.ts'

/**
 * Convert an authorized immutable Office revision using the shared bounded provider.
 * @param converter - active Host Office conversion provider, if installed.
 * @param revisionId - immutable revision used as the provider source identity.
 * @param fileName - original file name selecting its Office format.
 * @param body - original authorized response, preserved for download.
 * @param signal - preview cancellation and deadline.
 * @returns original bytes with a PDF preview or an explicit conversion failure.
 */
export async function previewOfficeFile(
  converter: OfficeToPdf | undefined, revisionId: string, fileName: string, body: SpaceBodyValue, signal: AbortSignal,
): Promise<SpaceBodyValue> {
  const extension = extname(fileName).slice(1).toLowerCase()
  if (body.kind !== 'bytes' || (extension !== 'doc' && extension !== 'docx' && extension !== 'ppt' && extension !== 'pptx')) return body
  if (converter === undefined) return { ...body, previewError: 'Office conversion is unavailable on this host.' }
  try {
    const result = await converter.convert({
      extension, priority: 'foreground',
      source: {
        key: brandString<OfficeSourceKey>(`space/revision/${revisionId}`), version: revisionId,
        bytes: Buffer.byteLength(body.data, 'base64'),
        read: (readSignal, maxBytes) => {
          readSignal.throwIfAborted()
          const bytes = Buffer.from(body.data, 'base64')
          if (bytes.byteLength > maxBytes) throw new Error('The Office file exceeds the conversion input limit.')
          return Promise.resolve({ bytes, version: revisionId })
        },
      },
    }, signal)
    return { ...body, preview: { mediaType: 'application/pdf', data: Buffer.from(result.pdf).toString('base64') } }
  } catch (error) {
    return { ...body, previewError: error instanceof Error ? error.message : 'Office conversion failed.' }
  }
}
