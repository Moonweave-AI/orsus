/** Actual publisher job-alert mail delivered to the connected Gmail account. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { publisherGmailCommand } from '../wave4/d10-scholar-gmail.ts'

/** Fixed alert-delivery channels; no native alert settings or company-follow rosters are returned. */
export const wave7JobAlertFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Indeed', 'https://www.indeed.com', {
    F2: publisherGmailCommand({ sender: 'alert@indeed.com', label: 'Indeed',
      body: /\bjob alert\b/iu, requireNonempty: true, mailboxInput: false, requireDirectRecipient: true,
      accept: message => !/\brecommended jobs\b/iu.test(`${message.title}\n${message.content}`)
        && /\b(?:edit job alert|(?:cancel|edit) this job alert|unsubscribe from this email)\b/iu.test(message.content)
        && /https:\/\/www\.indeed\.com\/alert\/(?:manage|cancel)\/[a-f0-9]{16}(?=[?\s<>"']|$)/iu
          .test(`${message.text ?? ''}\n${message.html || ''}`)
        && /https:\/\/www\.indeed\.com\/(?:viewjob|rc\/clk)\?[^\s<>"']*\bjk=[a-f0-9]{16}(?=[&#\s<>"']|$)/iu
          .test(`${message.text ?? ''}\n${message.html || ''}`),
    }),
  }),
  defineFeedSource('Glassdoor', 'https://www.glassdoor.com', {
    F2: publisherGmailCommand({ sender: 'noreply@glassdoor.com', label: 'Glassdoor',
      body: /^(?=[\s\S]*\bGlassdoor Jobs\b)(?=[\s\S]*\b(?:View jobs?|Job Alerts?|new jobs?)\b)[\s\S]+$/iu,
      requireNonempty: true, mailboxInput: false }),
  }),
]
