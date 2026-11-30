/** Activity-row sentences of the work actions, keyed by the Host's text keys. */

/** Simplified Chinese sentences. */
export const activityZh = {
  'activity.block.created': '创建了时间块“{title}”', 'activity.block.deleted': '删除了时间块“{title}”', 'activity.block.updated': '修改了时间块“{title}”',
  'activity.label.created': '创建了标签“{name}”', 'activity.label.deleted': '删除了标签“{name}”', 'activity.label.recolored': '更改了标签“{name}”的颜色', 'activity.label.renamed': '把标签“{from}”改名为“{to}”',
  'activity.milestone.created': '创建了里程碑“{title}”', 'activity.milestone.deleted': '删除了里程碑“{title}”', 'activity.milestone.updated': '修改了里程碑“{title}”',
  'activity.project.archived': '归档了项目“{name}”', 'activity.project.created': '创建了项目“{name}”', 'activity.project.deleted': '删除了项目“{name}”', 'activity.project.purged': '永久删除了项目“{name}”',
  'activity.project.renamed': '把项目“{from}”改名为“{to}”', 'activity.project.restored': '恢复了项目“{name}”', 'activity.project.updated': '修改了项目“{name}”（{fields}）',
  'activity.task.canceled': '取消了 {id}', 'activity.task.created': '创建了 {id}“{title}”', 'activity.task.deleted': '删除了 {id}', 'activity.task.merged': '把 {from} 合并到 {into}',
  'activity.task.moved': '把 {id} 移到“{project}”', 'activity.task.purged': '永久删除了 {id}', 'activity.task.restored': '恢复了 {id}', 'activity.task.updated': '修改了 {id}（{fields}）',
  'activity.view.created': '保存了视图“{name}”', 'activity.view.deleted': '删除了视图“{name}”', 'activity.view.renamed': '把视图“{from}”改名为“{to}”', 'activity.view.updated': '更新了视图“{name}”',
} as const

/** English sentences. */
export const activityEn: Record<keyof typeof activityZh, string> = {
  'activity.block.created': 'created the time block "{title}"', 'activity.block.deleted': 'deleted the time block "{title}"', 'activity.block.updated': 'changed the time block "{title}"',
  'activity.label.created': 'created the label "{name}"', 'activity.label.deleted': 'deleted the label "{name}"', 'activity.label.recolored': 'changed the color of the label "{name}"', 'activity.label.renamed': 'renamed the label "{from}" to "{to}"',
  'activity.milestone.created': 'created the milestone "{title}"', 'activity.milestone.deleted': 'deleted the milestone "{title}"', 'activity.milestone.updated': 'changed the milestone "{title}"',
  'activity.project.archived': 'archived the project "{name}"', 'activity.project.created': 'created the project "{name}"', 'activity.project.deleted': 'deleted the project "{name}"', 'activity.project.purged': 'permanently deleted the project "{name}"',
  'activity.project.renamed': 'renamed the project "{from}" to "{to}"', 'activity.project.restored': 'restored the project "{name}"', 'activity.project.updated': 'changed the project "{name}" ({fields})',
  'activity.task.canceled': 'canceled {id}', 'activity.task.created': 'created {id} "{title}"', 'activity.task.deleted': 'deleted {id}', 'activity.task.merged': 'merged {from} into {into}',
  'activity.task.moved': 'moved {id} to "{project}"', 'activity.task.purged': 'permanently deleted {id}', 'activity.task.restored': 'restored {id}', 'activity.task.updated': 'changed {id} ({fields})',
  'activity.view.created': 'saved the view "{name}"', 'activity.view.deleted': 'deleted the view "{name}"', 'activity.view.renamed': 'renamed the view "{from}" to "{to}"', 'activity.view.updated': 'updated the view "{name}"',
}
