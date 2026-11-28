/** `approval` namespace dictionaries. */

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  waiting: '等待审批',
  denied: '当前无权审批此请求。',
  failed: '未能提交审批结果。请重试。',
  'detail.aria': '审批详情',
  escalation: '工具 {toolName} 请求审批',
  reject: '拒绝',
  allowOnce: '允许一次',
  scope: '允许范围',
  'scope.once': '仅此一次',
  'key.escape': 'Esc',
  'key.enter': '↵',
  'key.commandEnter': '⌘↵',
  'risk.high': '高风险',
  'risk.medium': '中风险',
  'risk.low': '低风险',
  'what.commands': '将在你的电脑上运行命令。',
  'what.files': '将修改工作区中的文件。',
  'what.network': '将访问互联网。',
  'what.other': '将使用工具 {toolName}。',
  'resolved.allowed': '{time} 已允许 {toolName}（你）',
  'resolved.rejected': '{time} 已拒绝 {toolName}（你）',
  'resolved.dismiss': '关闭审批记录',
} satisfies Record<string, string>

/** Approval dictionary key union. */
export type ApprovalKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  waiting: 'Waiting for approval',
  denied: 'You no longer have access to this approval.',
  failed: 'The approval decision could not be sent. Try again.',
  'detail.aria': 'Approval details',
  escalation: 'Tool {toolName} requests approval',
  reject: 'Reject',
  allowOnce: 'Allow once',
  scope: 'Approval scope',
  'scope.once': 'This request only',
  'key.escape': 'Esc',
  'key.enter': '↵',
  'key.commandEnter': '⌘↵',
  'risk.high': 'High risk',
  'risk.medium': 'Medium risk',
  'risk.low': 'Low risk',
  'what.commands': 'Runs a command on your computer.',
  'what.files': 'Changes files in your workspace.',
  'what.network': 'Reads from the internet.',
  'what.other': 'Uses the {toolName} tool.',
  'resolved.allowed': 'Allowed {toolName} at {time} (you)',
  'resolved.rejected': 'Rejected {toolName} at {time} (you)',
  'resolved.dismiss': 'Dismiss approval record',
} satisfies Record<ApprovalKey, string>
