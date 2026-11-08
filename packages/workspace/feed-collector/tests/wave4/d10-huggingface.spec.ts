/** Public Hub discussion scope and Daily Papers body coverage. */
import { expect, it, vi } from 'vitest'
import {
  huggingFaceDiscussionDetail, huggingFaceDiscussions, huggingFacePaperDetail,
  huggingFacePaperSearch, huggingFacePublicRoutes, huggingFaceSubmitter,
} from '../../src/platform-batches/wave4/d10-huggingface.ts'

it('returns only topics belonging to the selected repository and reads visible comments', async () => {
  const repo = { name: 'openai/whisper-large-v3', type: 'model' }
  const publishedAt = '2026-11-01T00:00:00Z'
  const topic = { repo, title: 'A question', isPullRequest: false, num: 19, createdAt: publishedAt }
  const adapter = huggingFaceDiscussions
  expect(adapter.resolve('model:openai/../private', 'F3')).toBeUndefined()
  const url = adapter.resolve('model:openai/whisper-large-v3', 'F3')!
  expect(url.href).toBe('https://huggingface.co/api/models/openai/whisper-large-v3/discussions')
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ discussions: [
    topic, { ...topic, num: 20, isPullRequest: true }, { ...topic, num: 21, repo: { ...repo, name: 'other/repo' } },
  ] }))
  const items = await adapter.readFixed!(url, fetcher)
  expect(items).toEqual([{
    id: 'model:openai/whisper-large-v3:19', title: 'A question',
    url: 'https://huggingface.co/openai/whisper-large-v3/discussions/19', publishedAt,
  }])
  const detail = huggingFaceDiscussionDetail
  expect(detail.resolve(items[0]!, 'F3')?.href).toBe(url.href + '/19')
  expect(detail.resolve({ ...items[0]!, id: 'model:openai/../secret:19' }, 'F3')).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...topic, events: [
    { type: 'comment', author: { name: 'researcher' }, data: { hidden: false, latest: { raw: 'Initial post' } } },
    { type: 'comment', data: { hidden: true, latest: { raw: 'Hidden comment' } } },
    { type: 'status-change', data: { hidden: false, latest: { raw: 'Closure' } } },
    { type: 'comment', data: { hidden: false, latest: { raw: 'A reply' } } },
  ] }), items[0]!)).toEqual({ text: 'researcher:\nInitial post\n\n---\n\nA reply', format: 'text' })
})

it('labels Daily Papers community picks and keeps searchable abstracts separate from paper bodies', () => {
  const data = JSON.stringify([{ paper: { id: '1706.03762', summary: 'An abstract' },
    title: ' Attention ', publishedAt: '2017-06-12T00:00:00.000Z' }])
  const curated = huggingFacePublicRoutes.find(route => route.flow === 'F1')!
  expect(curated.parse!(data)).toMatchObject([{ summary: 'Hugging Face Daily Papers · community picks' }])
  const item = huggingFacePaperSearch.parse(data)[0]!
  expect(item).toEqual({ id: '1706.03762', title: 'Attention', url: 'https://huggingface.co/papers/1706.03762', summary: 'An abstract' })
  expect(huggingFaceSubmitter.resolve('akhaliq', 'F5')?.searchParams.get('submitter')).toBe('akhaliq')
  expect(huggingFacePaperSearch.resolve('R&D').searchParams.get('q')).toBe('R&D')
  const detail = huggingFacePaperDetail
  expect(detail.resolve(item, 'F5')?.href).toBe('https://huggingface.co/papers/1706.03762.md')
  expect(detail.parse('# Attention\n\n## Abstract\n\nAn abstract.', item)).toBeUndefined()
  expect(detail.parse('# Attention\n\n## Abstract\n\nAn abstract.\n\n## Methods\n\nThe paper body.', item))
    .toEqual({ text: '# Attention\n\n## Abstract\n\nAn abstract.\n\n## Methods\n\nThe paper body.', format: 'text' })
})
