/** Forum feeds backed by bundled OpenCLI commands. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Community and ranked discussions from 一亩三分地. */
export const batch03Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('一亩三分地', 'https://www.1point3acres.com', {
    F3: { site: '1point3acres', name: 'forum', authentication: 'anonymous', args: {}, input: { kind: 'community', argument: 'fid', pattern: '[0-9]{1,10}' }, fields: { id: 'tid', title: 'title', url: 'url' } },
    F4: { site: '1point3acres', name: 'hot', authentication: 'anonymous', args: {}, fields: { id: 'tid', title: 'title', url: 'url' } },
  }),
]
