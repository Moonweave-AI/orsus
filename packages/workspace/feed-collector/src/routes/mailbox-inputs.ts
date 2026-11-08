/** Mailbox sources use the configured provider and optional fixed publisher sender. */
import { mailboxProviders, type MailboxProviderId } from '../mailbox-providers.ts'
import type { FeedFlow } from '../types.ts'

type MailboxFlow = 'F2' | 'F5' | 'F6'

/** The flows and sender selection supported by a mailbox-backed source. */
export interface MailboxProfile {
  provider: MailboxProviderId
  flows: readonly MailboxFlow[]
  inputFlows: readonly MailboxFlow[]
  sender?: string
  /** Fixed sender choices for resource inputs, with `sender` as the unselected default. */
  sendersByInput?: ReadonlyMap<string, string>
  body?: 'text'
  subject?: RegExp
}

/** The resolved selection passed to the connected mailbox. */
export interface MailboxSelection {
  provider: MailboxProviderId
  flow: MailboxFlow
  sender?: string
  body?: 'text'
  subject?: RegExp
}

const profiles = new Map<string, MailboxProfile>([
  ...mailboxProviders.map((value): [string, MailboxProfile] => [value.sourceName, {
    provider: value.id, flows: ['F2', 'F5', 'F6'], inputFlows: ['F2', 'F5'], body: 'text',
  }]),
  ['Google Alerts邮件流', { provider: 'gmail', flows: ['F2', 'F5'], inputFlows: [], sender: 'googlealerts-noreply@google.com', body: 'text' }],
  ['Google Scholar', { provider: 'gmx', flows: ['F2'], inputFlows: [], sender: 'scholaralerts-noreply@google.com', body: 'text' }],
  ['SSRN', {
    provider: 'gmx', flows: ['F2'], inputFlows: ['F2'], sender: 'lsn@publish.ssrn.com', body: 'text',
    sendersByInput: new Map([['lsn', 'lsn@publish.ssrn.com'], ['ern', 'ern@publish.ssrn.com']]),
    subject: new RegExp(
      String.raw`^(?!re:|fw(?:d)?:)[^\r\n]{1,250}\b(?:eJournal|Research Paper Series)\s*,?\s*Vol\.?\s+\d{1,`
    + String.raw`4}\s*,?\s*No\.?\s+\d{1,4}(?:\s*[,:-]\s*[^\r\n]{1,40})?$`,
      'i',
    ),
  }],
])
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}$/

/** Find the mailbox profile for a catalog source.
 * @param name - Catalog source name.
 * @returns The profile for a supported mailbox-backed source.
 */
export function mailboxProfile(name: string | undefined): MailboxProfile | undefined {
  return name === undefined ? undefined : profiles.get(name)
}

/** Resolve a mailbox flow without allowing a caller to override a fixed publisher sender.
 * @param profile - Profile declared for this source.
 * @param flow - Requested catalog flow.
 * @param input - Optional sender selector for a flow that accepts one.
 * @returns The exact mailbox selection, or undefined when the flow or resource does not match.
 */
export function mailboxSelection(profile: MailboxProfile, flow: FeedFlow, input: string | undefined): MailboxSelection | undefined {
  const selected = profile.flows.find(value => value === flow)
  if (!selected) return undefined
  const acceptsInput = profile.inputFlows.includes(selected)
  if (input !== undefined && !acceptsInput) return undefined
  if (!acceptsInput || profile.sendersByInput) {
    const sender = input === undefined ? profile.sender : profile.sendersByInput?.get(input.trim().toLowerCase())
    if (input !== undefined && sender === undefined) return undefined
    return { provider: profile.provider, flow: selected, ...(sender !== undefined && { sender }),
      ...(profile.body !== undefined && { body: profile.body }), ...(profile.subject !== undefined && { subject: profile.subject }),
    }
  }
  const sender = input?.trim()
  if (sender && EMAIL.test(sender)) {
    return { provider: profile.provider, flow: selected, sender, ...(profile.body !== undefined && { body: profile.body }) }
  }
}
