/** AP's public Most Read list and its browser verification handoff. */
import { AP_HOME } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource } from '../../feed-descriptor.ts'
import { apNativeMostReadCommand } from '../wave7/ap-native-ranking.ts'
import { apArticleInput, apAuthorInput, readApArticle, readApAuthor } from './d11-ap-author.ts'

const origin = new URL(AP_HOME).origin

/** Read AP's Most Read ranking, reporter profiles and public article text. */
export const apMostReadFeed = defineFeedSource('Associated Press AP', origin, {
  F4: apNativeMostReadCommand,
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readApAuthor,
    input: { kind: 'account', argument: 'author', pattern: apAuthorInput },
    parameters: [{ name: 'author', required: true }],
  },
}, {
  publicVerificationUrl: AP_HOME,
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readApArticle,
    input: { kind: 'url', argument: 'article', pattern: apArticleInput },
    parameters: [{ name: 'article', required: true }],
    fields: { content: 'content', contentFormat: 'text' },
  } },
})
