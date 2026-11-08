/** Desktop feeds for the Autohome brand catalog. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

/** Public brand catalog commands. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('汽车之家', 'https://www.autohome.com.cn', {
    F3: {
      site: 'autohome', name: 'brand', authentication: 'anonymous', args: { limit: 20 },
      input: { kind: 'query', argument: 'brand', pattern: '[A-Za-z\\u4e00-\\u9fff][A-Za-z0-9\\u4e00-\\u9fff·]{0,16}' },
      fields: { id: 'series_id', title: 'name', url: 'url' },
    },
  }),
]
