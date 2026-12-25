/**
 * S3 Storage against a real local VersityGW server. Runs only when `S3_URL`, `S3_ACCESS`, `S3_SECRET`, and `S3_BUCKET`
 * are set.
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { s3 } from '../../src/apps/s3.ts'
import { appContext, dataOf, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const configured = env('S3_URL') !== '' && env('S3_ACCESS') !== '' && env('S3_SECRET') !== '' && env('S3_BUCKET') !== ''

describe.skipIf(!configured)('a real S3 server (VersityGW)', () => {
  const baseUrl = env('S3_URL')
  const bucket = env('S3_BUCKET')
  const context = (
    overrides: {
      readonly accessKeyId?: string
      readonly secretAccessKey?: string
      readonly region?: string
      readonly maxItems?: number
    } = {},
  ) =>
    appContext(s3, {
      baseUrl,
      values: {
        accessKeyId: overrides.accessKeyId ?? env('S3_ACCESS'),
        secretAccessKey: overrides.secretAccessKey ?? env('S3_SECRET'),
        region: overrides.region ?? '',
      },
      maxItems: overrides.maxItems ?? 50,
    })

  it('checks sign-in, covers every read and write, multi-page listing, not-found paths, and presentation', async () => {
    // 1. Sign-in accepted (default and explicit region) and refused (bad access key, bad secret, empty keys, wrong region).
    const checked = await s3.check(context())
    expect(checked.account).not.toBe('')
    expect(checked.detail?.en).toMatch(/^\d+ buckets$/u)
    await expect(s3.check(context({ region: 'us-east-1' }))).resolves.toMatchObject({ account: checked.account })

    await expect(s3.check(context({ accessKeyId: 'INVALID_ORSUS_KEY' }))).rejects.toMatchObject({ problem: 'signed-out', status: 403 })
    await expect(s3.check(context({ secretAccessKey: 'invalid-orsus-secret' }))).rejects.toMatchObject({ problem: 'signed-out', status: 403 })
    await expect(s3.check(context({ accessKeyId: '', secretAccessKey: '' }))).rejects.toMatchObject({ problem: 'signed-out', status: 403 })
    await expect(s3.check(context({ region: 'eu-west-1' }))).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(s3, 'buckets.list', {}, context({ secretAccessKey: 'invalid-orsus-secret' }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 403,
    })

    const stamp = Date.now()
    const rootPrefix = `orsus-check-${stamp}/`
    const createdKeys: string[] = []
    const missingBucket = `orsus-missing-bucket-${stamp}`

    const write = async (key: string, content: string, contentType?: string) => {
      createdKeys.push(key)
      return run(s3, 'objects.write', contentType === undefined ? { bucket, key, content } : { bucket, key, content, contentType }, context())
    }

    try {
      // 2. Read buckets.list and empty prefix objects.list.
      const buckets = await run(s3, 'buckets.list', {}, context())
      expect(buckets.more).toBe(false)
      const bucketRows = dataOf<readonly { name: string; created?: string }[]>(buckets)
      const ownBucket = bucketRows.find(row => row.name === bucket)
      expect(ownBucket).toBeDefined()
      expect(ownBucket?.created).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

      const emptyList = await run(s3, 'objects.list', { bucket, prefix: rootPrefix }, context())
      expect(emptyList).toEqual({ more: false, data: { bucket, objects: [] } })

      // 3. Write objects (root-level, default text/plain, JSON with UTF-8, empty, special keys, large) and read back.
      const rootKey = `orsus-root-${stamp}.txt`
      await write(rootKey, 'root-level')
      const bucketWide = await run(s3, 'objects.list', { bucket }, context())
      expect(dataOf<{ objects: readonly { key: string }[] }>(bucketWide).objects).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: rootKey })]),
      )

      const plainKey = `${rootPrefix}notes/hello.txt`
      const plainContent = `Hello S3 ${stamp}\nSecond line`
      const writtenPlain = await write(plainKey, plainContent)
      expect(writtenPlain.preview).toBe(`Write object ${bucket}/${plainKey} (text/plain; charset=utf-8)\n\n${plainContent}`)
      const plainMeta = writtenPlain.data as { bucket: string; key: string; size: number; etag: string }
      expect(plainMeta).toMatchObject({ bucket, key: plainKey, size: Buffer.byteLength(plainContent, 'utf8') })
      expect(plainMeta.etag).toMatch(/^"[0-9a-f]+"$/u)

      const plainInfo = await run(s3, 'objects.info', { bucket, key: plainKey }, context())
      expect(plainInfo.data).toMatchObject({
        bucket,
        key: plainKey,
        size: plainMeta.size,
        contentType: 'text/plain; charset=utf-8',
        etag: plainMeta.etag,
      })
      expect((plainInfo.data as { modified?: string }).modified).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

      const plainRead = await run(s3, 'objects.read', { bucket, key: plainKey }, context())
      expect(plainRead.data).toMatchObject({
        bucket,
        key: plainKey,
        size: plainMeta.size,
        contentType: 'text/plain; charset=utf-8',
        etag: plainMeta.etag,
        text: plainContent,
      })
      expect((plainRead.data as { modified?: string }).modified).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

      // HEAD with invalid credentials has no response body in HTTP and surfaces as 403 forbidden.
      await expect(run(s3, 'objects.info', { bucket, key: plainKey }, context({ accessKeyId: 'INVALID_ORSUS_KEY' }))).rejects.toMatchObject({
        problem: 'forbidden',
        status: 403,
      })

      // Overwrite existing object with new content and contentType, then verify updated metadata and text.
      const updatedContent = `{"stamp":${stamp},"label":"你好"}`
      const overwritten = await run(s3, 'objects.write', {
        bucket,
        key: plainKey,
        content: updatedContent,
        contentType: 'application/json',
      }, context())
      expect(overwritten.preview).toBe(`Write object ${bucket}/${plainKey} (application/json)\n\n${updatedContent}`)
      const updatedMeta = overwritten.data as { size: number; etag: string }
      expect(updatedMeta.size).toBe(Buffer.byteLength(updatedContent, 'utf8'))
      expect(updatedMeta.etag).not.toBe(plainMeta.etag)
      await expect(run(s3, 'objects.info', { bucket, key: plainKey }, context())).resolves.toMatchObject({
        data: { bucket, key: plainKey, size: updatedMeta.size, contentType: 'application/json', etag: updatedMeta.etag },
      })
      await expect(run(s3, 'objects.read', { bucket, key: plainKey }, context())).resolves.toMatchObject({
        data: { bucket, key: plainKey, size: updatedMeta.size, contentType: 'application/json', etag: updatedMeta.etag, text: updatedContent },
      })

      // Empty object and large (>60_000 char) clipped read.
      const emptyKey = `${rootPrefix}notes/empty.txt`
      await write(emptyKey, '')
      await expect(run(s3, 'objects.info', { bucket, key: emptyKey }, context())).resolves.toMatchObject({
        data: { bucket, key: emptyKey, size: 0, contentType: 'text/plain; charset=utf-8' },
      })
      await expect(run(s3, 'objects.read', { bucket, key: emptyKey }, context())).resolves.toMatchObject({
        data: { bucket, key: emptyKey, size: 0, text: '' },
      })

      const bigKey = `${rootPrefix}notes/large.txt`
      const bigBody = 'a'.repeat(60_050)
      await write(bigKey, bigBody)
      const bigRead = await run(s3, 'objects.read', { bucket, key: bigKey }, context())
      const bigData = bigRead.data as { size: number; text: string }
      expect(bigData.size).toBe(60_050)
      expect(bigData.text.length).toBe(60_000)
      expect(bigData.text.endsWith('…')).toBe(true)

      // Special characters in keys (quotes, &, +, space, ?, #, Unicode) round-trip through SigV4 and XML entity decoding.
      const specialPrefix = `${rootPrefix}special/`
      const specialKeys = [
        `${specialPrefix}a'b.txt`,
        `${specialPrefix}c"d&e.txt`,
        `${specialPrefix}f g+h?i#j.txt`,
        `${specialPrefix}中文/测试.txt`,
      ]
      const writtenSpecialEtags = new Map<string, string>()
      for (const key of specialKeys) {
        const out = await write(key, `body:${key}`)
        writtenSpecialEtags.set(key, (out.data as { etag: string }).etag)
        await expect(run(s3, 'objects.read', { bucket, key }, context())).resolves.toMatchObject({
          data: { key, text: `body:${key}` },
        })
      }
      const listedSpecial = await run(s3, 'objects.list', { bucket, prefix: specialPrefix }, context())
      expect(listedSpecial.more).toBe(false)
      const specialRows = (
        dataOf<{ objects: readonly { key: string; etag: string; size: number; modified: string }[] }>(listedSpecial)
      ).objects
      expect(specialRows.map(row => row.key).toSorted()).toEqual([...specialKeys].toSorted())
      for (const row of specialRows) {
        expect(row.etag).toBe(writtenSpecialEtags.get(row.key))
        expect(row.etag).not.toContain('&#34;')
      }

      // 4. Multi-page ListObjectsV2 continuation-token traversal (3 folders + 3 files with delimiter="/").
      // With maxItems=2, VersityGW returns max-keys=2 per page (CommonPrefixes + Contents combined), requiring 3 pages:
      // page 1: d1/, d2's/ -> page 2 (continuation-token with decoded apostrophe): d3"q/, f1'a.txt
      // -> page 3: f2"b.txt, f3.txt.
      const pagedPrefix = `${rootPrefix}paged/`
      await write(`${pagedPrefix}d1/item.txt`, 'd1')
      await write(`${pagedPrefix}d2's/item.txt`, 'd2')
      await write(`${pagedPrefix}d3"q/item.txt`, 'd3')
      await write(`${pagedPrefix}f1'a.txt`, 'f1')
      await write(`${pagedPrefix}f2"b.txt`, 'f2')
      await write(`${pagedPrefix}f3.txt`, 'f3')

      const twoItems = await run(s3, 'objects.list', { bucket, prefix: pagedPrefix, delimiter: '/' }, context({ maxItems: 2 }))
      expect(twoItems.more).toBe(true)
      const twoData = dataOf<{ bucket: string; objects: readonly { key: string; etag: string }[]; prefixes: readonly string[] }>(twoItems)
      expect(twoData.bucket).toBe(bucket)
      expect(twoData.prefixes).toEqual([`${pagedPrefix}d1/`, `${pagedPrefix}d2's/`, `${pagedPrefix}d3"q/`])
      expect(twoData.objects.map(item => item.key)).toEqual([`${pagedPrefix}f1'a.txt`, `${pagedPrefix}f2"b.txt`])
      expect(twoData.objects.every(item => /^"[0-9a-f]+"$/u.test(item.etag))).toBe(true)

      // With maxItems=3, page 1 returns the 3 prefixes and page 2 returns all 3 files with IsTruncated=false.
      const threeItems = await run(s3, 'objects.list', { bucket, prefix: pagedPrefix, delimiter: '/' }, context({ maxItems: 3 }))
      expect(threeItems.more).toBe(false)
      const threeData = dataOf<{ objects: readonly { key: string }[]; prefixes: readonly string[] }>(threeItems)
      expect(threeData.prefixes).toEqual([`${pagedPrefix}d1/`, `${pagedPrefix}d2's/`, `${pagedPrefix}d3"q/`])
      expect(threeData.objects.map(item => item.key)).toEqual([`${pagedPrefix}f1'a.txt`, `${pagedPrefix}f2"b.txt`, `${pagedPrefix}f3.txt`])

      // Flat listing truncation and exact maxItems boundary.
      const flatPrefix = `${rootPrefix}flat/`
      for (const n of ['1', '2', '3', '4']) await write(`${flatPrefix}${n}.txt`, n)
      const flatTruncated = await run(s3, 'objects.list', { bucket, prefix: flatPrefix }, context({ maxItems: 2 }))
      expect(flatTruncated.more).toBe(true)
      expect(dataOf<{ objects: readonly { key: string }[] }>(flatTruncated).objects.map(item => item.key)).toEqual([
        `${flatPrefix}1.txt`,
        `${flatPrefix}2.txt`,
      ])
      const flatExact = await run(s3, 'objects.list', { bucket, prefix: flatPrefix }, context({ maxItems: 4 }))
      expect(flatExact.more).toBe(false)
      expect(dataOf<{ objects: readonly { key: string }[] }>(flatExact).objects).toHaveLength(4)

      // 5. Delete object and verify read-back confirms removal.
      const deleted = await run(s3, 'objects.delete', { bucket, key: emptyKey }, context())
      expect(deleted.preview).toBe(`Delete object ${bucket}/${emptyKey}`)
      expect(deleted.data).toEqual({ bucket, key: emptyKey, deleted: true })
      await expect(run(s3, 'objects.read', { bucket, key: emptyKey }, context())).rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(s3, 'objects.info', { bucket, key: emptyKey }, context())).rejects.toMatchObject({ problem: 'not-found', status: 404 })
      const afterDelete = await run(s3, 'objects.list', { bucket, prefix: `${rootPrefix}notes/` }, context())
      expect(dataOf<{ objects: readonly { key: string }[] }>(afterDelete).objects.map(item => item.key)).not.toContain(emptyKey)

      // 6. Not-found paths (missing key and missing bucket across read and write operations).
      await expect(run(s3, 'objects.read', { bucket, key: `${rootPrefix}missing.txt` }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(s3, 'objects.info', { bucket, key: `${rootPrefix}missing.txt` }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(s3, 'objects.list', { bucket: missingBucket }, context())).rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(s3, 'objects.read', { bucket: missingBucket, key: 'a.txt' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(s3, 'objects.info', { bucket: missingBucket, key: 'a.txt' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(s3, 'objects.write', { bucket: missingBucket, key: 'a.txt', content: 'x' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(s3, 'objects.delete', { bucket: missingBucket, key: 'a.txt' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })

      // 7. Presentation: live views, every read result form, and scope list against live VersityGW responses.
      const { presentation } = s3
      expect(presentation).toBeDefined()
      expect(s3.events).toBeUndefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(s3, view.operation, view.input, context())
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          const rows = Array.isArray(out.data) ? out.data : [out.data]
          expect(rows.length).toBeGreaterThan(0)
          if (form !== undefined) {
            for (const field of resultFields(form)) {
              expect(readField(rows[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const sampleInputs: Readonly<Record<string, unknown>> = {
          'buckets.list': {},
          'objects.list': { bucket, prefix: `${rootPrefix}notes/` },
          'objects.info': { bucket, key: plainKey },
          'objects.read': { bucket, key: plainKey },
        }
        expect(Object.keys(presentation.results).toSorted()).toEqual(Object.keys(sampleInputs).toSorted())
        for (const [opId, form] of Object.entries(presentation.results)) {
          const out = await run(s3, opId, sampleInputs[opId], context())
          const list: unknown = 'rows' in form && form.rows !== undefined ? readField(out.data, form.rows) : out.data
          const row: unknown = Array.isArray(list) ? (list as readonly unknown[])[0] : out.data
          expect(row, `${opId} returned no row`).toBeDefined()
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        expect(presentation.scope).toBeDefined()
        if (presentation.scope !== undefined) {
          const choices = await run(s3, presentation.scope.operation, presentation.scope.input, context())
          expect(Array.isArray(choices.data)).toBe(true)
          const rows = choices.data as readonly unknown[]
          expect(rows.length).toBeGreaterThan(0)
          const values = rows.map(row => readField(row, presentation.scope?.value ?? ''))
          expect(values).toContain(bucket)
          if (presentation.scope.label !== undefined) {
            for (const row of rows) expect(readField(row, presentation.scope.label)).toBeDefined()
          }
        }
      }
    } finally {
      for (const key of createdKeys) {
        try {
          await run(s3, 'objects.delete', { bucket, key }, context())
        } catch (_cleanupError: unknown) {
          // Best-effort cleanup so a prior assertion failure is not masked.
        }
      }
    }
  })
})
