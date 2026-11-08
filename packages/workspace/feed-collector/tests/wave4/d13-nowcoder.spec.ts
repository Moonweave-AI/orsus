import { expect, it, vi } from 'vitest'
import { wave4D13TopicInputs } from '../../src/platform-batches/wave4/d13.ts'

const topic = 'b8fb04662b3e4a3698d028cff4f643f2'
const moment = '34dd692b16c84c059daeb00866533d96'
const host = 'https://gw-c.nowcoder.com'
const adapter = wave4D13TopicInputs.get('牛客求职讨论流')!

function success(data: object) {
  return Response.json({ code: 0, success: true, data })
}

function discussion(id: string, beMyOnly = false) {
  return { contentType: 250, contentId: id, contentData: {
    id, entityType: 8, beMyOnly, title: 'Interview', content: 'Discussion body', createTime: 1793167445000,
  } }
}

it('reads the verified topic and follows newest-page order across public posts', async () => {
  const url = adapter.resolve(`https://www.nowcoder.com/creation/subject/${topic}`, 'F3')!
  expect(url.href).toBe(`${host}/api/sparta/subject/detail?uuid=${topic}`)
  expect(adapter.resolve(topic.toUpperCase(), 'F3')?.href).toBe(url.href)
  expect(adapter.resolve('72175', 'F3')).toBeUndefined()
  expect(adapter.resolve(topic, 'F5')).toBeUndefined()
  expect(adapter.resolve(`https://example.org/creation/subject/${topic}`, 'F3')).toBeUndefined()
  const short = { contentType: 74, contentId: '2937570', momentData: {
    id: 2937570, uuid: moment, status: 0, beMyOnly: false, content: 'Moment body',
  } }
  const mismatch = { ...discussion('88'), contentId: '89' }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(success({ uuid: topic, content: 'Internship interviews' }))
    .mockResolvedValueOnce(success({ current: 1, totalPage: 3, records: [short, discussion('944957587303186432'), discussion('91', true), mismatch] }))
    .mockResolvedValueOnce(success({ current: 2, totalPage: 3, records: [short, discussion('92')] }))
  const rows = await adapter.readFixed!(url, request)
  expect(rows.map(({ id, content }) => [id, content?.text])).toEqual([
    [moment, 'Moment body'], ['944957587303186432', 'Discussion body'], ['92', 'Discussion body'],
  ])
  expect(rows[0]?.url).toBe(`https://www.nowcoder.com/feed/main/detail/${moment}`)
  expect(rows[1]?.url).toBe('https://www.nowcoder.com/discuss/944957587303186432')
  expect(request.mock.calls.map(([target]) => new Request(target).url)).toEqual([
    url.href,
    `${host}/api/sparta/subject/newest-content?uuid=${topic}&pageNo=1`,
    `${host}/api/sparta/subject/newest-content?uuid=${topic}&pageNo=2`,
  ])
})

it('rejects a mismatched topic and distinguishes its valid empty state', async () => {
  const url = adapter.resolve(topic, 'F3')!
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(success({ uuid: moment, content: 'Wrong topic' }))
  await expect(adapter.readFixed!(url, request)).rejects.toThrow('Unexpected Nowcoder topic identity')
  expect(request).toHaveBeenCalledOnce()
  request.mockReset()
    .mockResolvedValueOnce(success({ uuid: topic, content: 'Empty topic' }))
    .mockResolvedValueOnce(success({ current: 0, totalPage: 0, records: [] }))
  await expect(adapter.readFixed!(url, request)).resolves.toEqual([])
})
