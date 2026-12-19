/** Fixed TLS destinations for provider-specific app passwords. */

const providers = [
  { id: 'gmx', sourceName: 'GMX Mail', host: 'imap.gmx.com' },
  { id: 'gmail', sourceName: 'Gmail', host: 'imap.gmail.com', domains: ['gmail.com', 'googlemail.com'] },
  { id: 'fastmail', sourceName: 'Fastmail', host: 'imap.fastmail.com' },
  { id: 'icloud', sourceName: 'iCloud Mail', host: 'imap.mail.me.com', domains: ['icloud.com', 'me.com', 'mac.com'], login: 'local' },
  { id: 'yahoo', sourceName: 'Yahoo Mail', host: 'imap.mail.yahoo.com' },
  { id: 'qq', sourceName: 'QQ邮箱', host: 'imap.qq.com', domains: ['qq.com', 'foxmail.com', 'vip.qq.com'] },
  { id: 'netease-126', sourceName: '126邮箱', host: 'imap.126.com', domains: ['126.com'], identify: true },
  { id: 'netease-163', sourceName: '163邮箱', host: 'imap.163.com', domains: ['163.com'], identify: true },
  { id: 'mailru', sourceName: 'Mail.ru', host: 'imap.mail.ru' },
  { id: 'yandex', sourceName: 'Yandex Mail', host: 'imap.yandex.com' },
  {
    id: 'sina', sourceName: '新浪邮箱', host: 'imap.sina.com',
    domains: ['sina.com', 'sina.cn', 'vip.sina.com', 'vip.sina.cn'],
    hostByDomain: {
      'sina.com': 'imap.sina.com',
      'sina.cn': 'imap.sina.cn',
      'vip.sina.com': 'imap.vip.sina.com',
      'vip.sina.cn': 'imap.vip.sina.cn',
    },
  },
  { id: 'tencent-enterprise', sourceName: '腾讯企业邮箱', host: 'imap.exmail.qq.com' },
  { id: 'aliyun-enterprise', sourceName: '阿里企业邮箱', host: 'imap.qiye.aliyun.com' },
] as const

/** Identifier of a fixed IMAP provider and its credential slot. */
export type MailboxProviderId = (typeof providers)[number]['id']

/** TLS destination and documented username rules for one mailbox provider. */
export interface MailboxProvider {
  id: MailboxProviderId
  sourceName: string
  host: string
  domains?: readonly string[]
  hostByDomain?: Readonly<Record<string, string>>
  login?: 'local'
  identify?: true
}

/** Providers available to the Host's read-only IMAP adapter. */
export const mailboxProviders: readonly MailboxProvider[] = providers
