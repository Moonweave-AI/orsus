/** Attribution used by the document encoder and the source cross-encoder. */

/** Revision of the text represented by an indexed source vector. */
export const SOURCE_DOCUMENT_VERSION = 'source_document.v1'

/**
 * Frame a literal source excerpt with its recorded attribution for retrieval models.
 * @param source - Original excerpt, observed role, optional named speaker, and event timestamp.
 * @returns A retrieval document. The literal excerpt keeps its own offsets in storage and reader receipts.
 */
export function sourceDocumentText(source: {
  readonly text: string
  readonly speaker_id?: string | undefined
  readonly speaker_identity_kind?: 'declared' | 'role' | 'unavailable' | undefined
  readonly speaker_role?: string | undefined
  readonly event_time?: string | null | undefined
}): string {
  const header = [
    source.event_time,
    source.speaker_identity_kind === 'role' || source.speaker_identity_kind === 'unavailable'
      ? undefined : source.speaker_id,
    source.speaker_role,
  ].filter((field): field is string => typeof field === 'string' && field.length > 0)
  return header.length === 0 ? source.text : `${header.join(' · ')}\n${source.text}`
}
