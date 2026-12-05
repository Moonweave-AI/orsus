import { describe, expect, it } from 'vitest'
import { REDACTED_CREDENTIAL, REDACTED_HOST_PATH, TRUNCATION_MARK, scrubCaptured } from '../src/scrub.ts'

describe('scrubCaptured', () => {
  it.each([
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization: [redacted-credential]'],
    ['key sk-abcdefghijklmnopqrstuvwx used', 'key [redacted-credential] used'],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789 here', '[redacted-credential] here'],
    ['AKIAABCDEFGHIJKLMNOP', '[redacted-credential]'],
    ['https://user:pass@example.com/x', 'https://[redacted-credential]@example.com/x'],
    ['{"password": "hunter2", "ok": 1}', '{"password": [redacted-credential], "ok": 1}'],
    ['export API_TOKEN=abc123', 'export API_TOKEN=[redacted-credential]'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----', '[redacted-credential]'],
    ['jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl end', 'jwt [redacted-credential] end'],
  ])('removes the credential in %j', (input, expected) => {
    expect(scrubCaptured(input, 500)).toBe(expected)
  })

  it.each([
    ['open /Users/ada/project/a.ts now', 'open [host-path] now'],
    ['open ~/notes/todo.md now', 'open [host-path] now'],
    ['at C:\\Users\\ada\\a.ts', 'at [host-path]'],
    ['at \\\\server\\share\\file', 'at [host-path]'],
    ['{"path":"/home/ada/.ssh/id"}', '{"path":"[host-path]"}'],
    ['open /Users/小明/project/a.ts now', 'open [host-path] now'],
    ['see /home/josé/notes/x', 'see [host-path]'],
    ['file:///Users/ada/x.md', '[host-path]'],
    ['read FILE://localhost/home/ada/a.txt now', 'read [host-path] now'],
  ])('removes the Host path in %j', (input, expected) => {
    expect(scrubCaptured(input, 500)).toBe(expected)
  })

  it('keeps URLs, ratios, and ordinary prose', () => {
    const text = 'See https://example.com/a/b and use and/or 3/4 of the time.'
    expect(scrubCaptured(text, 500)).toBe(text)
  })

  it('never splits a surrogate pair when it cuts', () => {
    expect(scrubCaptured('ab😀', 3)).toBe(`ab${TRUNCATION_MARK}`)
    expect(scrubCaptured('ab😀', 4)).toBe('ab😀')
    expect(scrubCaptured('a😀😀', 3)).toBe(`a😀${TRUNCATION_MARK}`)
  })

  it('bounds the length', () => {
    expect(scrubCaptured('x'.repeat(10), 4)).toBe(`xxxx${TRUNCATION_MARK}`)
    expect(scrubCaptured('xxxx', 4)).toBe('xxxx')
    expect(REDACTED_CREDENTIAL).not.toBe(REDACTED_HOST_PATH)
  })
})
