/**
 * Logo of an app: our own drawing where the simple-icons package has none, else {@link AppMark}. Each drawing follows
 * the maker's own logo and names that maker's product. The drawings load with the first logo that needs them.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/brand-app-mark
 */

import { lazy, Suspense, type ReactNode } from 'react'
import { AppMark, type AppMarkProps } from '@moonweaveai/orsus-client-ui-primitives'
import { inkMarks } from './brand-ink-marks.tsx'
import { drawnMarks, type DrawnMarkSlug } from './brand-marks.ts'
import css from './Customize.module.css'

const isDrawnMark = (slug: string | undefined): slug is DrawnMarkSlug => drawnMarks.some(known => known === slug)

const DrawnMark = lazy(async () => ({ default: (await import('./drawn-mark.tsx')).DrawnMark }))

/** Ids and names of apps whose logo has another name. */
const BRAND_BY_NAME: Readonly<Record<string, string>> = {
  lark: 'feishu',
  wxwork: 'wecom',
  'microsoft teams': 'teams',
  'vs code': 'vscode',
  'open-vsx': 'openvsx',
  'open vsx': 'openvsx',
  'twilio-sms': 'twilio',
  'twilio sms': 'twilio',
  'wps-collaboration': 'wps',
  'wps 365': 'wps',
  'tencent meeting': 'tencent-meeting',
  rcs: 'googlemessages',
  'google rcs for business': 'googlemessages',
  'stalwart ce': 'stalwart',
  'microsoft to do': 'microsoft-todo',
  'activepieces ce': 'activepieces',
  'openai-news': 'openai',
  'openai news': 'openai',
  deepseek: 'deepseek',
  'deepseek-news': 'deepseek',
  qwen: 'qwen',
  'qwen-news': 'qwen',
  'zhipu-news': 'zhipu',
  'zhipu ai': 'zhipu',
  'google-chat': 'googlechat',
  'google chat': 'googlechat',
  'rocket-chat': 'rocketdotchat',
  'github-discussions': 'github',
  'github discussions': 'github',
  wechat: 'wechat',
  qq: 'qq',
  telegram: 'telegram',
  discord: 'discord',
  line: 'line',
  whatsapp: 'whatsapp',
  messenger: 'messenger',
  viber: 'viber',
  signal: 'signal',
  imessage: 'imessage',
  matrix: 'matrix',
  mattermost: 'mattermost',
  zulip: 'zulip',
  xmpp: 'xmpp',
  gitter: 'gitter',
  discourse: 'discourse',
  jitsi: 'jitsi',
  mumble: 'mumble',
  ntfy: 'ntfy',
  notion: 'notion',
  obsidian: 'obsidian',
  tailscale: 'tailscale',
  github: 'github',
}

/**
 * Find the logo of an app or catalogue row.
 * @param idOrName - app id, catalogue id, or display name; decides when the mark is absent or a neutral `generic:*` symbol.
 * @param mark - logo name from the app definition or catalogue.
 * @returns the logo name, or the given mark when the app has no logo of its own.
 */
export function resolveBrandMark(idOrName: string, mark?: string): string | undefined {
  const given = mark?.trim()
  if (given !== undefined && given !== '' && !given.startsWith('generic:')) return BRAND_BY_NAME[given.toLowerCase()] ?? given
  const key = idOrName.trim().toLowerCase().replace(/^mcp:/u, '')
  return BRAND_BY_NAME[key] ?? (key in inkMarks || isDrawnMark(key) ? key : given)
}

/**
 * Tile with the logo of an app.
 * @param props - app name, logo name, tile size, and extra class name.
 * @returns decorative element; the owner renders the app name beside it.
 */
export function BrandAppMark({ name, mark, size = 36, className }: AppMarkProps): ReactNode {
  const resolved = resolveBrandMark(name, mark)
  const drawing = resolved === undefined ? undefined : inkMarks[resolved]
    ?? (isDrawnMark(resolved) ? <Suspense fallback={null}><DrawnMark slug={resolved} /></Suspense> : undefined)
  if (drawing === undefined) return <AppMark name={name} mark={resolved} size={size} className={className} />
  return (
    <span className={className === undefined ? css.brandMark : `${css.brandMark} ${className}`} data-size={size} data-app-mark={resolved} aria-hidden="true">
      {drawing}
    </span>
  )
}
