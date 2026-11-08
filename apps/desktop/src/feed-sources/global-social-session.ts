/** Authenticated browser cookie scopes shared by social feed readers. */
import type { FeedCommand } from '../feed-descriptor.ts'

/** Signed-in cookie sets for source reads and account-scoped retention. */
export const socialSession = {
  facebook: { authentication: 'required', authCookies: { url: 'https://www.facebook.com', names: ['c_user', 'xs'] } },
  instagram: { authentication: 'required', authCookies: { url: 'https://www.instagram.com', names: ['sessionid'] } },
  linkedin: { authentication: 'required', authCookies: { url: 'https://www.linkedin.com', names: ['li_at'] } },
  pinterest: { authentication: 'required', authCookies: { url: 'https://www.pinterest.com', names: ['__Secure-s_a', '_pinterest_sess'] } },
  reddit: { authentication: 'required', authCookies: { url: 'https://www.reddit.com', names: ['reddit_session'] } },
  tiktok: { authentication: 'required', authCookies: { url: 'https://www.tiktok.com', names: [['sessionid', 'sid_tt']] } },
  twitter: { authentication: 'required', authCookies: { url: 'https://x.com', names: ['auth_token', 'ct0'] } },
  youtube: { authentication: 'required', authCookies: { url: 'https://www.youtube.com', names: ['LOGIN_INFO', ['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID']] } },
} satisfies Record<string, Pick<FeedCommand, 'authentication' | 'authCookies'>>
