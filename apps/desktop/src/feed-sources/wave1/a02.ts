/** Desktop session feeds for wave 1 group a02. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

/** OpenCLI reads for flows that have no public feed document. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('GitHub', 'https://github.com', {
    F4: { site: 'github-trending', name: 'repos', authentication: 'anonymous', args: { since: 'daily', limit: 25 }, networkOrigins: ['https://github.com'], maxRequests: 1, fields: { id: 'repo', title: 'repo', url: 'url' } },
  }),
]
