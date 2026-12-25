/**
 * Lightweight in-process IMAP4rev1 and SMTP TCP test doubles on `127.0.0.1` for testing `mail` with real `imapflow`
 * and `nodemailer` clients.
 * @module
 */

import { createServer, type AddressInfo, type Socket } from 'node:net'
import { onTestFinished } from 'vitest'

/** One stored message inside a fake IMAP mailbox. */
export interface StoredMail {
  readonly uid: number
  readonly from: string
  readonly to: readonly string[]
  readonly cc?: readonly string[]
  readonly subject: string
  readonly messageId?: string
  readonly date: Date
  readonly flags: readonly string[]
  readonly body: string
  /** Optional raw RFC 5322 source overriding generated headers/body. */
  readonly raw?: string
  /** Optional source bytes, for parts that are not UTF-8. */
  readonly rawBytes?: Buffer
}

/** One message received by the fake SMTP server. */
export interface ReceivedSmtpMail {
  readonly from: string
  readonly to: readonly string[]
  readonly raw: string
}

/** Mutable state of one fake IMAP mailbox. */
export interface FakeMailbox {
  uidValidity: number
  uidNext: number
  readonly specialUse?: string
  readonly messages: StoredMail[]
}

/** Handle to the running local IMAP and SMTP test doubles. */
export interface MailServerFixture {
  readonly imapPort: number
  readonly smtpPort: number
  readonly mailboxes: Map<string, FakeMailbox>
  readonly sent: ReceivedSmtpMail[]
  /** When true, IMAP STATUS omits UIDVALIDITY and UIDNEXT to trigger `INTEGRATION_BAD_ANSWER`. */
  corruptStatus: boolean
  /** When true, IMAP APPEND succeeds without an APPENDUID code to trigger `INTEGRATION_BAD_ANSWER`. */
  omitAppendUid: boolean
  /** Add a new message to a mailbox and return its assigned UID. */
  deliver(mailbox: string, message: Omit<StoredMail, 'uid'>): number
}

function imapQuote(value: string): string {
  return `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
}

function formatAddrList(addresses: readonly string[]): string {
  if (addresses.length === 0) return 'NIL'
  const entries = addresses.map((addr) => {
    const at = addr.indexOf('@')
    const local = at >= 0 ? addr.slice(0, at) : addr
    const domain = at >= 0 ? addr.slice(at + 1) : ''
    return `(NIL NIL ${imapQuote(local)} ${imapQuote(domain)})`
  })
  return `(${entries.join(' ')})`
}

function formatImapDate(date: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const mon = months[date.getUTCMonth()] ?? 'Jan'
  const yyyy = date.getUTCFullYear()
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mm = String(date.getUTCMinutes()).padStart(2, '0')
  const ss = String(date.getUTCSeconds()).padStart(2, '0')
  return `${dd}-${mon}-${yyyy} ${hh}:${mm}:${ss} +0000`
}

function rawOf(msg: StoredMail): Buffer {
  if (msg.rawBytes !== undefined) return msg.rawBytes
  if (msg.raw !== undefined) return Buffer.from(msg.raw, 'utf8')
  const lines = [
    `From: ${msg.from}`,
    `To: ${msg.to.join(', ')}`,
    ...(msg.cc ?? []).length === 0 ? [] : [`Cc: ${(msg.cc ?? []).join(', ')}`],
    `Subject: ${msg.subject}`,
    `Date: ${msg.date.toUTCString()}`,
    `Message-ID: ${msg.messageId ?? `<msg-${msg.uid}@local>`}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    msg.body,
  ]
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8')
}

function envelopeOf(msg: StoredMail): string {
  const dateStr = imapQuote(msg.date.toUTCString())
  const subjectStr = imapQuote(msg.subject)
  const fromList = formatAddrList(msg.from === '' ? [] : [msg.from])
  const toList = formatAddrList(msg.to)
  const ccList = formatAddrList(msg.cc ?? [])
  const msgId = imapQuote(msg.messageId ?? `<msg-${msg.uid}@local>`)
  return `(${dateStr} ${subjectStr} ${fromList} ${fromList} ${fromList} ${toList} ${ccList} NIL NIL ${msgId})`
}

function parseTokens(line: string): string[] {
  const tokens: string[] = []
  let i = 0
  while (i < line.length) {
    while (i < line.length && line[i] === ' ') i++
    if (i >= line.length) break
    if (line[i] === '"') {
      i++
      let value = ''
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          value += line[i + 1] ?? ''
          i += 2
        } else {
          value += line[i] ?? ''
          i++
        }
      }
      i++
      tokens.push(value)
    } else if (line[i] === '(') {
      let depth = 1
      const start = i++
      while (i < line.length && depth > 0) {
        if (line[i] === '(') depth++
        else if (line[i] === ')') depth--
        i++
      }
      tokens.push(line.slice(start, i))
    } else {
      const start = i
      while (i < line.length && line[i] !== ' ') i++
      tokens.push(line.slice(start, i))
    }
  }
  return tokens
}

function matchUidSet(uid: number, rangeSpec: string): boolean {
  for (const part of rangeSpec.split(',')) {
    if (part.includes(':')) {
      const [loRaw = '', hiRaw = ''] = part.split(':')
      const lo = Number(loRaw)
      const hi = hiRaw === '*' ? Number.MAX_SAFE_INTEGER : Number(hiRaw)
      if (uid >= Math.min(lo, hi) && uid <= Math.max(lo, hi)) return true
    } else if (Number(part) === uid) {
      return true
    }
  }
  return false
}

function parseSimpleMessage(raw: string, uid: number): StoredMail {
  const sep = /\r?\n\r?\n/u.exec(raw)
  const headerPart = sep === null ? '' : raw.slice(0, sep.index)
  const body = sep === null ? raw : raw.slice(sep.index + sep[0].length)
  const headers = new Map<string, string>()
  for (const line of headerPart.split(/\r?\n/u)) {
    const idx = line.indexOf(':')
    if (idx > 0) headers.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim())
  }
  const splitAddr = (value: string | undefined): string[] =>
    (value ?? '').split(',').map(part => part.trim()).filter(part => part !== '')
  return {
    uid,
    from: headers.get('from') ?? '',
    to: splitAddr(headers.get('to')),
    cc: splitAddr(headers.get('cc')),
    subject: headers.get('subject') ?? '',
    date: new Date(),
    flags: ['\\Draft'],
    body,
    raw,
  }
}

/**
 * Start local IMAP and SMTP test doubles on free loopback ports; both close when the test ends.
 * @param options - valid credentials and optional initial messages in `INBOX`.
 * @returns ports, mutable mailboxes, and received SMTP messages.
 */
export async function mailServer(options: {
  readonly user: string
  readonly password: string
  readonly inbox?: readonly Omit<StoredMail, 'uid'>[]
  readonly uidValidity?: number
  /** When true, start with only `INBOX` (mirroring a fresh GreenMail account before `Drafts` exists). */
  readonly omitDefaultFolders?: boolean
}): Promise<MailServerFixture> {
  const folders: [string, FakeMailbox][] = [['INBOX', { uidValidity: options.uidValidity ?? 42, uidNext: 1, messages: [] }]]
  if (options.omitDefaultFolders !== true) {
    folders.push(
      ['Drafts', { uidValidity: 100, uidNext: 1, specialUse: '\\Drafts', messages: [] }],
      ['Sent', { uidValidity: 101, uidNext: 1, specialUse: '\\Sent', messages: [] }],
    )
  }
  const mailboxes = new Map<string, FakeMailbox>(folders)
  const sent: ReceivedSmtpMail[] = []
  const flags = { corruptStatus: false, omitAppendUid: false }
  const deliver = (mailboxName: string, message: Omit<StoredMail, 'uid'>): number => {
    let box = mailboxes.get(mailboxName)
    if (box === undefined) {
      box = { uidValidity: 200, uidNext: 1, messages: [] }
      mailboxes.set(mailboxName, box)
    }
    const uid = box.uidNext++
    box.messages.push({ ...message, uid })
    return uid
  }
  for (const initial of options.inbox ?? []) deliver('INBOX', initial)

  const checkCreds = (user: string, password: string): boolean => user === options.user && password === options.password

  const imapSockets = new Set<Socket>()
  const imap = createServer((socket) => {
    imapSockets.add(socket)
    socket.on('close', () => { imapSockets.delete(socket) })
    let authed = false
    let selectedName: string | undefined
    let buffer = Buffer.alloc(0)
    let pendingAuthTag: string | undefined
    let pendingAppend: {
      readonly tag: string
      readonly mailbox: string
      readonly flags: readonly string[]
      readonly size: number
    } | undefined

    const send = (line: string): void => { socket.write(`${line}\r\n`) }
    send('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN UIDPLUS] Local IMAP ready')

    const handlePlainAuth = (tag: string, b64: string): void => {
      const decoded = Buffer.from(b64.trim(), 'base64').toString('utf8')
      const [, user = '', pass = ''] = decoded.split('\0')
      if (checkCreds(user, pass)) {
        authed = true
        send(`${tag} OK [CAPABILITY IMAP4rev1 UIDPLUS] AUTHENTICATE completed`)
      } else {
        send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`)
      }
    }

    const handleCommand = (line: string): void => {
      const tokens = parseTokens(line)
      const tag = tokens[0] ?? '*'
      const cmd = (tokens[1] ?? '').toUpperCase()
      if (cmd === 'CAPABILITY') {
        send(`* CAPABILITY IMAP4rev1 ${authed ? '' : 'AUTH=PLAIN '}UIDPLUS`)
        send(`${tag} OK CAPABILITY completed`)
        return
      }
      if (cmd === 'ID') {
        send('* ID ("name" "LocalTestIMAP")')
        send(`${tag} OK ID completed`)
        return
      }
      if (cmd === 'NOOP') { send(`${tag} OK NOOP completed`); return }
      if (cmd === 'LOGOUT') {
        send('* BYE Logging out')
        send(`${tag} OK LOGOUT completed`)
        socket.end()
        return
      }
      if (cmd === 'AUTHENTICATE' && (tokens[2] ?? '').toUpperCase() === 'PLAIN') {
        if (tokens[3] !== undefined) {
          handlePlainAuth(tag, tokens[3])
        } else {
          pendingAuthTag = tag
          send('+')
        }
        return
      }
      if (cmd === 'LOGIN') {
        if (checkCreds(tokens[2] ?? '', tokens[3] ?? '')) {
          authed = true
          send(`${tag} OK [CAPABILITY IMAP4rev1 UIDPLUS] LOGIN completed`)
        } else {
          send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`)
        }
        return
      }
      if (!authed) { send(`${tag} NO [AUTHENTICATIONFAILED] Authenticate first`); return }
      if (cmd === 'NAMESPACE') {
        send('* NAMESPACE (("" "/")) NIL NIL')
        send(`${tag} OK NAMESPACE completed`)
        return
      }
      if (cmd === 'LIST') {
        const ref = tokens[2] ?? ''
        const pattern = tokens[3] ?? ''
        if (ref === '' && pattern === '') {
          send('* LIST (\\Noselect) "/" ""')
        } else {
          const matchAll = pattern === '*' || pattern === '%'
          for (const [name, box] of mailboxes) {
            if (!matchAll && name.toLowerCase() !== pattern.toLowerCase()) continue
            const boxFlags = ['\\HasNoChildren', ...box.specialUse === undefined ? [] : [box.specialUse]].join(' ')
            send(`* LIST (${boxFlags}) "/" ${imapQuote(name)}`)
          }
        }
        send(`${tag} OK LIST completed`)
        return
      }
      if (cmd === 'CREATE') {
        const boxName = tokens[2] ?? ''
        if (boxName === '') { send(`${tag} BAD Missing mailbox name`); return }
        if (mailboxes.has(boxName)) {
          send(`${tag} NO CREATE failed. Mailbox ${boxName} already exists.`)
          return
        }
        mailboxes.set(boxName, {
          uidValidity: 200 + mailboxes.size,
          uidNext: 1,
          ...boxName.toLowerCase() === 'drafts' ? { specialUse: '\\Drafts' } : {},
          messages: [],
        })
        send(`${tag} OK CREATE completed`)
        return
      }
      if (cmd === 'SUBSCRIBE') {
        send(`${tag} OK SUBSCRIBE completed`)
        return
      }
      if (cmd === 'STATUS') {
        const boxName = tokens[2] ?? ''
        const box = mailboxes.get(boxName)
        if (box === undefined) { send(`${tag} NO Mailbox not found`); return }
        if (flags.corruptStatus) {
          send(`* STATUS ${imapQuote(boxName)} (MESSAGES ${box.messages.length})`)
          send(`${tag} OK STATUS completed`)
          return
        }
        const unseen = box.messages.filter(msg => !msg.flags.includes('\\Seen')).length
        send(`* STATUS ${imapQuote(boxName)} (MESSAGES ${box.messages.length} UNSEEN ${unseen} UIDNEXT ${box.uidNext} UIDVALIDITY ${box.uidValidity})`)
        send(`${tag} OK STATUS completed`)
        return
      }
      if (cmd === 'SELECT' || cmd === 'EXAMINE') {
        const boxName = tokens[2] ?? ''
        const box = mailboxes.get(boxName)
        if (box === undefined) { send(`${tag} NO Mailbox not found`); return }
        selectedName = boxName
        send(`* ${box.messages.length} EXISTS`)
        send('* 0 RECENT')
        send(`* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid`)
        send(`* OK [UIDNEXT ${box.uidNext}] Predicted next UID`)
        send('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)')
        send('* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)]')
        send(`${tag} OK [${cmd === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] ${cmd} completed`)
        return
      }
      if (cmd === 'CLOSE' || cmd === 'UNSELECT') {
        selectedName = undefined
        send(`${tag} OK ${cmd} completed`)
        return
      }
      if (cmd === 'APPEND') {
        const boxName = tokens[2] ?? ''
        const litToken = tokens.at(-1) ?? ''
        const litMatch = /^\{(\d+)\+?\}$/u.exec(litToken)
        if (litMatch === null) { send(`${tag} BAD Expected literal`); return }
        const flagsToken = tokens.length >= 5 ? (tokens[3] ?? '()') : '()'
        const flags = flagsToken.replace(/^\(|\)$/gu, '').split(/\s+/u).filter(flag => flag !== '')
        pendingAppend = { tag, mailbox: boxName, flags, size: Number(litMatch[1]) }
        if (!litToken.endsWith('+}')) send('+ Ready for literal data')
        return
      }
      if (cmd === 'UID') {
        const sub = (tokens[2] ?? '').toUpperCase()
        const box = selectedName === undefined ? undefined : mailboxes.get(selectedName)
        if (box === undefined) { send(`${tag} NO No mailbox selected`); return }
        if (sub === 'SEARCH') {
          let filtered = [...box.messages]
          for (let i = 3; i < tokens.length; i++) {
            const key = (tokens[i] ?? '').toUpperCase()
            if (key === 'CHARSET') { i++; continue }
            if (key === 'ALL') continue
            if (key === 'UNSEEN') { filtered = filtered.filter(msg => !msg.flags.includes('\\Seen')); continue }
            if (key === 'SEEN') { filtered = filtered.filter(msg => msg.flags.includes('\\Seen')); continue }
            if (key === 'UID' && i + 1 < tokens.length) {
              const range = tokens[++i] ?? ''
              filtered = filtered.filter(msg => matchUidSet(msg.uid, range))
            } else if (key === 'HEADER' && i + 2 < tokens.length) {
              const field = (tokens[++i] ?? '').toUpperCase()
              const needle = (tokens[++i] ?? '').toLowerCase()
              if (field === 'FROM') {
                filtered = filtered.filter(msg => msg.from.toLowerCase().includes(needle))
              } else if (field === 'SUBJECT') {
                filtered = filtered.filter(msg => msg.subject.toLowerCase().includes(needle))
              } else if (field === 'TO') {
                filtered = filtered.filter(msg => msg.to.join(', ').toLowerCase().includes(needle))
              } else if (field === 'CC') {
                filtered = filtered.filter(msg => (msg.cc ?? []).join(', ').toLowerCase().includes(needle))
              }
            } else if (key === 'FROM' && i + 1 < tokens.length) {
              // Mirror GreenMail 2.1.18: SEARCH FROM parses an exact InternetAddress and refuses bare spaces.
              const rawNeedle = tokens[++i] ?? ''
              if (/\s/u.test(rawNeedle) && !rawNeedle.includes('@')) {
                send(`${tag} BAD Invalid address in FROM search`)
                return
              }
              const needle = rawNeedle.toLowerCase()
              filtered = filtered.filter(msg => msg.from.toLowerCase() === needle)
            } else if (key === 'SUBJECT' && i + 1 < tokens.length) {
              const needle = (tokens[++i] ?? '').toLowerCase()
              filtered = filtered.filter(msg => msg.subject.toLowerCase().includes(needle))
            } else if (key === 'TEXT' && i + 1 < tokens.length) {
              const needle = (tokens[++i] ?? '').toLowerCase()
              filtered = filtered.filter(msg =>
                msg.subject.toLowerCase().includes(needle)
                || msg.body.toLowerCase().includes(needle)
                || msg.from.toLowerCase().includes(needle),
              )
            } else if (key === 'SINCE' && i + 1 < tokens.length) {
              const sinceMs = Date.parse(tokens[++i] ?? '')
              if (!Number.isNaN(sinceMs)) filtered = filtered.filter(msg => msg.date.getTime() >= sinceMs)
            }
          }
          const uids = filtered.map(msg => msg.uid).join(' ')
          send(uids === '' ? '* SEARCH' : `* SEARCH ${uids}`)
          send(`${tag} OK UID SEARCH completed`)
          return
        }
        if (sub === 'FETCH') {
          const range = tokens[3] ?? ''
          const itemsStr = tokens.slice(4).join(' ').toUpperCase()
          const wantBody = itemsStr.includes('BODY')
          box.messages.forEach((msg, index) => {
            if (!matchUidSet(msg.uid, range)) return
            const parts: string[] = [
              `UID ${msg.uid}`,
              `FLAGS (${msg.flags.join(' ')})`,
              `INTERNALDATE ${imapQuote(formatImapDate(msg.date))}`,
              `ENVELOPE ${envelopeOf(msg)}`,
            ]
            if (wantBody) {
              const raw = rawOf(msg)
              const bodyKey = itemsStr.includes('<0.') ? 'BODY[]<0>' : 'BODY[]'
              socket.write(`* ${index + 1} FETCH (${parts.join(' ')} ${bodyKey} {${raw.byteLength}}\r\n`)
              socket.write(raw)
              socket.write(')\r\n')
            } else {
              send(`* ${index + 1} FETCH (${parts.join(' ')})`)
            }
          })
          send(`${tag} OK UID FETCH completed`)
          return
        }
      }
      send(`${tag} OK ${cmd} completed`)
    }

    const drain = (): void => {
      for (;;) {
        if (pendingAppend !== undefined) {
          if (buffer.byteLength < pendingAppend.size + 2) return
          const raw = buffer.subarray(0, pendingAppend.size).toString('utf8')
          buffer = buffer.subarray(pendingAppend.size + 2)
          const current = pendingAppend
          pendingAppend = undefined
          const box = mailboxes.get(current.mailbox)
          if (box === undefined) {
            send(`${current.tag} NO [TRYCREATE] Mailbox not found`)
          } else {
            const uid = box.uidNext++
            box.messages.push({ ...parseSimpleMessage(raw, uid), flags: current.flags })
            if (flags.omitAppendUid) {
              send(`${current.tag} OK APPEND completed`)
            } else {
              send(`${current.tag} OK [APPENDUID ${box.uidValidity} ${uid}] APPEND completed`)
            }
          }
          continue
        }
        const crlf = buffer.indexOf('\r\n')
        if (crlf < 0) return
        const line = buffer.subarray(0, crlf).toString('utf8')
        buffer = buffer.subarray(crlf + 2)
        if (pendingAuthTag !== undefined) {
          const tag = pendingAuthTag
          pendingAuthTag = undefined
          handlePlainAuth(tag, line)
        } else if (line !== '') {
          handleCommand(line)
        }
      }
    }

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      drain()
    })
  })

  const smtpSockets = new Set<Socket>()
  const smtp = createServer((socket) => {
    smtpSockets.add(socket)
    socket.on('close', () => { smtpSockets.delete(socket) })
    let buffer = ''
    let authed = false
    let authStage: 'none' | 'plain' | 'login-user' | 'login-pass' = 'none'
    let loginUser = ''
    let inData = false
    let mailFrom = ''
    let rcptTo: string[] = []
    let dataLines: string[] = []

    const send = (line: string): void => { socket.write(`${line}\r\n`) }
    send('220 localhost ESMTP LocalTestSMTP')

    const handleLine = (line: string): void => {
      if (inData) {
        if (line === '.') {
          inData = false
          sent.push({ from: mailFrom, to: [...rcptTo], raw: dataLines.join('\r\n') })
          mailFrom = ''
          rcptTo = []
          dataLines = []
          send('250 2.0.0 OK queued')
        } else {
          dataLines.push(line.startsWith('..') ? line.slice(1) : line)
        }
        return
      }
      if (authStage === 'plain') {
        authStage = 'none'
        const [, user = '', pass = ''] = Buffer.from(line.trim(), 'base64').toString('utf8').split('\0')
        if (checkCreds(user, pass)) { authed = true; send('235 2.7.0 Authentication successful') }
        else send('535 5.7.8 Authentication credentials invalid')
        return
      }
      if (authStage === 'login-user') {
        loginUser = Buffer.from(line.trim(), 'base64').toString('utf8')
        authStage = 'login-pass'
        send('334 UGFzc3dvcmQ6')
        return
      }
      if (authStage === 'login-pass') {
        const pass = Buffer.from(line.trim(), 'base64').toString('utf8')
        authStage = 'none'
        if (checkCreds(loginUser, pass)) { authed = true; send('235 2.7.0 Authentication successful') }
        else send('535 5.7.8 Authentication credentials invalid')
        return
      }
      const upper = line.toUpperCase()
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        send('250-localhost')
        send('250 AUTH PLAIN LOGIN')
        return
      }
      if (upper.startsWith('AUTH PLAIN')) {
        const arg = line.slice('AUTH PLAIN'.length).trim()
        if (arg === '') {
          authStage = 'plain'
          send('334 ')
        } else {
          const [, user = '', pass = ''] = Buffer.from(arg, 'base64').toString('utf8').split('\0')
          if (checkCreds(user, pass)) { authed = true; send('235 2.7.0 Authentication successful') }
          else send('535 5.7.8 Authentication credentials invalid')
        }
        return
      }
      if (upper === 'AUTH LOGIN') {
        authStage = 'login-user'
        send('334 VXNlcm5hbWU6')
        return
      }
      if (upper === 'QUIT') { send('221 Bye'); socket.end(); return }
      if (upper === 'RSET') { mailFrom = ''; rcptTo = []; send('250 OK'); return }
      if (upper === 'NOOP') { send('250 OK'); return }
      if (!authed) { send('530 5.7.0 Authentication required'); return }
      if (upper.startsWith('MAIL FROM:')) {
        const match = /<([^>]*)>/u.exec(line)
        mailFrom = match?.[1] ?? line.slice('MAIL FROM:'.length).trim()
        rcptTo = []
        send('250 OK')
        return
      }
      if (upper.startsWith('RCPT TO:')) {
        const match = /<([^>]*)>/u.exec(line)
        rcptTo.push(match?.[1] ?? line.slice('RCPT TO:'.length).trim())
        send('250 OK')
        return
      }
      if (upper === 'DATA') {
        inData = true
        dataLines = []
        send('354 End data with <CR><LF>.<CR><LF>')
        return
      }
      send('502 Command not implemented')
    }

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let crlf = buffer.indexOf('\r\n')
      while (crlf >= 0) {
        const line = buffer.slice(0, crlf)
        buffer = buffer.slice(crlf + 2)
        handleLine(line)
        crlf = buffer.indexOf('\r\n')
      }
    })
  })

  await new Promise<void>((resolve) => { imap.listen(0, '127.0.0.1', resolve) })
  await new Promise<void>((resolve) => { smtp.listen(0, '127.0.0.1', resolve) })
  const imapPort = (imap.address() as AddressInfo).port
  const smtpPort = (smtp.address() as AddressInfo).port

  onTestFinished(async () => {
    for (const sock of imapSockets) sock.destroy()
    for (const sock of smtpSockets) sock.destroy()
    await Promise.all([
      new Promise<void>((resolve) => { imap.close(() => { resolve() }) }),
      new Promise<void>((resolve) => { smtp.close(() => { resolve() }) }),
    ])
  })

  return {
    imapPort,
    smtpPort,
    mailboxes,
    sent,
    get corruptStatus() { return flags.corruptStatus },
    set corruptStatus(value: boolean) { flags.corruptStatus = value },
    get omitAppendUid() { return flags.omitAppendUid },
    set omitAppendUid(value: boolean) { flags.omitAppendUid = value },
    deliver,
  }
}
