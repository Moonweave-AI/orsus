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
} satisfies Record<ApprovalKey, string>
