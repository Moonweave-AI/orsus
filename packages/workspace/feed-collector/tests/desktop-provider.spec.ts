import { expect, it } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import { isDesktopFeedCatalog, isDesktopFeedReadResult, parseDesktopFeedReply, parseDesktopFeedRequest } from '../src/desktop-provider.ts'

const source = feedCatalog[0]!.id
const read = { type: 'desktop-feed-request', requestId: 1, operation: 'read', source, flow: 'F1' }

it('validates the scope and correlation of private feed requests and replies', () => {
  expect(parseDesktopFeedRequest(read)).toEqual(read)
  expect(parseDesktopFeedRequest({ ...read, input: 'selector' })).toEqual({ ...read, input: 'selector' })
  const expectedAccountKey = 'a'.repeat(64)
  expect(parseDesktopFeedRequest({ ...read, expectedAccountKey })).toEqual({ ...read, expectedAccountKey })
  expect(parseDesktopFeedRequest({ ...read, operation: 'account-key' })).toEqual({ ...read, operation: 'account-key' })
  const instanceKey = { ...read, operation: 'account-key', resource: 'https://community.example' }
  expect(parseDesktopFeedRequest(instanceKey)).toEqual(instanceKey)
  expect(parseDesktopFeedRequest({ ...read, operation: 'account-key', scope: 'search' }))
    .toEqual({ ...read, operation: 'account-key', scope: 'search' })
  expect(parseDesktopFeedRequest({ ...read, operation: 'account-key', scope: 'detail' }))
    .toEqual({ ...read, operation: 'account-key', scope: 'detail' })
  expect(parseDesktopFeedRequest({ type: read.type, requestId: 1, operation: 'catalog' }))
    .toEqual({ type: read.type, requestId: 1, operation: 'catalog' })
  const cancel = { type: 'desktop-feed-cancel', requestId: 1 }
  expect(parseDesktopFeedRequest(cancel)).toEqual(cancel)
  const search = { type: read.type, requestId: 1, operation: 'search', source, query: 'Find an item' }
  expect(parseDesktopFeedRequest(search)).toEqual(search)
  expect(parseDesktopFeedRequest({ ...search, expectedAccountKey })).toEqual({ ...search, expectedAccountKey })
  const detail = { ...read, operation: 'detail', item: { id: 'saved', url: 'https://example.com/item' } }
  expect(parseDesktopFeedRequest(detail)).toEqual(detail)
  expect(parseDesktopFeedRequest({ ...detail, expectedAccountKey })).toEqual({ ...detail, expectedAccountKey })
  expect(parseDesktopFeedRequest({ ...detail, item: { id: 'saved' } })).toEqual({ ...detail, item: { id: 'saved' } })
  for (const request of [null, [], { ...read, requestId: 0 }, { ...read, requestId: '1' },
    { ...read, requestId: 1.5 }, { ...read, source: 'missing' }, { ...read, flow: 'F8' },
    { ...read, flow: 1 }, { ...read, input: {} }, { ...read, input: 'x'.repeat(4097) }, { ...read, operation: 'login' },
    { ...read, expectedAccountKey: 'arbitrary text' }, { ...read, expectedAccountKey: null },
    { ...search, expectedAccountKey: 'arbitrary text' }, { ...detail, expectedAccountKey: null },
    { ...read, operation: 'account-key', scope: 'login' }, { ...search, query: 1 }, { ...search, query: ' ' },
    { ...instanceKey, scope: 'detail' }, { ...instanceKey, resource: {} }, { ...instanceKey, resource: '  ' },
    { ...search, query: 'x'.repeat(513) }, { ...detail, item: 1 }, { ...detail, item: { id: 1 } },
    { ...detail, item: { id: '' } }, { ...detail, item: { id: 'x'.repeat(2049) } },
    { ...detail, item: { id: 'saved', url: 'file:///private' } }, { ...detail, item: { id: 'saved', url: 'https://' + 'a'.repeat(2048) } }]) {
    expect(parseDesktopFeedRequest(request)).toBeUndefined()
  }
  expect(parseDesktopFeedReply(read)).toBeUndefined()
  expect(parseDesktopFeedReply({ type: 'desktop-feed-reply', requestId: 0, result: null })).toBeUndefined()
  expect(parseDesktopFeedReply({ type: 'desktop-feed-reply', requestId: 1, result: null })).toEqual({ requestId: 1, result: null })
})

it('admits only recognized catalog and read results from the shell', () => {
  const entry = { id: source, flows: ['F1', 'F2'] }
  expect(isDesktopFeedCatalog([entry])).toBe(true)
  const instance = { ...entry, instanceFlows: ['F2'], inputFlows: { F2: 'site' }, loginFlows: ['F2'] }
  expect(isDesktopFeedCatalog([instance])).toBe(true)
  const optionalInputFlows = ['F2']
  expect(isDesktopFeedCatalog([{ ...entry, inputFlows: { F2: 'community' }, optionalInputFlows }])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...entry, optionalInputFlows }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...entry, inputFlows: { F1: 'community' }, optionalInputFlows }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...instance, optionalInputFlows }])).toBe(false)
  const views = { F2: ['favorites', 'history'] }
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: views }])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: { F2: ['followedChannels', 'followedUpdates'] } }])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: { F2: ['sharedTrips', 'connections'] } }])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: { F2: ['authorReleases', 'followedAccounts'] } }])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...instance, inputChoices: views }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: { F2: ['favorites', 'other'] } }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...entry, inputChoices: { F2: ['history', 'history'] } }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...instance, publicFlows: ['F2'] }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...instance, inputFlows: { F2: 'query' } }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...instance, loginFlows: [] }])).toBe(false)
  const verification = { ...entry, publicFlows: ['F1', 'F2'], canVerifyPublic: true, canConnect: false }
  expect(isDesktopFeedCatalog([verification])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...verification, loginFlows: ['F2'] }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...verification, publicFlows: ['F1'] }])).toBe(false)
  const mixed = { ...verification, publicFlows: ['F1'], loginFlows: ['F2'], canConnect: true }
  expect(isDesktopFeedCatalog([mixed])).toBe(true)
  expect(isDesktopFeedCatalog([{ ...mixed, publicFlows: [] }])).toBe(false)
  expect(isDesktopFeedCatalog([{ ...mixed, loginFlows: ['F1', 'F2'] }])).toBe(false)
  expect(isDesktopFeedCatalog([{
    ...entry, publicFlows: ['F1'], loginFlows: ['F2'], autoFlows: ['F1', 'F2'],
    inputFlows: { F2: 'query' }, canConnect: true, nativeSearch: true, nativeDetail: true,
    nativeSearchFlow: 'F2', nativeSearchPublic: true, nativeDetailPublic: false,
  }])).toBe(true)
  for (const catalog of [null, Array.from({ length: feedCatalog.length + 1 }, () => entry), [null], [{ ...entry, id: 'missing' }],
    [{ ...entry, flows: 'F1' }], [{ ...entry, flows: ['bad'] }], [{ ...entry, publicFlows: 'F1' }],
    [{ ...entry, autoFlows: ['F6'] }], [{ ...entry, loginFlows: [1] }], [{ ...entry, canConnect: 'yes' }], [{ ...entry, canVerifyPublic: 'yes' }],
    [{ ...entry, instanceFlows: ['F3'] }],
    [{ ...entry, nativeSearchPublic: 'yes' }], [{ ...entry, nativeDetailPublic: 'no' }], [{ ...entry, nativeSearchFlow: 'wrong' }],
    [{ ...entry, inputFlows: 1 }], [{ ...entry, inputFlows: { z: 'query' } }], [{ ...entry, inputFlows: { F6: 'query' } }],
    [{ ...entry, inputFlows: { F1: 1 } }], [{ ...entry, inputFlows: { F1: 'wrong' } }]]) {
    expect(isDesktopFeedCatalog(catalog)).toBe(false)
  }
  const item = { id: '1', title: 'Item' }
  const result = { status: 'ok', items: [item], fetchedAt: '2026-11-05T00:00:00Z' }
  expect(isDesktopFeedReadResult(result)).toBe(true)
  for (const status of ['auth-required', 'verification-required', 'unavailable', 'failed']) expect(isDesktopFeedReadResult({ status })).toBe(true)
  expect(isDesktopFeedReadResult({ ...result, items: [{ ...item, url: 'https://example.com/item', publishedAt: result.fetchedAt,
    summary: 'Summary', content: { format: 'html', text: '<p>Item</p>', truncated: true } }] })).toBe(true)
  expect(isDesktopFeedReadResult({ ...result, items: [{ ...item, content: { format: 'text', text: 'Item' } }] })).toBe(true)
  for (const value of [null, { status: 'wrong' }, { ...result, fetchedAt: 1 }, { ...result, fetchedAt: 'wrong' }, { ...result, items: 1 }]) {
    expect(isDesktopFeedReadResult(value)).toBe(false)
  }
  for (const invalid of [null, { ...item, id: 1 }, { ...item, title: 1 }, { ...item, url: 1 }, { ...item, url: 'wrong' },
    { ...item, url: 'file:///private' }, { ...item, publishedAt: 1 }, { ...item, summary: 1 }, { ...item, ref: 'forged' },
    { ...item, content: 1 }, { ...item, content: { format: 'wrong', text: 'body' } },
    { ...item, content: { format: 'text', text: 1 } }, { ...item, content: { format: 'text', text: 'body', truncated: false } }]) {
    expect(isDesktopFeedReadResult({ ...result, items: [invalid] })).toBe(false)
  }
})
