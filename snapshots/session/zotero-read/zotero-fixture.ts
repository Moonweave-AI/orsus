/** Scenario services: the Zotero connector over a recorded two-item library and a made-up credential. */

import type { Context } from '@moonweaveai/cordis'
import { Config, createZoteroPlugin, type ZoteroTransport } from '@moonweaveai/dsh-experimental-scholar/zotero'

export const name = 'zotero-read-fixture'

const library = [
  {
    key: 'PAPR2222', version: 41, library: { type: 'user', id: 12345, name: 'owner' }, links: {},
    data: {
      key: 'PAPR2222', version: 41, itemType: 'journalArticle', title: 'Attention Is All You Need',
      creators: [{ creatorType: 'author', firstName: 'Ashish', lastName: 'Vaswani' }],
      date: '2017', DOI: '10.48550/arXiv.1706.03762', tags: [{ tag: 'transformers', type: 1 }], collections: [], relations: {},
    },
  },
  {
    key: 'PAPR4444', version: 38, library: { type: 'user', id: 12345, name: 'owner' }, links: {},
    data: {
      key: 'PAPR4444', version: 38, itemType: 'book', title: 'Deep Learning',
      creators: [{ creatorType: 'author', name: 'Goodfellow et al.' }],
      date: '2016', tags: [], collections: [], relations: {},
    },
  },
]

const transport: ZoteroTransport = request => {
  if (request.method !== 'GET' || !new URL(request.url).pathname.endsWith('/users/12345/items/top')) {
    return Promise.reject(new Error('This fixture only serves the top-level item listing.'))
  }
  return Promise.resolve({
    status: 200,
    headers: { 'last-modified-version': '42', 'total-results': String(library.length), 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(library)),
  })
}

export const inject = []

/**
 * Mount the Zotero plugin with the recorded transport and a made-up API key that the local credential source reads from the environment.
 * @param ctx - the scenario's Host context.
 */
export async function apply(ctx: Context): Promise<void> {
  process.env['ZOTERO_API_KEY'] = 'zk-snapshot-made-up-key'
  await ctx.plugin(createZoteroPlugin({ transport }), Config({ libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', minIntervalMs: 0 }))
}
