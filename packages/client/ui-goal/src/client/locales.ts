/** `goal` namespace dictionaries. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'rounds.progress': '目标轮次用量',
  'rounds.count': '第 {started} 轮，共 {total} 轮',
  'action.complete': '标记目标已完成',
  'action.error': '目标操作失败，请重试',
  'activation.error': '无法读取目标状态：{message}',
  'phase.active': '进行中的目标',
  'phase.active.unknown': '目标',
  'phase.active.disarmed': '已暂停的目标',
  'phase.paused': '已暂停的目标',
  'phase.blocked': '受阻的目标',
  'phase.complete': '已完成的目标',
  'objective.aria': '目标内容',
  'commandInput.aria': '指令输入',
  'action.save': '保存目标',
  'action.cancel': '取消编辑',
  'action.pause': '暂停目标',
  'action.resume': '继续目标',
  'action.continue': '继续',
  'action.edit': '编辑目标',
  'action.clear': '移除目标',
  'action.more': '更多目标操作',
  'confirm.cancel': '取消',
  'confirm.clear.description': '移除后，智能体将停止继续执行此目标',
  'confirm.clear.action': '确认移除',
} satisfies Record<string, string>

/** The goal namespace key union. */
export type GoalKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'rounds.progress': 'Goal round usage',
  'rounds.count': '{started} of {total} rounds',
  'action.complete': 'Mark goal complete',
  'action.error': 'Could not update the goal. Try again.',
  'activation.error': 'Could not read goal status: {message}',
  'phase.active': 'Ongoing Goal',
  'phase.active.unknown': 'Goal',
  'phase.active.disarmed': 'Inactive Goal',
  'phase.paused': 'Paused Goal',
  'phase.blocked': 'Blocked Goal',
  'phase.complete': 'Completed Goal',
  'objective.aria': 'Goal objective',
  'commandInput.aria': 'Command input',
  'action.save': 'Save goal',
  'action.cancel': 'Cancel edit',
  'action.pause': 'Pause goal',
  'action.resume': 'Resume goal',
  'action.continue': 'Resume',
  'action.edit': 'Edit goal',
  'action.clear': 'Remove goal',
  'action.more': 'More goal actions',
  'confirm.cancel': 'Cancel',
  'confirm.clear.description': 'The assistant will stop pursuing this goal once it is removed.',
  'confirm.clear.action': 'Confirm removal',
} satisfies Record<GoalKey, string>
