import { describe, expect, it } from 'vitest'
import { GmxMailbox, imapLogin, imapSearch, parseImapFetch, readImapSession, type ImapChannel } from '../src/gmx.ts'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { mailboxProviders } from '../src/mailbox-providers.ts'
import { mailboxProfile, mailboxSelection } from '../src/routes/mailbox-inputs.ts'

function memoryStore() {
  let record: CredentialRecord | undefined
  return {
    readRecord: async () => record,
    modifyRecord: async (_key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(record)
      if (next) record = next
      return record
    },
    snapshot: () => record,
  }
}

function scripted(lines: (string | Buffer)[]): ImapChannel & { sent: string[] } {
  const sent: string[] = []
  const pending = [...lines]
  return {
    sent,
    send: async (line) => { sent.push(line) },
    readLine: async () => {
      const line = pending.shift()
      if (typeof line !== 'string') throw new Error('Mailbox script ended')
      return line
    },
    readBytes: async (size) => {
      const line = pending.shift()
      const bytes = typeof line === 'string' ? Buffer.from(line) : line
      if (!bytes || bytes.length < size) throw new Error('Mailbox literal ended')
      return bytes.subarray(0, size)
    },
  }
}

describe('GMX mailbox', () => {
  it('searches flagged mail with text and discards a result after the authorized grant changes', async () => {
    const store = memoryStore()
    const signal = new AbortController().signal
    const grant = (revision: string) => store.modifyRecord('feed-collector/gmx', async () => ({
      kind: 'grant', payload: { version: 1, address: 'owner@gmx.com', password: 'fixture-password', revision },
    }))
    const channel = scripted(['* OK IMAP', '+', 'A1 OK', 'A2 OK', '* SEARCH', 'A3 OK'])
    let opened = 0
    const mailbox = new GmxMailbox(store, signal, 2000, async () => {
      opened++
      return {
        ...channel,
        async readLine() {
          const line = await channel.readLine()
          if (line === 'A3 OK') await grant('replacement')
          return line
        },
        close: () => {},
      }
    })
    await grant('original')
    await expect(mailbox.read('F6', undefined, signal, undefined, { query: 'invoice', accountKey: 'replacement' })).resolves.toBeNull()
    expect(opened).toBe(0)
    await expect(mailbox.read('F6', undefined, signal, undefined, { query: 'invoice', accountKey: 'original' })).resolves.toBeNull()
    expect(opened).toBe(1)
    expect(channel.sent).toContain('A3 UID SEARCH FLAGGED TEXT "invoice"')
    expect(await mailbox.accountKey()).toBe('replacement')
  })

  it('keeps the app password out of login failures and stored connection views', async () => {
    const password = 'app-secret-value'
    const login = imapLogin('A1', 'owner@gmx.com', password)
    expect(login.command).not.toContain(password)
    expect(login.literal).toBe(password)
    expect(imapSearch('A3', 'F6')).toBe('A3 UID SEARCH FLAGGED')
    expect(imapSearch('A3', 'F5', 'owner@gmx.com')).toBe('A3 UID SEARCH FROM "owner@gmx.com"')
    expect(imapSearch('A3', 'F5', 'not an address')).toBeUndefined()
    const channel = scripted(['* OK GMX', '+', 'A1 NO [AUTHENTICATIONFAILED] Authentication failed'])
    await expect(readImapSession(channel, { address: 'owner@gmx.com', password, flow: 'F6' })).rejects.toThrow('Mailbox login failed')
    expect(channel.sent.join('\n')).toContain(password)
    const store = memoryStore()
    const channels = [
      scripted(['* OK GMX', '+', 'A1 OK', 'A2 OK']),
      scripted(['* OK GMX', '+', 'A1 NO [AUTHENTICATIONFAILED]']),
    ]
    let closed = 0
    const mailbox = new GmxMailbox(store, new AbortController().signal, 2_000, async () => {
      const next = channels.shift()
      if (!next) throw new Error('Unexpected mailbox connection')
      return { ...next, close: () => { closed++ } }
    })
    expect(await mailbox.connect('owner@gmx.com', password)).toEqual({ account: 'owner@gmx.com' })
    expect(await mailbox.connection()).toEqual({ account: 'owner@gmx.com' })
    expect(JSON.stringify(await mailbox.connection())).not.toContain(password)
    const key = await mailbox.accountKey()
    expect(await mailbox.connect('owner@gmx.com', 'line\nbreak')).toBeNull()
    expect(await mailbox.connectResult('other@gmx.com', 'incorrect')).toEqual({ ok: false, code: 'denied' })
    expect(await mailbox.connection()).toEqual({ account: 'owner@gmx.com' })
    expect(await mailbox.accountKey()).toEqual(key)
    expect(closed).toBe(2)
    expect(await mailbox.disconnect()).toBe(true)
    expect(await mailbox.connection()).toBeNull()
    expect(await mailbox.accountKey()).toBeNull()
    expect(JSON.stringify(store.snapshot())).not.toContain(password)
  })

  it('reads flagged headers and ignores a fetch that is not a message', () => {
    const header = 'Subject: Hello\r\nDate: Thu, 05 Nov 2026 00:00:00 +0000\r\nMessage-ID: <note@gmx.com>\r\n'
    const body = `* 1 FETCH (UID 10 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID)] {${header.length}}\n${header})\nA4 OK\n`
    expect(parseImapFetch(body)).toEqual([{
      id: 'note@gmx.com', title: 'Hello', publishedAt: '2026-11-05T00:00:00.000Z',
    }])
    expect(parseImapFetch('* SEARCH\nA3 OK\n')).toEqual([])
  })

  it('subscribes to one exact sender in INBOX and excludes substring matches', async () => {
    const header = (from: string, subject: string) => `Subject: ${subject}\r\nFrom: ${from}\r\n\r\n`
    const first = header('Newsletter <News@example.com>', 'Issue 1')
    const other = header('More News <other-news@example.com>', 'Other newsletter')
    const channel = scripted([
      '* OK GMX', '+', 'A1 OK', 'A2 OK', '* SEARCH 10 11', 'A3 OK',
      `* 1 FETCH (UID 10 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${first.length}}`, first, ')',
      `* 2 FETCH (UID 11 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${other.length}}`, other, ')', 'A4 OK',
    ])
    const items = await readImapSession(channel, { address: 'owner@gmx.com', password: 'fixture', flow: 'F2', sender: 'news@example.com' })
    expect(channel.sent).toContain('A2 EXAMINE INBOX')
    expect(channel.sent).toContain('A3 UID SEARCH FROM "news@example.com"')
    expect(items).toEqual([{ id: '10', title: 'Issue 1' }])
  })

  it('reads a saved provider message body without setting the Seen flag', async () => {
    const header = Buffer.from('Subject: =?utf-8?Q?Saved_mail?=\r\nMessage-ID: <mail@example.com>\r\n\r\n')
    const message = Buffer.from('Subject: Saved mail\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nFlagged content')
    const channel = scripted([
      '* OK IMAP', '+', 'A1 OK', 'A2 OK [READ-ONLY] Inbox', '* SEARCH 23', 'A3 OK',
      `* 1 FETCH (UID 23 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID)] {${header.length}}`, header, ')', 'A4 OK',
      `* 1 FETCH (UID 23 RFC822.SIZE ${message.length} BODY[]<0> {${message.length}}`, message, ')', 'A5 OK',
    ])
    const items = await readImapSession(channel, {
      address: 'fixture@yahoo.com', password: 'fixture', flow: 'F6', alertText: { maxBodyBytes: 512 },
    })
    expect(channel.sent).toContain('A3 UID SEARCH FLAGGED')
    expect(channel.sent).toContain('A5 UID FETCH 23 (RFC822.SIZE BODY.PEEK[]<0.65536>)')
    expect(items).toEqual([{ id: 'mail@example.com', title: 'Saved mail', content: { text: 'Flagged content', format: 'text' } }])
  })

  it('isolates provider credentials and connects only to its fixed TLS hostname', async () => {
    const records = new Map<string, CredentialRecord>()
    const store = {
      readRecord: async (key: string) => records.get(key),
      modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
        const next = await update(records.get(key))
        if (next) records.set(key, next)
        return records.get(key)
      },
    }
    const channel = scripted(['* OK IMAP', 'A0 OK', '+', 'A1 OK', 'A2 OK'])
    const hostnames: string[] = []
    const netease = mailboxProviders.find(provider => provider.id === 'netease-126')!
    const gmx = new GmxMailbox(store, new AbortController().signal)
    const account = new GmxMailbox(store, new AbortController().signal, 2000, async (_, host) => {
      hostnames.push(host)
      return { ...channel, close: () => {} }
    }, netease)
    expect(await account.connectResult('owner@gmx.com', 'fixture-app-password')).toMatchObject({ ok: false, code: 'invalid-input' })
    expect(hostnames).toEqual([])
    expect(await account.connectResult('owner@126.com', 'fixture-app-password')).toEqual({ ok: true, value: { account: 'owner@126.com' } })
    expect(hostnames).toEqual(['imap.126.com'])
    expect(channel.sent[0]).toBe('A0 ID ("name" "Cantilune" "vendor" "MoonweaveAI")')
    expect([...records.keys()]).toEqual(['feed-collector/netease-126'])
    expect(await gmx.connection()).toBeNull()
    const alerts = mailboxProfile('Google Alerts邮件流')!
    expect(mailboxSelection(alerts, 'F5', 'other@example.test')).toBeUndefined()
    expect(mailboxSelection(alerts, 'F5', undefined)).toEqual({
      provider: 'gmail', flow: 'F5', sender: 'googlealerts-noreply@google.com', body: 'text',
    })
  })

  it('tries the full iCloud address after the provider declines the local-part login', async () => {
    const first = scripted(['* OK IMAP', '+', 'A1 NO [AUTHENTICATIONFAILED]'])
    const second = scripted(['* OK IMAP', '+', 'A1 OK', 'A2 OK'])
    const third = scripted(['* OK IMAP', '+', 'A1 OK', 'A2 OK', '* SEARCH', 'A3 OK'])
    const pending = [first, second, third]
    const icloud = mailboxProviders.find(provider => provider.id === 'icloud')!
    const mailbox = new GmxMailbox(memoryStore(), new AbortController().signal, 2000, async (_, host) => {
      expect(host).toBe('imap.mail.me.com')
      const channel = pending.shift()
      if (!channel) throw new Error('Unexpected retry')
      return { ...channel, close: () => {} }
    }, icloud)
    expect(await mailbox.connect('owner@icloud.com', 'app-password')).toEqual({ account: 'owner@icloud.com' })
    expect(first.sent[0]).toContain('"owner"')
    expect(second.sent[0]).toContain('"owner@icloud.com"')
    expect(await mailbox.read('F6', undefined, new AbortController().signal)).toEqual([])
    expect(third.sent[0]).toContain('"owner@icloud.com"')
  })

  it('keeps a rejected mailbox revision unavailable across restart and preserves a concurrent replacement', async () => {
    const store = memoryStore()
    const seed = (revision: string) => store.modifyRecord('feed-collector/gmx', async () => ({
      kind: 'grant', payload: { version: 1, address: 'owner@gmx.com', password: 'app-password', revision },
    }))
    const signal = new AbortController().signal
    await seed('before-revocation')
    const denied = scripted(['* OK IMAP', '+', 'A1 NO [AUTHENTICATIONFAILED]'])
    const mailbox = new GmxMailbox(store, signal, 2000, async () => ({ ...denied, close: () => {} }))
    await expect(mailbox.read('F6', undefined, signal)).rejects.toMatchObject({ code: 'reconnect-required' })
    expect(store.snapshot()).toMatchObject({ payload: { revision: 'before-revocation', denied: true } })
    const restarted = new GmxMailbox(store, signal)
    expect(await restarted.accountKey()).toBeNull()
    expect(await restarted.connection()).toBeNull()

    await seed('before-switch')
    const old = scripted(['* OK IMAP', '+', 'A1 NO [AUTHENTICATIONFAILED]'])
    const switching = new GmxMailbox(store, signal, 2000, async () => ({
      ...old,
      async readLine() {
        const line = await old.readLine()
        if (line.startsWith('A1 NO')) await seed('concurrent-grant')
        return line
      },
      close: () => {},
    }))
    await expect(switching.read('F6', undefined, signal)).rejects.toMatchObject({ code: 'reconnect-required' })
    expect(await new GmxMailbox(store, signal).accountKey()).toBe('concurrent-grant')

    const unavailable = scripted(['* OK IMAP', '+', 'A1 NO [UNAVAILABLE] Authentication backend temporarily offline'])
    const transient = new GmxMailbox(store, signal, 2000, async () => ({ ...unavailable, close: () => {} }))
    await expect(transient.read('F6', undefined, signal)).rejects.toMatchObject({ code: 'unavailable' })
    expect(await new GmxMailbox(store, signal).accountKey()).toBe('concurrent-grant')
  })

  it('reads bounded MIME text only for an exact publisher sender without marking the message read', async () => {
    const sender = 'scholaralerts-noreply@google.com'
    const headline = 'A new paper about discovery'
    const header = (from: string, subject: string) => Buffer.from(`Subject: ${subject}\r\nFrom: ${from}\r\n\r\n`)
    const first = header(sender, '=?utf-8?Q?New_papers?=')
    const other = header(`spoof-${sender}`, 'Another mail')
    const tooLarge = header(sender, 'Larger publisher email')
    const noMatch = header(sender, 'Account preference change')
    const changed = header(sender, 'Changed sender')
    const htmlOnly = header(sender, 'HTML issue')
    const message = Buffer.from([
      `From: Google Scholar <${sender}>`, 'Subject: New papers', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="part"', '',
      '--part', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
      `${headline}=21 https://scholar.google.com/unsubscribe?token=private`,
      '--part', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="personal.txt"', '',
      'Attachment must not be retained.', '--part--', '',
    ].join('\r\n'))
    const spoofed = Buffer.from(message.toString('utf8').replace(sender, `spoof-${sender}`))
    const html = Buffer.from(`From: ${sender}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n
      <p>HTML only &amp; <a href="https://example.org/action">safe</a></p>
      <img src="https://tracking.example/1"><p hidden>Hidden.</p><script>Script text.</script>`)
    const channel = scripted([
      '* OK GMX', '+', 'A1 OK', 'A2 OK', '* SEARCH 10 11 12 13 14 15', 'A3 OK',
      `* 1 FETCH (UID 10 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${first.length}}`, first, ')',
      `* 2 FETCH (UID 11 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${other.length}}`, other, ')',
      `* 3 FETCH (UID 12 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${tooLarge.length}}`, tooLarge, ')',
      `* 4 FETCH (UID 13 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${noMatch.length}}`, noMatch, ')',
      `* 5 FETCH (UID 14 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${changed.length}}`, changed, ')',
      `* 6 FETCH (UID 15 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${htmlOnly.length}}`, htmlOnly, ')', 'A4 OK',
      `* 1 FETCH (UID 10 RFC822.SIZE ${message.length} BODY[]<0> {${message.length}}`, message, ')',
      `* 3 FETCH (UID 12 RFC822.SIZE 120000 BODY[]<0> {${message.length}}`, message, ')',
      `* 5 FETCH (UID 14 RFC822.SIZE ${spoofed.length} BODY[]<0> {${spoofed.length}}`, spoofed, ')',
      `* 6 FETCH (BODY[]<0> {${html.length}}`, html, ` UID 15 RFC822.SIZE ${html.length})`, 'A5 OK',
    ])
    const items = await readImapSession(channel, {
      address: 'owner@gmx.com', password: 'fixture', flow: 'F2', sender,
      alertText: { maxBodyBytes: 512, subject: /^(?:New papers|Larger publisher email|Changed sender|HTML issue)$/ },
    })
    expect(channel.sent).toContain('A5 UID FETCH 10,12,14,15 (RFC822.SIZE BODY.PEEK[]<0.65536>)')
    expect(channel.sent).toContain('A2 EXAMINE INBOX')
    expect(channel.sent.at(-1)).toBe('A6 LOGOUT')
    expect(items).toEqual([
      { id: '10', title: 'New papers', content: { format: 'text', text: `${headline}!` } },
      { id: '12', title: 'Larger publisher email' },
      { id: '15', title: 'HTML issue', content: { format: 'text', text: 'HTML only & safe' } },
    ])
  })

})
