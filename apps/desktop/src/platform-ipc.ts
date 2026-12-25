/** Shared names for the desktop Platform bridge. */
/** Private desktop channels; the Platform renderer receives bootstrap and locale updates. */
export const PLATFORM_IPC = {
  bootstrap: 'orsus-platform:bootstrap',
  localeChanged: 'orsus-platform:locale-changed',
  open: 'orsus-platform:open',
  bounds: 'orsus-platform:bounds',
  close: 'orsus-platform:close',
} as const

/** Resolved Platform language; Desktop resolves the system preference before sending it. */
export type PlatformLocale = 'en_US' | 'zh_CN'
