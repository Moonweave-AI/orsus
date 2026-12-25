/** Space Gantt view Web dictionaries. */

/** Locale namespace owned by the Space Gantt view. */
export const GANTT_NS = 'space-gantt'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'gantt.label': '甘特视图',
  'gantt.empty': '数据库中符合此视图的记录会在这里按开始日期到结束日期排成进度条。',
  'gantt.emptyTitle': '此视图里还没有记录',
  'gantt.blockedTitle': '无法绘制这个甘特视图',
  'gantt.count': '{count} 条记录',
  'gantt.untitled': '未命名',
  'gantt.undated': '无日期',
  'gantt.span': '{start} 至 {due}',
  'gantt.invalid': '此甘特视图缺少开始、结束或依赖配置',
  'gantt.missingDates': '开始或结束日期属性不可用',
  'gantt.missingDependencies': '依赖属性不可用',
  'gantt.critical': '关键路径',
  'gantt.cycle': '依赖有循环，关键路径不含循环中的任务',
  'gantt.today': '今天',
  'gantt.zoomIn': '放大',
  'gantt.zoomOut': '缩小',
  'gantt.jumpToday': '转到今天',
  'gantt.open': '打开{name}',
  'gantt.bar': '{name}，{start} 至 {due}',
  'gantt.dependencyWarning': '改期后与“{name}”的依赖冲突',
  'gantt.saveFailed': '无法保存更改，已保留原日期',
  'gantt.savePartial': '开始日期已保存，结束日期未保存',
  'gantt.saveDismiss': '关闭',
  'gantt.readOnly': '此视图不能保存改期',
  'gantt.keyboardHint': '聚焦任务条后按左右方向键，可将其前后移动一天',
} satisfies Record<string, string>

/** Space Gantt view locale key union. */
export type SpaceGanttKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'gantt.label': 'Gantt view',
  'gantt.empty': 'Records of the database that match this view show here as bars from their start date to their due date.',
  'gantt.emptyTitle': 'No records in this view',
  'gantt.blockedTitle': 'This Gantt view cannot be drawn',
  'gantt.count': '{count} records',
  'gantt.untitled': 'Untitled',
  'gantt.undated': 'No dates',
  'gantt.span': '{start} to {due}',
  'gantt.invalid': 'This Gantt view is missing its start, due, or dependency configuration.',
  'gantt.missingDates': 'The start or due date property is unavailable.',
  'gantt.cycle': 'Dependencies contain a cycle. The critical path omits the cycle.',
  'gantt.missingDependencies': 'The dependency property is unavailable.',
  'gantt.critical': 'Critical path',
  'gantt.today': 'Today',
  'gantt.zoomIn': 'Zoom in',
  'gantt.zoomOut': 'Zoom out',
  'gantt.jumpToday': 'Go to today',
  'gantt.open': 'Open {name}',
  'gantt.bar': '{name}, {start} to {due}',
  'gantt.dependencyWarning': 'Rescheduling conflicts with {name}',
  'gantt.saveFailed': 'The change was not saved. The previous dates are kept.',
  'gantt.savePartial': 'The start date was saved. The due date was not.',
  'gantt.saveDismiss': 'Dismiss',
  'gantt.readOnly': 'This view cannot save a reschedule.',
  'gantt.keyboardHint': 'Focus a bar and press the left or right arrow key to move it one day.',
} satisfies Record<SpaceGanttKey, string>
