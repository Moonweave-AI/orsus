/** Space list view Web dictionaries. */

/** Locale namespace owned by the Space list view. */
export const LIST_NS = 'space-list'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'list.label': '列表视图',
  'list.title': '标题',
  'list.untitled': '未命名',
  'list.empty': '数据库中符合此视图的记录会在这里逐行列出。',
  'list.emptyTitle': '此视图里还没有记录',
  'list.count': '{count} 条记录',
  'list.groupBy': '分组依据',
  'list.groupNone': '不分组',
  'list.noValue': '无值',
  'list.unassigned': '未指派',
  'list.groupToggle': '{name}，{count} 条记录',
  'list.subtasks': '子任务',
  'list.subtasksShow': '展开子任务：{name}',
  'list.subtasksHide': '收起子任务：{name}',
  'list.columns': '列',
  'list.columnsChooser': '选择显示的列',
  'list.cellChange': '更改{column}：{name}',
  'list.saveFailed': '无法保存更改，已保留原值。',
  'list.saveDismiss': '关闭提示',
  'list.system.status': '状态',
  'list.system.assignee': '负责人',
  'status.draft': '草稿',
  'status.queued': '排队中',
  'status.running': '运行中',
  'status.waiting': '等待中',
  'status.paused': '已暂停',
  'status.failed': '失败',
  'status.rework': '返工',
  'status.review': '待评审',
  'status.done': '已完成',
  'status.cancelled': '已取消',
} satisfies Record<string, string>

/** Space list view locale key union. */
export type SpaceListKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'list.label': 'List view',
  'list.title': 'Title',
  'list.untitled': 'Untitled',
  'list.empty': 'Records of the database that match this view are listed here as rows.',
  'list.emptyTitle': 'No records in this view',
  'list.count': '{count} records',
  'list.groupBy': 'Group by',
  'list.groupNone': 'No grouping',
  'list.noValue': 'No value',
  'list.unassigned': 'Unassigned',
  'list.groupToggle': '{name}, {count} records',
  'list.subtasks': 'Subtasks',
  'list.subtasksShow': 'Show subtasks of {name}',
  'list.subtasksHide': 'Hide subtasks of {name}',
  'list.columns': 'Columns',
  'list.columnsChooser': 'Choose visible columns',
  'list.cellChange': 'Change {column} of {name}',
  'list.saveFailed': 'The change was not saved. The previous value is kept.',
  'list.saveDismiss': 'Dismiss',
  'list.system.status': 'Status',
  'list.system.assignee': 'Assignee',
  'status.draft': 'Draft',
  'status.queued': 'Queued',
  'status.running': 'Running',
  'status.waiting': 'Waiting',
  'status.paused': 'Paused',
  'status.failed': 'Failed',
  'status.rework': 'Rework',
  'status.review': 'In review',
  'status.done': 'Done',
  'status.cancelled': 'Cancelled',
} satisfies Record<SpaceListKey, string>
