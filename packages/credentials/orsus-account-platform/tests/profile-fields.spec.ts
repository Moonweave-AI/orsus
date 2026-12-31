import { expect, it } from 'vitest'
import { httpsPicture, largerPicture } from '../src/profile-fields.ts'

it('keeps a bounded HTTPS avatar link in normalized form', () => {
  expect(httpsPicture('https://lh3.googleusercontent.com/a b.png')).toBe('https://lh3.googleusercontent.com/a%20b.png')
})

it('discards avatar links that are absent, oversized, not URLs, or not HTTPS', () => {
  expect(httpsPicture(undefined)).toBeUndefined()
  expect(httpsPicture(`https://example.com/${'a'.repeat(2_000)}`)).toBeUndefined()
  expect(httpsPicture('not a url')).toBeUndefined()
  expect(httpsPicture('http://example.com/avatar.png')).toBeUndefined()
})

it('asks Google for a sharp picture and leaves every other address as it is', () => {
  expect(largerPicture('https://lh3.googleusercontent.com/a/x=s96-c')).toBe('https://lh3.googleusercontent.com/a/x=s256-c')
  expect(largerPicture('https://lh3.googleusercontent.com/a/x')).toBe('https://lh3.googleusercontent.com/a/x')
  expect(largerPicture('https://example.com/a=s96-c')).toBe('https://example.com/a=s96-c')
})
