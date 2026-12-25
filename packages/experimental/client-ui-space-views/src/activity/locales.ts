/** Space activity view copy. */

/** Locale namespace registered for the activity renderer. */
export const ACTIVITY_NS = 'space-activity'

/** Simplified Chinese activity view copy. */
export const zh = {
  'activity.invalidFilters': '此视图的筛选条件无效',
  'activity.unavailable': '此视图无法读取活动',
  'activity.invalidTitle': '无法显示这个活动视图',
  'activity.unavailableTitle': '活动记录不可用',
} satisfies Record<string, string>

/** Activity view translation keys. */
export type SpaceActivityKey = keyof typeof zh

/** English activity view copy. */
export const en = {
  'activity.invalidFilters': 'The filters for this activity view are invalid.',
  'activity.unavailable': 'Activity is unavailable in this view.',
  'activity.invalidTitle': 'This activity view cannot be shown',
  'activity.unavailableTitle': 'Activity is unavailable',
} satisfies Record<SpaceActivityKey, string>
