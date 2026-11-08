/** Tests for wave 5 batch e05 Desktop feeds. */
import { describe, expect, it } from 'vitest'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { wave5E05Feeds } from '../../src/feed-sources/wave5/e05.ts'
import { aliExpressFollowedStoreUpdates, aliExpressHomeRecommendations } from '../../src/feed-sources/wave7/china-commerce-recommend-follow.ts'
import { ebaySavedSearchAlertFeed, ebayWatchlistFeed } from '../../src/feed-sources/wave7/ebay-epic-native.ts'
import { ssrnArchivedDownloadFeed } from '../../src/feed-sources/wave7/retired-migrations.ts'

function source(name: string) {
  const found = openCliFeedDescriptors.find(candidate => candidate.sourceName === name)
  if (!found) throw new Error(`Missing desktop feed source: ${name}`)
  return found
}

describe('wave 5 batch e05 desktop feeds', () => {
  it('keeps the empty batch and Host-only Apple News separate from native AliExpress readers', () => {
    expect(wave5E05Feeds).toEqual([])
    expect(openCliFeedDescriptors.some(candidate => candidate.sourceName === 'Apple News')).toBe(false)
    expect(source('AliExpress').commands.F1).toBe(aliExpressHomeRecommendations)
    expect(source('AliExpress').commands.F1).toMatchObject({
      driver: 'local', browser: true, authentication: 'anonymous', origin: 'https://best.aliexpress.com/',
    })
    expect(source('AliExpress').commands.F2).toBe(aliExpressFollowedStoreUpdates)
    expect(source('AliExpress').commands.F2).toMatchObject({
      driver: 'local', browser: true, authentication: 'required', input: { kind: 'account', argument: 'store' },
    })
  })

  it('keeps the existing signed-in and public commands that occupy these flows', () => {
    expect(source('Product Hunt').commands.F2).toMatchObject({ driver: 'local', authentication: 'required' })
    expect(source('ResearchGate').commands.F2).toMatchObject({ driver: 'local', authentication: 'required' })
    expect(source('Amazon').commands.F2).toMatchObject({
      driver: 'local', authentication: 'required', inputChoices: { argument: 'view', values: ['authorReleases', 'followedAccounts'] },
    })
    expect(source('Etsy').commands.F4).toMatchObject({ driver: 'local', authentication: 'anonymous' })
    expect(source('SHEIN').commands.F2).toMatchObject({ driver: 'local', authentication: 'required' })
    expect(source('Investing.com').commands.F6).toMatchObject({
      driver: 'local', browser: true, authentication: 'required', origin: 'https://www.investing.com/',
    })
    expect(source('Yahoo Finance').commands.F1).toMatchObject({
      driver: 'local', authentication: 'required', origin: 'https://finance.yahoo.com/',
    })
    expect(source('Reuters').commands.F4).toMatchObject({ driver: 'local', authentication: 'anonymous' })
    expect(source('Reuters').commands.F5).toMatchObject({
      driver: 'local', authentication: 'anonymous', input: { kind: 'account', argument: 'author' },
    })
    expect(source('Reuters').search?.flow).toBe('F5')
    expect(source('VentureBeat').commands.F4).toBeUndefined()
    expect(source('VentureBeat').commands.F5).toMatchObject({ driver: 'local', authentication: 'anonymous' })
    expect(source('AliExpress').commands.F5).toMatchObject({ driver: 'local', authentication: 'required' })
    expect(source('AliExpress').commands.F4).toMatchObject({ driver: 'local', authentication: 'anonymous' })
    expect(source('AliExpress').commands.F6).toMatchObject({ driver: 'local', authentication: 'required' })
    expect(source('Ebay').commands.F2).toBe(ebaySavedSearchAlertFeed.commands.F2)
    expect(source('Ebay').commands.F2).toMatchObject({
      driver: 'local', browser: true, authentication: 'required',
      input: { kind: 'account', argument: 'mailbox', pattern: 'gmail' },
    })
    expect(source('Ebay').commands.F6).toBe(ebayWatchlistFeed.commands.F6)
    expect(source('Ebay').commands.F6).toMatchObject({
      driver: 'local', browser: true, authentication: 'required',
      origin: 'https://www.ebay.com/mye/myebay/watchlist?custom_list_id=WATCH_LIST&filter=listing_status:ACTIVE&page=1',
    })
    expect(source('npm').commands.F4).toBeUndefined()
    expect(source('SSRN').commands.F2).toBeUndefined()
    expect(source('SSRN').commands.F4).toBe(ssrnArchivedDownloadFeed.commands.F4)
    expect(source('SSRN').commands.F4).toMatchObject({
      driver: 'local', browser: true, authentication: 'anonymous', input: { kind: 'channel', argument: 'issue' },
      parameters: [{ name: 'issue', required: true }],
    })
  })
})
