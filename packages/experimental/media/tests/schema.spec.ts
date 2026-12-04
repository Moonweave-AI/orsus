import { describe, expect, it } from 'vitest'
import { MediaJobId, mediaJobSchema, type MediaJobRecord } from '../src/index.ts'

const record = {
  id: 'media-1', operation: 'generateImage', status: 'succeeded', provider: 'replay', model: 'replay-image-1', at: 5,
  sessionId: 's1', units: 1, costMicros: 40_000, ledgerTurn: 2 ** 40,
  images: [{ attachmentId: 'a1', mediaType: 'image/png', bytes: 9, width: 2, height: 2 }],
  files: [{ attachmentId: 'f1', name: 'media-1-1.c2pa', bytes: 3 }],
  code: 'MEDIA_PROVIDER_REFUSED',
}

describe('media_job schema', () => {
  it('parses a stored record and brands its ids', () => {
    const parsed: MediaJobRecord = mediaJobSchema.parse(record)
    expect(parsed.id).toBe(MediaJobId('media-1'))
    expect(parsed).toMatchObject({ sessionId: 's1', ledgerTurn: 2 ** 40, code: 'MEDIA_PROVIDER_REFUSED' })
    expect(mediaJobSchema.parse({ ...record, sessionId: undefined, ledgerTurn: undefined, code: undefined }).sessionId).toBeUndefined()
  })

  it('rejects rows that no writer produces', () => {
    for (const bad of [
      { ...record, status: 'pending' }, { ...record, costMicros: -1 }, { ...record, units: 1.5 }, { ...record, id: '' },
      { ...record, code: 'MEDIA_UNKNOWN' }, { ...record, images: [{ ...record.images[0], mediaType: 'image/bmp' }] },
      { ...record, files: [{ ...record.files[0], name: '' }] },
    ]) expect(mediaJobSchema.safeParse(bad).success).toBe(false)
  })
})
