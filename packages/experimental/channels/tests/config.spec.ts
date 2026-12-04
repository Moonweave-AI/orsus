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
    ['unknown adapter', { adapters: JSON.parse('{"irc":{}}') as ChannelsConfig['adapters'] }, /adapters.*unknown key "irc"/],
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

const wecom = {
  enabled: true,
  path: '/channels/wecom',
  corpIdCredential: 'WECOM_CORP_ID',
  agentIdCredential: 'WECOM_AGENT_ID',
  secretCredential: 'WECOM_SECRET',
  tokenCredential: 'WECOM_TOKEN',
  encodingAesKeyCredential: 'WECOM_AES_KEY',
}
const qq = { enabled: true, path: '/channels/qq', appIdCredential: 'QQ_APP_ID', appSecretCredential: 'QQ_APP_SECRET' }
const slack = { enabled: true, path: '/channels/slack', botTokenCredential: 'SLACK_BOT_TOKEN', signingSecretCredential: 'SLACK_SIGNING_SECRET' }
const discord = { enabled: true, path: '/channels/discord', botTokenCredential: 'DISCORD_BOT_TOKEN', publicKeyCredential: 'DISCORD_PUBLIC_KEY' }

describe('chat platform adapters', () => {
  it('starts none of them by default', () => {
    const disabled = { adapters: { wecomWechat: { enabled: false }, qq: {}, slack: { path: '/x' }, discord: { enabled: false } } }
    expect(resolveChannelsConfig(disabled)).toEqual({ maxMessageBytes: 65_536 })
  })

  it('applies the defaults only in the resolve step', () => {
    const common = { principals: [], maxBodyBytes: 262_144, requestTimeoutMs: 15_000, replayWindowSeconds: 300 }
    const resolved = resolveChannelsConfig({ adapters: { wecomWechat: wecom, qq, slack, discord } })
    expect(resolved.wecomWechat).toEqual({
      ...common,
      path: '/channels/wecom',
      apiBaseUrl: 'https://qyapi.weixin.qq.com',
      corpIdCredential: 'WECOM_CORP_ID',
      agentIdCredential: 'WECOM_AGENT_ID',
      secretCredential: 'WECOM_SECRET',
      tokenCredential: 'WECOM_TOKEN',
      encodingAesKeyCredential: 'WECOM_AES_KEY',
    })
    expect(resolved.qq).toEqual({
      ...common,
      path: '/channels/qq',
      apiBaseUrl: 'https://api.sgroup.qq.com',
      tokenUrl: 'https://bots.qq.com/app/getAppAccessToken',
      appIdCredential: 'QQ_APP_ID',
      appSecretCredential: 'QQ_APP_SECRET',
    })
    expect(resolved.slack).toEqual({
      ...common,
      path: '/channels/slack',
      apiBaseUrl: 'https://slack.com',
      botTokenCredential: 'SLACK_BOT_TOKEN',
      signingSecretCredential: 'SLACK_SIGNING_SECRET',
    })
    expect(resolved.discord).toEqual({
      ...common,
      path: '/channels/discord',
      apiBaseUrl: 'https://discord.com/api/v10',
      botTokenCredential: 'DISCORD_BOT_TOKEN',
      publicKeyCredential: 'DISCORD_PUBLIC_KEY',
      acknowledgementText: 'Received.',
    })
  })

  it('keeps explicit values', () => {
    const tuned = { maxBodyBytes: 5, requestTimeoutMs: 9, replayWindowSeconds: 60, apiBaseUrl: 'http://127.0.0.1:9000/' }
    const resolved = resolveChannelsConfig({
      adapters: {
        wecomWechat: { ...wecom, ...tuned, principals: [{ externalId: 'boss.1@corp', role: 'owner' }, { externalId: 'alice', role: 'member' }] },
        qq: { ...qq, ...tuned, tokenUrl: 'https://token.example.test/path/', principals: [{ externalId: 'OPENID0123456789', role: 'contact' }] },
        slack: { ...slack, ...tuned, principals: [{ externalId: 'U012ABC', role: 'owner' }, { externalId: 'W0ENTERPR', role: 'unknown' }] },
        discord: { ...discord, ...tuned, acknowledgementText: 'On it', principals: [{ externalId: '123456789012345678', role: 'owner' }] },
      },
    })
    expect(resolved.wecomWechat).toMatchObject({ ...tuned, apiBaseUrl: 'http://127.0.0.1:9000', principals: [{ externalId: 'boss.1@corp', role: 'owner' }, { externalId: 'alice', role: 'member' }] })
    expect(resolved.qq).toMatchObject({ tokenUrl: 'https://token.example.test/path', principals: [{ externalId: 'OPENID0123456789', role: 'contact' }] })
    expect(resolved.slack?.principals).toEqual([{ externalId: 'U012ABC', role: 'owner' }, { externalId: 'W0ENTERPR', role: 'unknown' }])
    expect(resolved.discord).toMatchObject({ acknowledgementText: 'On it', replayWindowSeconds: 60 })
  })

  it.each<[string, ChannelsConfig, RegExp]>([
    ['unknown WeCom key', { adapters: { wecomWechat: JSON.parse('{"enabled":true,"nope":1}') as typeof wecom } }, /unknown key "nope"/],
    ['zero replay window', { adapters: { slack: { ...slack, replayWindowSeconds: 0 } } }, /replayWindowSeconds/],
    ['replay window above the clock limit', { adapters: { discord: { ...discord, replayWindowSeconds: 2 ** 40 } } }, /replayWindowSeconds/],
    ['timeout above the clock limit', { adapters: { qq: { ...qq, requestTimeoutMs: 2 ** 40 } } }, /requestTimeoutMs/],
    ['zero body limit', { adapters: { wecomWechat: { ...wecom, maxBodyBytes: 0 } } }, /maxBodyBytes/],
    ['missing WeCom path', { adapters: { wecomWechat: { ...wecom, path: undefined } } }, /wecomWechat needs `path`/],
    ['relative QQ path', { adapters: { qq: { ...qq, path: 'qq' } } }, /adapters\.qq path must be an absolute/],
    ['missing WeCom corp id', { adapters: { wecomWechat: { ...wecom, corpIdCredential: undefined } } }, /needs `corpIdCredential`/],
    ['missing WeCom agent id', { adapters: { wecomWechat: { ...wecom, agentIdCredential: undefined } } }, /needs `agentIdCredential`/],
    ['missing WeCom secret', { adapters: { wecomWechat: { ...wecom, secretCredential: undefined } } }, /needs `secretCredential`/],
    ['missing WeCom Token', { adapters: { wecomWechat: { ...wecom, tokenCredential: undefined } } }, /needs `tokenCredential`/],
    ['missing WeCom EncodingAESKey', { adapters: { wecomWechat: { ...wecom, encodingAesKeyCredential: undefined } } }, /needs `encodingAesKeyCredential`/],
    ['missing QQ app id', { adapters: { qq: { ...qq, appIdCredential: undefined } } }, /needs `appIdCredential`/],
    ['missing QQ secret', { adapters: { qq: { ...qq, appSecretCredential: undefined } } }, /needs `appSecretCredential`/],
    ['missing Slack bot token', { adapters: { slack: { ...slack, botTokenCredential: undefined } } }, /needs `botTokenCredential`/],
    ['missing Slack signing secret', { adapters: { slack: { ...slack, signingSecretCredential: undefined } } }, /needs `signingSecretCredential`/],
    ['missing Discord bot token', { adapters: { discord: { ...discord, botTokenCredential: undefined } } }, /needs `botTokenCredential`/],
    ['missing Discord public key', { adapters: { discord: { ...discord, publicKeyCredential: undefined } } }, /needs `publicKeyCredential`/],
    ['bad WeCom credential name', { adapters: { wecomWechat: { ...wecom, tokenCredential: 'not valid' } } }, /wecomWechat\.tokenCredential is not a credential reference name/],
    ['bad QQ credential name', { adapters: { qq: { ...qq, appSecretCredential: 'a b' } } }, /qq\.appSecretCredential is not a credential reference name/],
    ['bad Slack credential name', { adapters: { slack: { ...slack, botTokenCredential: 'a b' } } }, /slack\.botTokenCredential is not a credential reference name/],
    ['bad Discord credential name', { adapters: { discord: { ...discord, publicKeyCredential: 'a b' } } }, /discord\.publicKeyCredential is not a credential reference name/],
    ['plain http WeCom API', { adapters: { wecomWechat: { ...wecom, apiBaseUrl: 'http://qyapi.weixin.qq.com' } } }, /apiBaseUrl must be an https URL/],
    ['plain http QQ token URL', { adapters: { qq: { ...qq, tokenUrl: 'http://bots.qq.com/token' } } }, /tokenUrl must be an https URL/],
    ['Slack API URL with credentials', { adapters: { slack: { ...slack, apiBaseUrl: 'https://u:p@slack.com' } } }, /apiBaseUrl must not carry credentials/],
    ['Discord API URL with a query', { adapters: { discord: { ...discord, apiBaseUrl: 'https://discord.com/api?x=1' } } }, /apiBaseUrl must not carry credentials/],
    ['blank acknowledgement', { adapters: { discord: { ...discord, acknowledgementText: '  ' } } }, /acknowledgementText must be 1 to 2000 characters/],
    ['long acknowledgement', { adapters: { discord: { ...discord, acknowledgementText: 'x'.repeat(2001) } } }, /acknowledgementText must be 1 to 2000 characters/],
    ['WeCom contact', { adapters: { wecomWechat: { ...wecom, principals: [{ externalId: 'ext', role: 'contact' }] } } }, /principals must have the role owner or member/],
    ['WeCom unknown', { adapters: { wecomWechat: { ...wecom, principals: [{ externalId: 'ext', role: 'unknown' }] } } }, /principals must have the role owner or member/],
    ['WeCom user id with spaces', { adapters: { wecomWechat: { ...wecom, principals: [{ externalId: 'a b', role: 'owner' }] } } }, /WeCom user ids/],
    ['QQ openid that is too short', { adapters: { qq: { ...qq, principals: [{ externalId: 'abc', role: 'owner' }] } } }, /QQ user openids/],
    ['lowercase Slack id', { adapters: { slack: { ...slack, principals: [{ externalId: 'u012abc', role: 'owner' }] } } }, /Slack member ids/],
    ['non-numeric Discord id', { adapters: { discord: { ...discord, principals: [{ externalId: 'grace', role: 'owner' }] } } }, /Discord user ids/],
    ['duplicate Slack sender', { adapters: { slack: { ...slack, principals: [{ externalId: 'U012ABC', role: 'owner' }, { externalId: 'U012ABC', role: 'member' }] } } }, /twice/],
    ['two adapters on one path', { adapters: { slack: { ...slack, path: '/shared' }, discord: { ...discord, path: '/shared' } } }, /discord path is already used by another adapter/],
    ['Telegram and WeCom on one path', { adapters: { telegram: { ...telegram, path: '/shared' }, wecomWechat: { ...wecom, path: '/shared' } } }, /wecomWechat path is already used/],
  ])('fails loud on %s', (_label, config, message) => {
    expect(() => resolveChannelsConfig(config)).toThrow(message)
  })
})

describe('Config schema', () => {
  it('accepts a full document and an empty one', () => {
    expect(Config({})).toEqual({})
    const parsed = Config({ adapters: { telegram, email: { ...email, principals: [{ externalId: 'boss@example.test', role: 'owner' }] } } })
    expect(parsed.adapters?.telegram?.path).toBe('/channels/telegram')
    const platforms = Config({ adapters: { wecomWechat: wecom, qq, slack, discord } })
    expect(platforms.adapters?.discord?.publicKeyCredential).toBe('DISCORD_PUBLIC_KEY')
    expect(platforms.adapters?.wecomWechat?.encodingAesKeyCredential).toBe('WECOM_AES_KEY')
  })
})
