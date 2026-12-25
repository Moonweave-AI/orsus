/**
 * English and Simplified Chinese error messages for integration app definitions.
 * @module
 */

import { IntegrationError, type IntegrationErrorCode, type IntegrationErrorOptions } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

/** Simplified Chinese messages and key source for integration apps. */
export const integrationAppsZh = {
  'error.cancelled': '操作已取消。',
  'error.unreachable': '无法连接服务器。',
  'error.badAnswer': '服务器返回了无法识别的格式。',
  'error.plainLocalhostOnly': '仅允许连接 localhost 时关闭 TLS 加密。',
  'error.queryTimeout': '查询超出了语句超时限制。',
  'error.chapterBook': '该章节不在指定的书籍中。',
  'error.eventFloating': '该日程没有可识别的时区，请提供不带时差的时间。',
  'error.eventTimes': '无法读取该日程原有的时间，不能安全地修改时间。',
  'error.eventBothTimes': '将全天日程改为定时日程时，请同时给出开始和结束时间。',
  'error.eventOrder': '结束时间不能早于开始时间。移动开始时间时请同时给出结束时间。',
  'error.seriesExceptions': '该重复日程含有排除日期或单独修改过的场次，移动开始时间会打乱它们。请在日历应用中修改。',
  'error.seriesRule': '该重复规则与原开始日期或时间绑定，无法安全地移动。请在日历应用中修改。',
  'error.seriesOccurrence': '修改时间会作用于整个重复系列。请相对系列的第一场给出开始和结束时间，而不是某一后续场次。',
  'error.seriesAllDay': '无法安全地将重复日程在全天和定时之间切换。请在日历应用中修改。',
} as const

/** Locale keys of the integration-apps package. */
export type IntegrationAppLocaleKey = keyof typeof integrationAppsZh

/** English messages paired with {@link integrationAppsZh}. */
export const integrationAppsEn: Readonly<Record<IntegrationAppLocaleKey, string>> = {
  'error.cancelled': 'The call was cancelled',
  'error.unreachable': 'The server could not be reached',
  'error.badAnswer': 'The server answered in an unknown format',
  'error.plainLocalhostOnly': 'Plain connections without TLS are only allowed to localhost',
  'error.queryTimeout': 'The query exceeded the statement timeout',
  'error.chapterBook': 'The chapter is not in the named book',
  'error.eventFloating': 'This event has no known time zone; give the time without an offset',
  'error.eventTimes': 'The original times of this event cannot be read, so they cannot be changed safely',
  'error.eventBothTimes': 'Give both start and end when turning an all-day event into a timed one',
  'error.eventOrder': 'The end cannot be before the start; give a new end together with a new start',
  'error.seriesExceptions': 'This series has excluded dates or separately changed occurrences that a new start would break; change it in a calendar application',
  'error.seriesRule': 'The repeat rule depends on the original start, so it cannot be moved safely; change it in a calendar application',
  'error.seriesOccurrence': 'A time change applies to the whole series; give start and end relative to its first occurrence, not a later one',
  'error.seriesAllDay': 'A recurring event cannot be switched between all-day and timed safely; change it in a calendar application',
}

/**
 * Look up a bilingual message pair from {@link integrationAppsEn} and {@link integrationAppsZh}.
 * @param key - message key.
 * @returns English and Simplified Chinese text.
 */
export function appLocalText(key: IntegrationAppLocaleKey): LocalText {
  return { en: integrationAppsEn[key], zh: integrationAppsZh[key] }
}

/**
 * Construct an {@link IntegrationError} carrying localized English and Simplified Chinese text.
 * @param key - message key in {@link integrationAppsZh}.
 * @param code - stable integration error code.
 * @param options - structured error options.
 * @returns the typed error.
 */
export function localizedAppError(
  key: IntegrationAppLocaleKey,
  code: IntegrationErrorCode,
  options: Omit<IntegrationErrorOptions, 'local'> = {},
): IntegrationError {
  const local = appLocalText(key)
  return new IntegrationError(local.en, code, { ...options, local })
}
