/**
 * English and Simplified Chinese copy for shared app views (`ResultBlock`, `LiveViews`, `DraftBlock`, and
 * `connectorToolView`). Every user-visible string in `app-views/` lives here.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/locales
 */

import { useEffect, useMemo, useState } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

/** Locale namespace registered by `connectorToolView`. */
export const APP_VIEWS_NS = 'appViews'

/** Simplified Chinese copy and key source. */
export const appViewsZh = {
  'view.locale': 'zh',
  'view.empty': '暂无内容',
  'view.loading': '正在读取内容',
  'view.open': '打开',
  'view.copy': '复制',
  'view.copied': '已复制',
  'view.table': '数据表',
  'view.sortBy': '按 {column} 排序',
  'view.imageAlt': '图表预览',
  'view.holdImage': '加载来自 {host} 的图片（{alt}）',
  'view.allDay': '全天',
  'view.folder': '文件夹',
  'view.done': '已完成',
  'view.todo': '未完成',
  'view.moreRows': '另有 {n} 项未显示',
  'view.footnote': '脚注',
  'view.backToContent': '返回正文',
  'live.tabs': '实时视图',
  'live.refresh': '刷新',
  'live.updated': '{when}更新',
  'live.showMore': '显示更多',
  'live.openInApp': '在 {app} 中打开',
  'live.back': '返回',
  'live.emptyMessages': '暂无消息记录',
  'msg.type.image': '图片',
  'msg.type.sticker': '表情',
  'msg.type.file': '文件',
  'msg.type.voice': '语音',
  'msg.type.audio': '音频',
  'msg.type.video': '视频',
  'msg.type.link': '链接',
  'msg.type.miniapp': '小程序',
  'msg.type.channel': '视频号',
  'msg.type.card': '名片',
  'msg.type.location': '位置',
  'msg.type.forward': '合并转发',
  'msg.type.quote': '引用',
  'msg.type.announcement': '群公告',
  'msg.type.transfer': '转账',
  'msg.type.redpacket': '红包',
  'msg.type.recall': '撤回',
  'msg.type.pat': '拍一拍',
  'msg.type.voip': '通话',
  'msg.type.solitaire': '接龙',
  'msg.type.gift': '礼物',
  'msg.type.system': '系统',
  'msg.type.markdown': 'Markdown',
  'msg.localFile': '本机已缓存',
  'msg.durationSec': '{n} 秒',
  'live.retry': '重试',
  'live.confirm': '确认执行',
  'live.cancel': '取消',
  'live.applying': '正在执行…',
  'live.applied': '已更新',
  'live.offline': '当前处于离线状态。连接恢复后请重试',
  'live.signedOut': '此账号需要重新登录才能读取内容',
  'live.noPermission': '你没有查看或修改此内容的权限',
  'live.unreachable': '无法连接服务器。请检查网络或地址后重试',
  'live.rateLimited': '请求过于频繁，请稍后再试',
  'live.paidRefused': '“仅免费”已开启，无法调用可能产生费用的应用',
  'live.failed': '读取未完成。请重试',
  'live.notFound': '{app} 上没有这项内容。请检查服务器地址和账号的访问范围',
  'live.actionFailed': '操作未完成。请重试',
  'live.unknownOutcome': '不确定这次请求是否已经送达。重试前请先到 {app} 查看。',
  'draft.showExact': '查看原文',
  'draft.to': '收件人',
  'draft.subject': '主题',
  'draft.where': '位置',
  'draft.when': '时间',
  'draft.empty': '（无内容）',
  'time.now': '刚刚',
  'time.minutes': '{n} 分钟前',
  'time.hours': '{n} 小时前',
  'time.days': '{n} 天前',
  'time.months': '{n} 个月前',
  'time.years': '{n} 年前',
  'tool.connectedApp': '已连接的应用',
  'tool.preparing': '正在准备调用已连接的应用',
  'tool.running': '正在执行',
  'tool.waiting': '等待批准',
  'tool.done': '完成',
  'tool.failed': '失败',
  'tool.stopped': '已停止',
  'tool.unknownState': '结果未知',
  'tool.unknown': '不确定这次请求是否已经送达。重试前请先到 {app} 查看。',
  'tool.inspect': '查看详情',
} as const

/** Message keys owned by `app-views`. */
export type AppViewsKey = keyof typeof appViewsZh

/** English copy matching {@link appViewsZh}. */
export const appViewsEn = {
  'view.locale': 'en',
  'view.empty': 'Nothing to show',
  'view.loading': 'Loading content',
  'view.open': 'Open',
  'view.copy': 'Copy',
  'view.copied': 'Copied',
  'view.table': 'Result table',
  'view.sortBy': 'Sort by {column}',
  'view.imageAlt': 'Diagram preview',
  'view.holdImage': 'Load image from {host} ({alt})',
  'view.allDay': 'All day',
  'view.folder': 'Folder',
  'view.done': 'Done',
  'view.todo': 'Not done',
  'view.moreRows': '{n} more not shown',
  'view.footnote': 'Footnotes',
  'view.backToContent': 'Back to text',
  'live.tabs': 'Live views',
  'live.refresh': 'Refresh',
  'live.updated': 'Updated {when}',
  'live.showMore': 'Show more',
  'live.openInApp': 'Open in {app}',
  'live.back': 'Back',
  'live.emptyMessages': 'No messages yet',
  'msg.type.image': 'Image',
  'msg.type.sticker': 'Sticker',
  'msg.type.file': 'File',
  'msg.type.voice': 'Voice',
  'msg.type.audio': 'Audio',
  'msg.type.video': 'Video',
  'msg.type.link': 'Link',
  'msg.type.miniapp': 'Mini-program',
  'msg.type.channel': 'Channel',
  'msg.type.card': 'Card',
  'msg.type.location': 'Location',
  'msg.type.forward': 'Forwarded',
  'msg.type.quote': 'Quote',
  'msg.type.announcement': 'Announcement',
  'msg.type.transfer': 'Transfer',
  'msg.type.redpacket': 'Red packet',
  'msg.type.recall': 'Recalled',
  'msg.type.pat': 'Nudge',
  'msg.type.voip': 'Call',
  'msg.type.solitaire': 'Solitaire',
  'msg.type.gift': 'Gift',
  'msg.type.system': 'System',
  'msg.type.markdown': 'Markdown',
  'msg.localFile': 'Cached locally',
  'msg.durationSec': '{n}s',
  'live.retry': 'Retry',
  'live.confirm': 'Confirm',
  'live.cancel': 'Cancel',
  'live.applying': 'Applying…',
  'live.applied': 'Updated',
  'live.offline': 'You appear to be offline. Reconnect and try again.',
  'live.signedOut': 'Sign in to this account again to view its content.',
  'live.noPermission': 'You do not have permission for this action.',
  'live.unreachable': 'The server could not be reached. Check your network and try again.',
  'live.rateLimited': 'The server asked to slow down. Try again in a moment.',
  'live.paidRefused': 'Free apps only is on, so metered apps are refused.',
  'live.failed': 'Could not load this view. Try again.',
  'live.notFound': '{app} has nothing at this address. Check the server address and what the account may read.',
  'live.actionFailed': 'Could not complete this change. Try again.',
  'live.unknownOutcome': 'It is not known whether this arrived. Look in {app} before you try again.',
  'draft.showExact': 'Show exact text',
  'draft.to': 'To',
  'draft.subject': 'Subject',
  'draft.where': 'Where',
  'draft.when': 'When',
  'draft.empty': '(Empty)',
  'time.now': 'just now',
  'time.minutes': '{n} min ago',
  'time.hours': '{n} h ago',
  'time.days': '{n} d ago',
  'time.months': '{n} mo ago',
  'time.years': '{n} y ago',
  'tool.connectedApp': 'the connected app',
  'tool.preparing': 'Preparing connected app call',
  'tool.running': 'Running',
  'tool.waiting': 'Needs approval',
  'tool.done': 'Done',
  'tool.failed': 'Failed',
  'tool.stopped': 'Stopped',
  'tool.unknownState': 'Outcome unknown',
  'tool.unknown': 'It is not known whether this arrived. Look in {app} before you try again.',
  'tool.inspect': 'Inspect',
} as const satisfies Record<AppViewsKey, string>

/** Translator function over {@link AppViewsKey}. */
export type AppViewsT = (key: AppViewsKey, params?: Readonly<Record<string, string | number>>) => string

function detectDocumentZh(): boolean {
  if (typeof document === 'undefined') return false
  return /^zh\b/i.test(document.documentElement.lang)
}

/**
 * Build a translator for one language code (`'en'` or `'zh'`).
 * @param zh - true for Simplified Chinese, false for English.
 * @returns a stable translator interpolating `{name}` placeholders.
 */
export function translateAppViews(zh: boolean): AppViewsT {
  const dict: Readonly<Record<AppViewsKey, string>> = zh ? appViewsZh : appViewsEn
  return (key, params) => {
    const template = dict[key]
    return params === undefined ? template : kit.fmt(template, params)
  }
}

/**
 * Resolve the translator for an `app-views` component: uses `override` when supplied by a slot registration, otherwise
 * tracks `<html lang>` kept current by `LocaleRuntime`.
 * @param override - optional slot-injected translator.
 * @returns the active translator and whether Simplified Chinese is active.
 */
export function useAppViewsLocale(override?: AppViewsT): { readonly t: AppViewsT; readonly zh: boolean } {
  const [docZh, setDocZh] = useState(detectDocumentZh)
  useEffect(() => {
    if (override !== undefined || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    setDocZh(detectDocumentZh())
    const observer = new MutationObserver(() => { setDocZh(detectDocumentZh()) })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => { observer.disconnect() }
  }, [override])

  return useMemo(() => {
    if (override !== undefined) {
      return { t: override, zh: override('view.locale') === 'zh' }
    }
    return { t: translateAppViews(docZh), zh: docZh }
  }, [override, docZh])
}

/**
 * Pick the localized string of an app-supplied {@link LocalText} value.
 * @param value - bilingual text from an app definition.
 * @param zh - whether Simplified Chinese is active.
 * @returns the string in the active language, falling back to English when blank.
 */
export function pickLocalText(value: LocalText, zh: boolean): string {
  const chosen = zh ? value.zh : value.en
  return chosen.trim() === '' ? value.en : chosen
}
