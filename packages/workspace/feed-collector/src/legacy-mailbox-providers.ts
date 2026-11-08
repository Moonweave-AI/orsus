/** Fixed TLS endpoints for mailboxes that authorize third-party clients with app passwords. */

/** Additional account-backed mail sources and their provider-operated IMAP hosts on port 993. */
export const legacyMailboxProviders = [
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
