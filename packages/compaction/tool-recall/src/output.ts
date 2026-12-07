import type { InferValue } from '@moonweaveai/cantilune-tools'

/** Canonical `history_recall` result schema and its model-facing text rendering. @module @moonweaveai/cantilune-tool-recall/output */

/** Result schema: a segment listing or one page of a recalled segment. */
export const HISTORY_RECALL_OUTPUT = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        segments: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              rangeStart: { type: 'integer', required: true, description: 'First surface seq the segment replaced.' },
              rangeEnd: { type: 'integer', required: true, description: 'Last surface seq the segment replaced.' },
              events: { type: 'integer', required: true, description: 'Number of replaced surface events.' },
              tokens: { type: 'integer', required: true, description: 'Estimated tokens of the replaced content.' },
              preview: { type: 'string', required: true, description: 'Start of the checkpoint summary.' },
            },
          },
        },
        omitted: { type: 'integer', required: true, description: 'Older segments left out of this listing.' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', required: true },
        offset: { type: 'integer', required: true, description: 'Character offset of this page.' },
        nextOffset: { type: 'integer', description: 'Offset of the next page; absent on the last page.' },
        totalChars: { type: 'integer', required: true, description: 'Characters in the complete transcript.' },
        text: { type: 'string', required: true, description: 'Transcript page.' },
      },
    },
  ],
} as const

/** Value inferred from {@link HISTORY_RECALL_OUTPUT}. */
export type RecallValue = InferValue<typeof HISTORY_RECALL_OUTPUT>

/**
 * Render a recall value as the text the model reads.
 * @param value - the validated canonical value.
 * @returns the listing, or the transcript page followed by its continuation hint.
 */
export function renderRecall(value: RecallValue): string {
  if ('segments' in value) {
    if (value.segments.length === 0) return 'No compacted segments in this session.'
    const lines = value.segments.map(segment =>
      `${segment.id}  events #${segment.rangeStart}-#${segment.rangeEnd} (${segment.events} events, ~${segment.tokens} tokens): ${segment.preview}`)
    if (value.omitted > 0) lines.push(`(${value.omitted} older segments omitted)`)
    return lines.join('\n')
  }
  const tail = value.nextOffset === undefined
    ? ''
    : `\n\n[page ends at character ${value.nextOffset} of ${value.totalChars}; call history_recall with id "${value.id}" and offset ${value.nextOffset} to continue]`
  return `${value.text}${tail}`
}
