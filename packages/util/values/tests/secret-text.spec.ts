/** Credential masking inside free text. */
import { describe, expect, it } from 'vitest'
import { HIDDEN_VALUE as mask, hideAuthorizationValues, hideTextSecrets } from '../src/index.ts'

describe('hideTextSecrets', () => {
  it.each([
    ['refused https://ada:p-1@mail.example/', `refused https://ada:${mask}@mail.example/`],
    ['refused https://tok-1@host.example/', `refused https://${mask}@host.example/`],
    ['GET https://host.example/?access_token=abc123&page=2', `GET https://host.example/?access_token=${mask}&page=2`],
    ['server=db;password=hunter2;', `server=db;password=${mask};`],
    ['//registry.example/:_authToken=abc-123 rejected', `//registry.example/:_authToken=${mask} rejected`],
    ['//registry.example/:_auth="YWRhOnBA" rejected', `//registry.example/:_auth="${mask}" rejected`],
    ['{"_authToken": "abc-123", "a": 1}', `{"_authToken": "${mask}", "a": 1}`],
    ['header Bearer abcdefgh12345', `header Bearer ${mask}`],
    [`token npm_${'a'.repeat(36)} rejected`, `token ${mask} rejected`],
  ])('hides the credential in %s', (text, shown) => {
    expect(hideTextSecrets(text)).toBe(shown)
  })

  it('keeps text without a credential', () => {
    expect(hideTextSecrets('connect ECONNREFUSED https://host.example/mcp')).toBe('connect ECONNREFUSED https://host.example/mcp')
  })

  it('hides only authentication values when asked for those', () => {
    expect(hideAuthorizationValues('Basic abcdefgh12345 password=x')).toBe(`Basic ${mask} password=x`)
  })
})
