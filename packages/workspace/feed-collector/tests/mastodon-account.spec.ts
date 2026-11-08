import { describe, expect, it } from 'vitest'
import { mastodonOrigin, mastodonAuthorizeUrl, mastodonEndpoint, mastodonRegistrationFields, mastodonTokenFields, mastodonRevokeFields, parseMastodonRegistration, parseMastodonToken, parseMastodonAccountId, parseMastodonStatuses } from '../src/routes/mastodon-account.ts'

describe('Mastodon account protocol', () => {
  it('validates origins and builds OAuth requests', () => {
    expect(mastodonOrigin('https://example.org/')).toBe('https://example.org')
    for (const invalid of ['http://example.org', 'https://u:p@example.org', 'https://example.org/path', 'https://example.org/?x=1']) expect(() => mastodonOrigin(invalid)).toThrow()
    expect(mastodonRegistrationFields('App', 'https://local/callback').get('scopes')).toContain('read:bookmarks')
    const url = mastodonAuthorizeUrl('https://example.org', 'client', 'https://local/callback', 'state', 'challenge')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('state')
    expect(mastodonTokenFields('id', 'secret', 'https://local/callback', 'code', 'verifier').get('code_verifier')).toBe('verifier')
    expect(mastodonRevokeFields('id', 'secret', 'token').get('token')).toBe('token')
    expect(mastodonEndpoint('https://example.org', 'home').pathname).toBe('/api/v1/timelines/home')
  })
  it('validates credentials and filters direct or sensitive statuses', () => {
    expect(parseMastodonRegistration({ client_id: 'id', client_secret: 'secret' }).clientId).toBe('id')
    expect(parseMastodonToken({ access_token: 'token', token_type: 'Bearer', scope: 'read:accounts read:statuses' }).scopes).toHaveLength(2)
    expect(() => parseMastodonToken({ access_token: 'token', token_type: 'Bearer' })).toThrow()
    expect(parseMastodonAccountId({ id: '1' })).toBe('1')
    const status = { visibility: 'public', url: 'https://example.org/@a/1', content: '<p>Hello</p>' }
    const privateStatus = { ...status, visibility: 'private', url: 'https://example.org/@a/2' }
    const result = { id: status.url, url: status.url, title: 'Hello', content: { format: 'html', text: '<p>Hello</p>' } }
    expect(parseMastodonStatuses([status, privateStatus, { ...status, visibility: 'direct' },
      { ...status, sensitive: true }, { ...status, spoiler_text: '<p>Warning</p>' }], 'public')).toEqual([result])
    expect(parseMastodonStatuses([privateStatus], 'owner')).toEqual([{ ...result, id: privateStatus.url, url: privateStatus.url }])
  })
})
