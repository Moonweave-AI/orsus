/** Locale-owned time and attachment wording of the WeChat page. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { WechatAttachment, WechatMessage } from '@moonweaveai/orsus-experimental-messages/capture-types'
import { dayKey } from './model.ts'

/** Translator of the page dictionary. */
export type WechatT = TranslateNS<'wechat'>

/**
 * Clock time of a message.
 * @param at - ISO timestamp.
 * @param t - page translator.
 * @returns hours and minutes in the page language.
 */
export function clockTime(at: string | number, t: WechatT): string {
  return new Intl.DateTimeFormat(t('localeTag'), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at))
}

/**
 * Heading of one day of messages.
 * @param day - `YYYY-MM-DD` local day.
 * @param now - current time in milliseconds.
 * @param t - page translator.
 * @returns today, yesterday or the written date.
 */
export function dayLabel(day: string, now: number, t: WechatT): string {
  const today = new Date(now)
  if (day === dayKey(today)) return t('today')
  if (day === dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return t('yesterday')
  return new Intl.DateTimeFormat(t('localeTag'), { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(`${day}T12:00:00`))
}

/**
 * Time shown beside a conversation: the clock today, the date otherwise.
 * @param at - ISO timestamp.
 * @param now - current time in milliseconds.
 * @param t - page translator.
 * @returns short time text.
 */
export function listTime(at: string, now: number, t: WechatT): string {
  return dayKey(new Date(at)) === dayKey(new Date(now))
    ? clockTime(at, t)
    : new Intl.DateTimeFormat(t('localeTag'), { month: 'short', day: 'numeric' }).format(new Date(at))
}

/**
 * Word naming an attachment kind.
 * @param attachment - stored attachment.
 * @param t - page translator.
 * @returns the localized word.
 */
export function attachmentWord(attachment: WechatAttachment, t: WechatT): string {
  switch (attachment.kind) {
    case 'image': return t('image')
    case 'file': return t('file')
    case 'video': return t('video')
    case 'audio': return t('audio')
    default: return t('attachment')
  }
}

/**
 * Why the bytes of an attachment are or are not stored.
 * @param state - stored state.
 * @param t - page translator.
 * @returns the localized state.
 */
export function attachmentState(state: string, t: WechatT): string {
  switch (state) {
    case 'available': return t('stateAvailable')
    case 'not_downloaded': return t('stateNotDownloaded')
    case 'pending': return t('statePending')
    case 'unsupported': return t('stateUnsupported')
    case 'size_limit': return t('stateTooLarge')
    case 'source_changed': return t('stateChanged')
    default: return t('stateOther')
  }
}

/**
 * One line describing a message in the list.
 * @param message - newest message.
 * @param t - page translator.
 * @returns its text, else the word for its first attachment.
 */
export function previewText(message: WechatMessage, t: WechatT): string {
  if (message.text.trim() !== '') return message.text
  const first = message.attachments[0]
  return first ? attachmentWord(first, t) : ''
}
