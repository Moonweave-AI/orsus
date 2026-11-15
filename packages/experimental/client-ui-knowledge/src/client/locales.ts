/** Typed English and Chinese copy for the knowledge question mode. */

import type {} from '@moonweaveai/dsh-client-ui-slots'

/** Knowledge locale namespace. */
export const NS = 'knowledge' as const

/** Chinese dictionary and key source. */
export const zh = {
  'aria.question': '知识提问',
  'aria.answer': '回答',
  'aria.citations': '引用',
  ask: '提问',
  asking: '正在提问',
  save: '保存为页面',
  task: '创建任务',
  saved: '已保存为页面',
  taskCreated: '已创建任务',
  empty: '写下问题后再提问',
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
} satisfies Record<string, string>

/** Knowledge dictionary keys. */
export type KnowledgeKey = keyof typeof zh

/** English dictionary checked against the Chinese keys. */
export const en = {
  'aria.question': 'Knowledge question',
  'aria.answer': 'Answer',
  'aria.citations': 'Citations',
  ask: 'Ask',
  asking: 'Asking',
  save: 'Save as page',
  task: 'Make task',
  saved: 'Saved as a page.',
  taskCreated: 'Task created.',
  empty: 'Write a question first.',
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
} satisfies Record<KnowledgeKey, string>

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Knowledge question mode copy. */
    knowledge: KnowledgeKey
  }
}
