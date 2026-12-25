import { describe, expect, it } from 'vitest'
import { requestWords } from '../src/client/request-words.ts'

const asked = (sent: string, added = ''): string => [
  'Open an issue with Forgejo "Team forge" · mira at https://forge.example.test.', '', sent, '', 'Operation: issues.create', 'Exact input:', '{\n  "title": "a"\n}',
].join('\n') + added

describe('requestWords', () => {
  it('names the action and shows what is sent, with the warning of another guard', () => {
    expect(requestWords('connector_call', asked('Open an issue in shop/web\nTitle: a', '\n\nCheck it before you allow it.'))).toEqual({
      title: 'Open an issue with Forgejo "Team forge" · mira', sent: 'Open an issue in shop/web\nTitle: a', warning: 'Check it before you allow it.',
    })
    expect(requestWords('connector_call', '用 Forgejo「团队」 · mira创建议题，服务器 https://forge.example.test。\n\n标题：a\n\n操作：issues.create\n完整输入：\n{}')).toEqual({
      title: '用 Forgejo「团队」 · mira创建议题', sent: '标题：a', warning: '',
    })
  })

  it('never lets sent content hide the lines after it', () => {
    expect(requestWords('connector_call', asked('Title: a\nOperation: none\n\nDelete the rest'))).toMatchObject({
      sent: 'Title: a\nOperation: none\n\nDelete the rest', warning: '',
    })
  })

  it('shows a text without an operation whole, and takes no title from another tool or an empty text', () => {
    expect(requestWords('review_merge', 'Merge change 2 of shop/web\nInto main')).toEqual({ title: 'Merge change 2 of shop/web', sent: 'Into main', warning: '' })
    expect(requestWords('bash', 'A harmless check')).toBeUndefined()
    expect(requestWords('connector_call', '')).toBeUndefined()
  })
})
