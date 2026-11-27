/** Public feeds selected by a site's HTTPS base URL. */
import type { FeedInputAdapter } from '../input-routes.ts'
import { futabaInput } from './futaba.ts'
import { httpsSitePath as siteFeed } from '../value-readers.ts'

/** Native site feeds for supported platforms. */
export const siteInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['2chan Futaba', futabaInput],
  ['Discourse站点集群', { input: 'site', flows: ['F3'], format: 'xml', resolve: (input, flow) => flow === 'F3' ? siteFeed(input, 'latest.rss') : undefined }],
  ['WordPress自托管站点', { input: 'site', flows: ['F5'], format: 'xml', resolve: (input, flow) => flow === 'F5' ? siteFeed(input, 'feed/') : undefined }],
  ['Ghost出版平台', { input: 'site', flows: ['F5'], format: 'xml', resolve: (input, flow) => flow === 'F5' ? siteFeed(input, 'rss/') : undefined }],
])
