import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readExpediaPress } from '../src/expedia-press-feeds.mjs'

const env = { FEED_EXPEDIA_Q4_API_KEY: 'fixture-approved-key' }
const row = {
  PressReleaseId: 59, LanguageId: 1, Headline: 'Expedia Group reports third quarter results',
  LinkToDetailPage: '/news-and-events/news/news-details/2026/Expedia-Group-Reports-Third-Quarter-Results/default.aspx',
  PressReleaseDate: '/Date(1793815200000-0800)/',
  Body: '<p>Press content.</p>', ExcludeFromLatest: false,
}
const result = (...rows) => Response.json({ GetPressReleaseListResult: rows })
const status = expected => error => error instanceof Response && error.status === expected

test('returns the exact issuer press headlines in provider order with no press body', async () => {
  const items = await readExpediaPress(env, (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://ir.expediagroup.com/feed/PressRelease.svc/GetPressReleaseList')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      apiKey: env.FEED_EXPEDIA_Q4_API_KEY, languageId: '1', pageNumber: '0', pageSize: '20', bodyType: '0', includeTags: 'false',
    })
    return result(row, row, { ...row, PressReleaseId: 60, ExcludeFromLatest: true })
  })
  assert.deepEqual(items, [{
    id: '59', title: row.Headline, url: 'https://ir.expediagroup.com' + row.LinkToDetailPage,
    publishedAt: new Date(1793815200000).toISOString(),
  }])
  assert.deepEqual(await readExpediaPress(env, () => result()), [])
})

test('rejects absent keys, cross-site releases, and denied provider access', async () => {
  await assert.rejects(readExpediaPress({}, () => assert.fail('Missing key must not reach upstream')), status(503))
  await assert.rejects(readExpediaPress(env, () => result({ ...row, LinkToDetailPage: 'https://other.example' + row.LinkToDetailPage })), status(502))
  await assert.rejects(readExpediaPress(env, () => new Response(null, { status: 403 })), status(403))
})
