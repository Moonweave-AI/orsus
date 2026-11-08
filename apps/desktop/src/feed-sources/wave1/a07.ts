/** Desktop session feeds for wave 1 group a07. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Yahoo Finance', 'https://finance.yahoo.com', {
    F2: {
      site: 'yahoo-finance', name: 'quote', args: {},
      input: { kind: 'query', argument: 'symbol', pattern: '[A-Za-z][A-Za-z0-9]{0,8}(?:[.-][A-Za-z]{1,2})?' },
      fields: { id: 'symbol', title: 'name' },
    },
  }),
]
