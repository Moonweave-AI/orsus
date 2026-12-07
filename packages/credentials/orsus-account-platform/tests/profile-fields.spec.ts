import { expect, it } from 'vitest'
import { httpsPicture } from '../src/profile-fields.ts'

it('keeps a bounded HTTPS avatar link in normalized form', () => {
  expect(httpsPicture('https://lh3.googleusercontent.com/a b.png')).toBe('https://lh3.googleusercontent.com/a%20b.png')
})

it('discards avatar links that are absent, oversized, not URLs, or not HTTPS', () => {
  expect(httpsPicture(undefined)).toBeUndefined()
  expect(httpsPicture(`https://example.com/${'a'.repeat(2_000)}`)).toBeUndefined()
  expect(httpsPicture('not a url')).toBeUndefined()
  expect(httpsPicture('http://example.com/avatar.png')).toBeUndefined()
})
