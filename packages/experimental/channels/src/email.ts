/**
 * Email adapter: polls a mailbox through the typed mail transport, admits mail whose DKIM result passed, and sends
 * approved replies by SMTP. Mail passwords come only from `ctx.credentials`.
 * @module @moonweaveai/cantilune-experimental-channels/email
 */

import type CredentialProvider from '@moonweaveai/cantilune-credentials'
import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { ResolvedEmailConfig } from './config.ts'
import { ChannelError } from './errors.ts'
import type {
  ChannelAdapter,
  ChannelDelivery,
  ChannelLogger,
  ChannelReceipt,
  InboundChannelMessage,
  InboundMail,
  MailTransport,
} from './types.ts'

/** Instance name of the email adapter. */
export const EMAIL_ADAPTER_ID = 'email'

type CredentialSource = Pick<CredentialProvider, 'resolve'>

/** Durable read position of the mailbox. */
export interface EmailCursorStore {
  /**
   * Read the stored position.
   * @returns the position after the last handled message, or `undefined` before the first poll.
   */
  read(): string | undefined
  /**
   * Store the position after a handled message.
   * @param cursor - the transport position after that message.
   * @returns resolution once the position is durable.
   */
  write(cursor: string): Promise<void>
}

/** Dependencies of {@link createEmailAdapter}. */
export interface EmailAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedEmailConfig
  /** Largest text of one reply, from the plugin's `maxMessageBytes`. */
  readonly maxTextLength: number
  /** Credential lookup; passwords are read for each call and never kept. */
  readonly credentials: CredentialSource
  /** IMAP and SMTP access. */
  readonly transport: MailTransport
  /** Time source for the poll timer. */
  readonly clock: Clock
  /** Persists the mailbox position across restarts. */
  readonly cursors: EmailCursorStore
  /**
   * Admit one verified message.
   * @param adapter - adapter instance name.
   * @param message - the verified message.
   * @returns resolution once duty admission decided.
   */
  readonly ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>
  /** Receives refusals and failures; no entry carries message text or a secret. */
  readonly logger: ChannelLogger
}

/** The email adapter and the poller it owns. */
export interface EmailAdapter extends ChannelAdapter {
  /**
   * Start polling. The first poll runs on the next clock tick, and each later poll runs `pollSeconds` after the
   * previous one finishes.
   * @returns a disposer that stops the timer, aborts the poll in progress, and waits for it to settle.
   */
  start(): () => Promise<void>
}

async function secretOf(credentials: CredentialSource, ref: CredentialRef): Promise<string | undefined> {
  return (await credentials.resolve(ref))?.value
}

function replySubject(topic: string | undefined): string {
  if (topic === undefined) return 'Re: (no subject)'
  return /^re:/i.test(topic) ? topic : `Re: ${topic}`
}

/**
 * Create the email adapter.
 * @param options - settings, credentials, transport, clock, cursor store, admission, and logger.
 * @returns an adapter whose `send` mails the approved text and whose `start` begins polling.
 */
export function createEmailAdapter(options: EmailAdapterOptions): EmailAdapter {
  const { config, credentials, transport, clock, cursors, logger } = options

  const admit = async (mail: InboundMail): Promise<void> => {
    if (config.requireDkim && mail.dkim !== 'pass') {
      logger.warn(`channels: email refused, DKIM result '${mail.dkim}'`)
    } else {
      try {
        await options.ingest(EMAIL_ADAPTER_ID, {
          messageId: mail.messageId,
          conversationId: mail.threadKey,
          sender: { externalId: mail.from, ...mail.fromName === undefined ? {} : { displayName: mail.fromName } },
          text: mail.text,
          ...mail.subject === '' ? {} : { topic: mail.subject },
          sentAt: mail.sentAt,
        })
      } catch (error: unknown) {
        if (!(error instanceof ChannelError) || (error.code !== 'CHANNEL_MESSAGE_REJECTED' && error.code !== 'CHANNEL_MESSAGE_INVALID')) throw error
        logger.warn(`channels: email message was not admitted (${error.code})`)
      }
    }
    await cursors.write(mail.cursor)
  }

  const pollOnce = async (signal: AbortSignal): Promise<void> => {
    const imapPassword = await secretOf(credentials, config.imapPasswordCredential)
    if (imapPassword === undefined) {
      logger.warn(`channels: email poll skipped, credential '${config.imapPasswordCredential}' is unavailable`)
      return
    }
    const request = { account: config.account, imapPassword, cursor: cursors.read(), limit: config.fetchLimit }
    const mails = await transport.fetchNew(request, signal)
    for (const mail of mails) await admit(mail)
  }

  return {
    id: EMAIL_ADAPTER_ID,
    kind: 'email',
    maxTextLength: options.maxTextLength,
    describe: () => `email ${config.account.address}`,
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      const smtpPassword = await secretOf(credentials, config.smtpPasswordCredential)
      if (smtpPassword === undefined) {
        throw new ChannelError(`credential '${config.smtpPasswordCredential}' is unavailable`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      try {
        return await transport.send({
          account: config.account,
          smtpPassword,
          to: delivery.recipient.externalId,
          subject: replySubject(delivery.topic),
          text: delivery.text,
          ...delivery.inReplyTo === undefined ? {} : { inReplyTo: delivery.inReplyTo },
        }, signal)
      } catch {
        // The transport error is dropped on purpose: a mail server answer can echo the account or the login exchange.
        throw new ChannelError('the mail transport did not accept the message', 'CHANNEL_SEND_FAILED')
      }
    },
    start() {
      const controller = new AbortController()
      let running: Promise<void> = Promise.resolve()
      const poll = (): Promise<void> => {
        running = pollOnce(controller.signal).catch((error: unknown) => {
          if (!controller.signal.aborted) {
            logger.warn(`channels: email poll failed (${error instanceof ChannelError ? error.code : 'transport error'})`)
          }
        }).finally(() => {
          if (!controller.signal.aborted) timer = clock.setTimeout(poll, config.pollSeconds * 1000)
        })
        return running
      }
      let timer = clock.setTimeout(poll, 0)
      return async () => {
        controller.abort()
        clock.clearTimeout(timer)
        await running
      }
    },
  }
}
