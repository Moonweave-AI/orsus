/** Identify the mailbox flows collected and retained by the Host. */
import { issuerProvider } from './issuer-providers.ts'
import { mailboxProfile } from './routes/mailbox-inputs.ts'
import type { FeedFlow } from './types.ts'

function isHostMailboxFlow(sourceName: string, flow: FeedFlow): boolean {
  return mailboxProfile(sourceName)?.flows.some(value => value === flow)
    || issuerProvider('outlook')?.flowsBySource[sourceName]?.includes(flow)
    || false
}

const legacyStars = new Set(['Gmail', 'Fastmail', '126邮箱', '163邮箱'])

/** Identify an older browser flow replaced by the scoped Host mailbox read.
 * @param sourceName - Exact feed catalog name.
 * @param flow - Candidate flow type.
 * @param resource - Exact alternate Desktop selection when a flow has one.
 * @returns Whether Desktop should hide the old route and its saved results.
 */
export function hostMailboxSupersedesLegacy(sourceName: string, flow: FeedFlow, resource?: string): boolean {
  if (sourceName === 'Google Scholar' && flow === 'F2' && resource === 'gmail') return false
  if (sourceName === 'Google Alerts邮件流' || (flow === 'F6' && legacyStars.has(sourceName))) return false
  return isHostMailboxFlow(sourceName, flow)
}
