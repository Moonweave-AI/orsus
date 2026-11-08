import { describe, expect, it } from 'vitest'
import { openReviewOutstandingAwardDetail as detail, openReviewOutstandingAwardRoute as route } from '../../src/platform-batches/wave4/d10-openreview-awards.ts'

const winner = { id: 'winning001', title: 'Winning paper', url: 'https://openreview.net/forum?id=winning001' }
const finalist = { id: 'finalist01', title: 'Finalist paper', url: 'https://openreview.net/forum?id=finalist01' }
const citation = (paper: typeof winner) => `<a href="${paper.url}">${paper.title}</a>`

function announcement(content: string): string {
  return `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>https://blog.tmlr.org/2025/announcing-the-2025-tmlr-outstanding-certification</id>
      <title>Announcing the 2025 TMLR Outstanding Certification</title>
      <link rel="alternate" href="https://blog.tmlr.org/2025/announcing-the-2025-tmlr-outstanding-certification/"/>
      <content type="html"><![CDATA[${content}]]></content>
    </entry>
  </feed>`
}

describe('TMLR Outstanding Certification', () => {
  it('collects annual winners and excludes the separate finalists list', () => {
    const feed = announcement(`
      <p>The committee is pleased to award the Outstanding Certification to the following paper:</p>
      <ul><li>${citation(winner)}</li></ul>
      <p>The committee also recognizes three papers as Outstanding Certification Finalists:</p>
      <ul><li>${citation(finalist)}</li></ul>`)
    expect(route.parse!(feed)).toEqual([{ ...winner, summary: 'TMLR · 2025 Outstanding Certification' }])
    expect(() => route.parse!(announcement(`<ul><li>${citation(finalist)}</li></ul>`)))
      .toThrow('Invalid TMLR Outstanding Certification announcement')
  })

  it('opens the retained native submission only with its own award and exact forum ID', () => {
    const note = {
      id: winner.id, forum: winner.id, content: {
        venueid: { value: 'TMLR' }, certifications: { value: ['Featured Certification', 'Outstanding Certification'] },
        abstract: { value: 'Published abstract.' },
      },
    }
    expect(detail.resolve(winner, 'F4')?.searchParams.get('term')).toBe(winner.title)
    expect(detail.resolve({ ...winner, url: finalist.url }, 'F4')).toBeUndefined()
    expect(detail.parse(JSON.stringify({ notes: [{ ...note, id: finalist.id, forum: finalist.id }, note] }), winner))
      .toEqual({ text: 'Published abstract.', format: 'text' })
    expect(detail.parse(JSON.stringify({ notes: [{ ...note, forum: finalist.id }] }), winner)).toBeUndefined()
    const content = { ...note.content, certifications: { value: ['Featured Certification'] } }
    expect(detail.parse(JSON.stringify({ notes: [{ ...note, content }] }), winner)).toBeUndefined()
  })
})
