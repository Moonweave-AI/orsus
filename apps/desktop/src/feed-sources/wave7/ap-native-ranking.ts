/** AP's public Most Read delivery query, shared with the normal Host reader. */
import { AP_MOST_READ_API, parseApNativeMostRead } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { FeedUnavailableError, type FeedCommand } from '../../feed-descriptor.ts'

/** Read the native homepage analytics ranking without transferring the full browser document. */
export const apNativeMostReadCommand: FeedCommand = {
  driver: 'local', browser: false, authentication: 'anonymous', args: {}, maxRequests: 1,
  async read({ fetch }) {
    const response = await fetch(AP_MOST_READ_API, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new FeedUnavailableError('AP Most Read request was rejected')
    return parseApNativeMostRead(await response.text())
  },
}
