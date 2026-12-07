/** Authorized file inputs use real parsers and retain all sheet coordinates. */
import { expect, it } from 'vitest'
import { utils, write } from 'xlsx'
import { renderWebBody } from '@moonweaveai/cantilune-tool-web'
import { documentInputText, proseSelectionText } from '../src/input.ts'

it('projects all sheets with empty cells and rejects an oversized projection', async () => {
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Name', 'Empty', 'Amount'], ['Alpha', null, 18]]), 'Measurements')
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Notes'], ['Checked']]), 'Evidence')
  const written: unknown = write(workbook, { bookType: 'xlsx', type: 'buffer' })
  if (!Buffer.isBuffer(written)) throw new Error('the spreadsheet writer did not return bytes')
  const bytes = written
  const body = { kind: 'bytes' as const, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    data: bytes.toString('base64') }
  expect(await documentInputText(body, 10_000, new AbortController().signal)).toBe(
    'Sheet Measurements\nName,Empty,Amount\nAlpha,,18\n\nSheet Evidence\nNotes\nChecked')
  await expect(documentInputText(body, 1, new AbortController().signal)).rejects.toThrow('input limit')
})

it('does not pretend unsupported bytes have readable content and surfaces conversion failure', async () => {
  const body = { kind: 'bytes' as const, mediaType: 'application/octet-stream', data: Buffer.from([0, 255]).toString('base64') }
  expect(await documentInputText(body, 100, new AbortController().signal)).toBeNull()
  await expect(documentInputText({ ...body, previewError: 'Conversion unavailable' }, 100,
    new AbortController().signal)).rejects.toThrow('Conversion unavailable')
})

it('locates visible selections through Markdown formatting without moving their offsets', () => {
  const text = proseSelectionText('**Alpha** and [Beta](https://example.com), ~~old~~ and `$literal` plus $12 \\alpha$.')
  expect(text).toBe('Alpha and Beta, old and $literal plus $12 \\alpha$.')
  expect(text.slice(0, 5)).toBe('Alpha')
  expect(text.slice(10, 14)).toBe('Beta')
})

it('projects retrieved HTML into readable source content without scripts or hidden text', () => {
  const projected = renderWebBody({ kind: 'html', content: '<h1>Research</h1><p>Measured <b>18</b> units.</p><script>hidden</script>' }, 1000)
  expect(projected).toEqual({ text: '# Research\n\nMeasured **18** units.', sourceTruncated: false })
})
