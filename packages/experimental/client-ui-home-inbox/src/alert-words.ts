/**
 * The words of a failed automation run's alert in the reader's language. The stored body holds one line per failed
 * step, `kind: detail`, where the detail is a code or a fixed English sentence.
 * @module
 */

const REASONS = [
  'invalid-event', 'no-route', 'duplicate', 'cooldown', 'daily-cap', 'token-cap', 'concurrency-limit', 'paused', 'lifecycle',
  'autonomy-cap', 'quiet-hours', 'interrupted', 'declined', 'request-expired', 'not-started', 'stopped', 'blocked', 'step-cap',
  'page-not-written', 'loop', 'no-access', 'no-connection', 'cancelled',
] as const

/** Sentences the automation engine records, by the code that words them. */
const SENTENCES: Readonly<Record<string, (typeof REASONS)[number]>> = {
  'Orsus stopped before the agent finished': 'interrupted',
  'a step the agent needed was declined': 'declined',
  'the request to you lapsed without an answer': 'request-expired',
  'the agent did not start on it': 'not-started',
  'the agent was stopped': 'stopped',
  'the agent was not allowed to start its turn': 'blocked',
  'the agent reached its step limit before finishing': 'step-cap',
  'the agent finished, but the page got nothing new': 'page-not-written',
  'the daily run limit is reached, so the rule is paused': 'daily-cap',
  'overlap policy skip: an earlier run is still active': 'concurrency-limit',
  'interrupted by a restart before the run finished': 'interrupted',
  'cancelled by a newer run (overlap policy)': 'cancelled',
  'loop guard: the rule fired too often for this record': 'loop',
  'the authorizer no longer has access': 'no-access',
  'the authorizer may not use the connection': 'no-connection',
}

/** Copy of the alert reasons, spread into the Home and Inbox dictionaries. */
export const alertReasonsZh = {
  'alert.reason.invalid-event': '无法读取该事件',
  'alert.reason.no-route': '没有可接手的对象',
  'alert.reason.duplicate': '已经处理过',
  'alert.reason.cooldown': '距上次运行太近',
  'alert.reason.daily-cap': '已达每日上限',
  'alert.reason.token-cap': '已达用量上限',
  'alert.reason.concurrency-limit': '同时运行的任务太多',
  'alert.reason.paused': '已暂停',
  'alert.reason.lifecycle': '智能体暂时不可用',
  'alert.reason.autonomy-cap': '需要更多权限',
  'alert.reason.quiet-hours': '正处于免打扰时段',
  'alert.reason.interrupted': '智能体还没做完，Orsus 就停止了',
  'alert.reason.declined': '智能体需要的一步被拒绝了',
  'alert.reason.request-expired': '发给你的请求过期了，没有得到回答',
  'alert.reason.not-started': '智能体没有开始处理',
  'alert.reason.stopped': '智能体被停止了',
  'alert.reason.blocked': '智能体这一轮未被允许开始',
  'alert.reason.step-cap': '智能体达到了步数上限，没有做完',
  'alert.reason.page-not-written': '智能体结束了，但页面没有写入任何新内容',
  'alert.reason.loop': '规则对同一条记录触发得太频繁',
  'alert.reason.no-access': '授权这条规则的人已经没有访问权限',
  'alert.reason.no-connection': '授权这条规则的人不能使用该连接应用',
  'alert.reason.cancelled': '更新的一次运行替代了本次',
  'alert.reason.other': '有一次运行未完成',
}

/** English copy of the alert reasons. */
export const alertReasonsEn: Record<keyof typeof alertReasonsZh, string> = {
  'alert.reason.invalid-event': 'The event could not be read',
  'alert.reason.no-route': 'No one could take it',
  'alert.reason.duplicate': 'It was already done',
  'alert.reason.cooldown': 'It ran too recently',
  'alert.reason.daily-cap': 'The daily limit is reached',
  'alert.reason.token-cap': 'The usage limit is reached',
  'alert.reason.concurrency-limit': 'Too many runs at the same time',
  'alert.reason.paused': 'It is paused',
  'alert.reason.lifecycle': 'The agent is not available',
  'alert.reason.autonomy-cap': 'It needs more permission',
  'alert.reason.quiet-hours': 'It is quiet hours',
  'alert.reason.interrupted': 'Orsus stopped before the agent finished',
  'alert.reason.declined': 'A step the agent needed was declined',
  'alert.reason.request-expired': 'The request to you lapsed without an answer',
  'alert.reason.not-started': 'The agent did not start on it',
  'alert.reason.stopped': 'The agent was stopped',
  'alert.reason.blocked': 'The agent was not allowed to start its turn',
  'alert.reason.step-cap': 'The agent reached its step limit before finishing',
  'alert.reason.page-not-written': 'The agent finished, but the page got nothing new',
  'alert.reason.loop': 'The rule fired too often for this record',
  'alert.reason.no-access': 'The person who authorized the rule no longer has access',
  'alert.reason.no-connection': 'The person who authorized the rule may not use the connected app',
  'alert.reason.cancelled': 'A newer run replaced this one',
  'alert.reason.other': 'A run did not finish',
}

/**
 * Plain words for the diagnostics of a failed automation run.
 * @param t - translator of a dictionary that holds the alert reasons.
 * @param body - recorded lines, each `kind: detail`.
 * @returns the text to show; codes and fixed sentences are translated, and other written explanations are kept.
 */
export function alertText(t: (key: keyof typeof alertReasonsZh) => string, body: string): string {
  const lines = body.split('\n').map((line) => {
    const detail = line.trim().replace(/^[a-z0-9-]+: /, '')
    const code = SENTENCES[detail] ?? SENTENCES[line.trim()] ?? (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(detail) ? detail : undefined)
    if (code === undefined) return line
    const known = REASONS.find(reason => reason === code)
    return t(known === undefined ? 'alert.reason.other' : `alert.reason.${known}`)
  })
  return [...new Set(lines)].join('\n')
}
