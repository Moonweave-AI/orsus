import { describe, expect, it } from 'vitest'
import { Config, resolveChannelsConfig, type Config as ChannelsConfig } from '../src/index.ts'

const telegram = {
  enabled: true,
  path: '/channels/telegram',
  botTokenCredential: 'TG_BOT_TOKEN',
  secretTokenCredential: 'TG_SECRET',
}

const server = { host: 'mail.example.test', port: 993, user: 'bot', passwordCredential: 'MAIL_PASSWORD' }
const email = {
  enabled: true,
  address: 'bot@example.test',
  imap: server,
  smtp: { ...server, port: 465, passwordCredential: 'SMTP_PASSWORD' },
}

describe('resolveChannelsConfig', () => {
  it('starts no adapter by default', () => {
    expect(resolveChannelsConfig({})).toEqual({ maxMessageBytes: 65_536 })
    expect(resolveChannelsConfig({ adapters: {} })).toEqual({ maxMessageBytes: 65_536 })
    const disabled = { adapters: { telegram: { enabled: false }, email: { enabled: false } } }
    expect(resolveChannelsConfig(disabled)).toEqual({ maxMessageBytes: 65_536 })
    expect(resolveChannelsConfig({ adapters: { telegram: { path: '/x' }, email: {} } })).toEqual({ maxMessageBytes: 65_536 })
  })

  it('applies the Telegram defaults only in the resolve step', () => {
    const resolved = resolveChannelsConfig({ adapters: { telegram } })
    expect(resolved.telegram).toEqual({
      path: '/channels/telegram',
      botTokenCredential: 'TG_BOT_TOKEN',
      secretTokenCredential: 'TG_SECRET',
      principals: [],
      apiBaseUrl: 'https://api.telegram.org',
      maxBodyBytes: 262_144,
      requestTimeoutMs: 15_000,
    })
    expect(resolved.email).toBeUndefined()
  })

  it('keeps explicit Telegram values and normalizes the API base URL', () => {
    const resolved = resolveChannelsConfig({
      maxMessageBytes: 100,
      adapters: {
        telegram: {
          ...telegram,
          apiBaseUrl: 'http://127.0.0.1:8081/',
          maxBodyBytes: 5,
          requestTimeoutMs: 9,
          principals: [{ externalId: '42', role: 'owner' }],
        },
      },
    })
    expect(resolved.maxMessageBytes).toBe(100)
    expect(resolved.telegram).toMatchObject({
      apiBaseUrl: 'http://127.0.0.1:8081',
      maxBodyBytes: 5,
      requestTimeoutMs: 9,
      principals: [{ externalId: '42', role: 'owner' }],
    })
    expect(resolveChannelsConfig({ adapters: { telegram: { ...telegram, apiBaseUrl: 'https://tg.example.test/proxy' } } }).telegram?.apiBaseUrl)
      .toBe('https://tg.example.test/proxy')
  })

  it('applies the email defaults only in the resolve step', () => {
    const resolved = resolveChannelsConfig({ adapters: { email } })
    expect(resolved.email).toEqual({
      account: {
        address: 'bot@example.test',
        imap: { host: 'mail.example.test', port: 993, secure: true, user: 'bot' },
        smtp: { host: 'mail.example.test', port: 465, secure: true, user: 'bot' },
      },
      imapPasswordCredential: 'MAIL_PASSWORD',
      smtpPasswordCredential: 'SMTP_PASSWORD',
      principals: [],
      pollSeconds: 60,
      fetchLimit: 20,
      requireDkim: true,
    })
  })

  it('keeps explicit email values', () => {
    const resolved = resolveChannelsConfig({
      adapters: {
        email: {
          ...email,
          imap: { ...server, secure: false },
          pollSeconds: 5,
          fetchLimit: 3,
          requireDkim: false,
          principals: [{ externalId: 'boss@example.test', role: 'owner' }],
        },
      },
    })
    expect(resolved.email).toMatchObject({
      account: { imap: { secure: false } },
      pollSeconds: 5,
      fetchLimit: 3,
      requireDkim: false,
      principals: [{ externalId: 'boss@example.test', role: 'owner' }],
    })
  })

  it.each<[string, ChannelsConfig, RegExp]>([
    ['unknown top-level key', JSON.parse('{"nope":1}') as ChannelsConfig, /unknown key "nope"/],
    ['unknown adapter', { adapters: JSON.parse('{"slack":{}}') as ChannelsConfig['adapters'] }, /adapters.*unknown key "slack"/],
    [
      'unknown Telegram key',
      { adapters: { telegram: JSON.parse('{"enabled":true,"nope":1}') as NonNullable<ChannelsConfig['adapters']>['telegram'] } },
      /unknown key "nope"/,
    ],
    ['zero body limit', { adapters: { telegram: { ...telegram, maxBodyBytes: 0 } } }, /maxBodyBytes/],
    ['timeout above the clock limit', { adapters: { telegram: { ...telegram, requestTimeoutMs: 2 ** 40 } } }, /requestTimeoutMs/],
    ['poll interval above the clock limit', { adapters: { email: { ...email, pollSeconds: 2 ** 40 } } }, /pollSeconds/],
    ['missing Telegram path', { adapters: { telegram: { ...telegram, path: undefined } } }, /needs `path`/],
    ['missing bot token credential', { adapters: { telegram: { ...telegram, botTokenCredential: undefined } } }, /needs `botTokenCredential`/],
    ['missing secret credential', { adapters: { telegram: { ...telegram, secretTokenCredential: undefined } } }, /needs `secretTokenCredential`/],
    ['relative path', { adapters: { telegram: { ...telegram, path: 'tg' } } }, /absolute non-root pathname/],
    ['root path', { adapters: { telegram: { ...telegram, path: '/' } } }, /absolute non-root pathname/],
    ['trailing slash', { adapters: { telegram: { ...telegram, path: '/tg/' } } }, /absolute non-root pathname/],
    ['query in path', { adapters: { telegram: { ...telegram, path: '/tg?x=1' } } }, /absolute non-root pathname/],
    ['fragment in path', { adapters: { telegram: { ...telegram, path: '/tg#x' } } }, /absolute non-root pathname/],
    ['bad credential name', { adapters: { telegram: { ...telegram, botTokenCredential: 'not valid' } } }, /botTokenCredential is not a credential reference name/],
    ['plain http API', { adapters: { telegram: { ...telegram, apiBaseUrl: 'http://api.telegram.org' } } }, /https URL/],
    ['unparsable API URL', { adapters: { telegram: { ...telegram, apiBaseUrl: 'not a url' } } }, /https URL/],
    ['API URL with credentials', { adapters: { telegram: { ...telegram, apiBaseUrl: 'https://u:p@api.telegram.org' } } }, /must not carry credentials/],
    ['API URL with a query', { adapters: { telegram: { ...telegram, apiBaseUrl: 'https://api.telegram.org/?a=1' } } }, /must not carry credentials/],
    ['non-numeric Telegram owner', { adapters: { telegram: { ...telegram, principals: [{ externalId: 'alice', role: 'owner' }] } } }, /Telegram user ids/],
    ['duplicate Telegram sender', { adapters: { telegram: { ...telegram, principals: [{ externalId: '1', role: 'owner' }, { externalId: '1', role: 'member' }] } } }, /twice/],
    ['missing email address', { adapters: { email: { ...email, address: undefined } } }, /needs `address`/],
    ['bad email address', { adapters: { email: { ...email, address: 'nobody' } } }, /mail address/],
    ['missing imap', { adapters: { email: { ...email, imap: undefined } } }, /needs `imap`/],
    ['missing smtp', { adapters: { email: { ...email, smtp: undefined } } }, /needs `smtp`/],
    ['bad imap port', { adapters: { email: { ...email, imap: { ...server, port: 70000 } } } }, /imap\.port/],
    ['bad smtp credential', { adapters: { email: { ...email, smtp: { ...server, passwordCredential: 'a b' } } } }, /smtp\.passwordCredential is not a credential reference name/],
    ['uppercase mail owner', { adapters: { email: { ...email, principals: [{ externalId: 'Boss@example.test', role: 'owner' }] } } }, /lowercase mail addresses/],
    ['bad role', { adapters: { email: { ...email, principals: [JSON.parse('{"externalId":"a@b.c","role":"god"}') as { externalId: string; role: 'owner' }] } } }, /principals/],
  ])('fails loud on %s', (_label, config, message) => {
    expect(() => resolveChannelsConfig(config)).toThrow(message)
  })
})

describe('Config schema', () => {
  it('accepts a full document and an empty one', () => {
    expect(Config({})).toEqual({})
    const parsed = Config({ adapters: { telegram, email: { ...email, principals: [{ externalId: 'boss@example.test', role: 'owner' }] } } })
    expect(parsed.adapters?.telegram?.path).toBe('/channels/telegram')
  })
})
