/** Typed English and Chinese copy for the knowledge question mode. */

import type {} from '@moonweaveai/cantilune-client-ui-slots'

/** Knowledge locale namespace. */
export const NS = 'knowledge' as const

/** Chinese dictionary and key source. */
export const zh = {
  'aria.question': '知识提问',
  'aria.answer': '回答',
  'aria.citations': '引用',
  assistant: 'Cantilune',
  asking: '正在阅读你的 Space…',
  'empty.title': '就这个 Space 提问',
  'empty.body': '回答会引用你 Space 中的页面、会话和记忆。',
  try: '试着问问',
  'example.onboarding': '企业管理员为什么在引导流程中停滞？',
  'example.launch': 'Atlas 2.0 发布的计划是什么？',
  'example.expenses': '超过 200 美元的报销谁来批准？',
  hint: '按 Enter 提问',
  followUp: '继续追问',
  clear: '新对话',
  none: 'Space 中没有找到匹配的来源。换个说法试试。',
  retry: '重试',
  sources: '来源 · {count}',
  'sources.sessionDisabled': '当前配置未启用会话全文搜索。',
  'source.page': '页面',
  'source.session': '会话',
  'source.fact': '事实',
  openPage: '打开页面',
  openTask: '打开任务',
  copy: '复制',
  copied: '已复制',
  'citation.jump': '查看来源 {number}',
  'error.open': '无法打开来源，请重试',
  'error.copy': '无法复制回答',

  save: '保存为页面',
  task: '转为任务',
  'error.generic': '无法完成，请重试',
  'error.unauthenticated': '请先以空间成员身份登录',
  'error.badQuestion': '问题无效，请缩短或改写',
  'error.badRequest': '请求无效，请重试',
  'error.unavailable': '暂时无法回答，请重试',
  'error.forbidden': '没有写入权限',
  'error.notFound': '找不到这次提问',
  'citation.page': '页面 {pageId}，修订 {revisionId}',
  'citation.session': '会话 {sessionId}，事件 {seq}',
  'citation.fact': '事实 {factId}',
  'entity.memory': '记忆',
  'entity.evidence': '证据',
  'entity.knowledge': '知识',
  'entity.open': '在知识提问中打开',
} satisfies Record<string, string>

/** Knowledge dictionary keys. */
export type KnowledgeKey = keyof typeof zh

/** English dictionary checked against the Chinese keys. */
export const en = {
  'aria.question': 'Knowledge question',
  'aria.answer': 'Answer',
  'aria.citations': 'Citations',
  assistant: 'Cantilune',
  asking: 'Reading your Space…',
  'empty.title': 'Ask about this Space',
  'empty.body': 'Answers cite pages, sessions, and memory in your Space.',
  try: 'Try asking',
  'example.onboarding': 'Why do enterprise admins stall in onboarding?',
  'example.launch': 'What is the plan for the Atlas 2.0 launch?',
  'example.expenses': 'Who approves expenses above $200?',
  hint: 'Press Enter to ask',
  followUp: 'Ask a follow-up',
  clear: 'New conversation',
  none: 'No matching sources were found in this Space. Try other words.',
  retry: 'Try again',
  sources: 'Sources · {count}',
  'sources.sessionDisabled': 'Full-text Session search is disabled in this profile.',
  'source.page': 'Page',
  'source.session': 'Session',
  'source.fact': 'Fact',
  openPage: 'Open page',
  openTask: 'Open task',
  copy: 'Copy',
  copied: 'Copied',
  'citation.jump': 'Show source {number}',
  'error.open': 'Could not open the source. Try again.',
  'error.copy': 'Could not copy the answer.',

  save: 'Save as page',
  task: 'Make task',
  'error.generic': 'Could not finish. Try again.',
  'error.unauthenticated': 'Sign in as a Space member.',
  'error.badQuestion': 'The question is not valid.',
  'error.badRequest': 'The request is not valid.',
  'error.unavailable': 'Knowledge answers are unavailable.',
  'error.forbidden': 'The page cannot be created.',
  'error.notFound': 'The question thread is unavailable.',
  'citation.page': 'Page {pageId}, revision {revisionId}',
  'citation.session': 'Session {sessionId}, event {seq}',
  'citation.fact': 'Fact {factId}',
  'entity.memory': 'Memory',
  'entity.evidence': 'Evidence',
  'entity.knowledge': 'Knowledge',
  'entity.open': 'Open in Knowledge',
} satisfies Record<KnowledgeKey, string>

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Knowledge question mode copy. */
    knowledge: KnowledgeKey
  }
}
