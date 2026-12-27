/** The WeChat row below the conversation list of the Messages sidebar. */
import { AppMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatT } from './format.ts'
import css from './WeChat.module.css'

/** Props of {@link SidebarRow}. */
export interface SidebarRowProps {
  readonly t: WechatT
  readonly open: () => void
  readonly dismissDrawer?: (() => void) | undefined
}

/**
 * Render the entry to the WeChat page.
 * @param props - translator, page opener and the drawer dismissal of narrow windows.
 * @returns the row.
 */
export function SidebarRow({ t, open, dismissDrawer }: SidebarRowProps) {
  return (
    <button type="button" className={css.sidebarRow} onClick={() => { open(); dismissDrawer?.() }}>
      <AppMark name={t('title')} mark="wechat" size={16} />
      <span>{t('sidebarRow')}</span>
    </button>
  )
}
