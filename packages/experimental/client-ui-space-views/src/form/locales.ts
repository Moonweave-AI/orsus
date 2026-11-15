/** Form view copy. */

/** Locale namespace registered for the form renderer. */
export const FORM_NS = 'space-form'

/** Simplified Chinese form copy. Notices of one or two sentences omit a trailing period. */
export const zh = {
  'form.label': '表单',
  'form.invalid': '此表单无法打开',
  'form.policy.members': '只有空间成员可以提交',
  'form.policy.guests': '空间成员和访客可以提交',
  'form.policy.publicLink': '登录后能打开此表单的人都可以提交',
  'form.publicLinkNote': '未登录的人不能提交',
  'form.title': '标题',
  'form.submit': '提交',
  'form.submitting': '正在提交',
  'form.saved': '已保存回复',
  'form.withheld': '已保存回复。自动化没有运行，再次提交会更新同一次回复',
  'form.automationsFailed': '已保存回复。自动化没有运行，再次提交会重试自动化',
  'form.partial': '有些字段没有保存，再次提交会重试同一次回复',
  'form.cancelled': '已取消提交，再次提交会继续同一次回复',
  'form.forbidden': '你不能向此表单添加回复',
  'form.notFound': '此表单不可用',
  'form.conflict': '这次回复与上次尝试不一致，再次提交会开始一次新的回复',
  'form.invalidRequest': '无法保存这次回复',
  'form.limit': '此表单超过了配置的上限',
  'form.unavailable': '现在不能提交',
  'form.rateLimited': '提交过于频繁，请稍后再试',
  'form.interrupted': '提交没有完成，再次提交会继续同一次回复',
  'form.signIn': '请先以空间成员身份登录',
  'form.unavailableFields': '{count} 个字段不可用',
  'form.automations': '保存后会运行 {count} 个自动化',
} satisfies Record<string, string>

/** Form translation keys. */
export type SpaceFormKey = keyof typeof zh

/** English form copy. */
export const en = {
  'form.label': 'Form',
  'form.invalid': 'This form cannot be opened.',
  'form.policy.members': 'Only space members can respond.',
  'form.policy.guests': 'Space members and guests can respond.',
  'form.policy.publicLink': 'Anyone signed in who can open this form can respond.',
  'form.publicLinkNote': 'People who are not signed in cannot respond.',
  'form.title': 'Title',
  'form.submit': 'Submit',
  'form.submitting': 'Submitting',
  'form.saved': 'Response saved.',
  'form.withheld': 'Response saved. Automations did not run, and submitting again updates this response.',
  'form.automationsFailed': 'Response saved. Automations did not run. Submit again to retry them.',
  'form.partial': 'Some fields were not saved. Submit again to retry the same response.',
  'form.cancelled': 'Submission cancelled. Submit again to continue.',
  'form.forbidden': 'You cannot add a response to this form.',
  'form.notFound': 'This form is unavailable.',
  'form.conflict': 'This response does not match the earlier attempt. Submit again to start a new one.',
  'form.invalidRequest': 'This response cannot be saved.',
  'form.limit': 'This form exceeds its configured limits.',
  'form.unavailable': 'Submission is unavailable.',
  'form.rateLimited': 'Too many submissions. Try again later.',
  'form.interrupted': 'The submission did not finish. Submit again to continue the same response.',
  'form.signIn': 'Sign in as a space member to respond.',
  'form.unavailableFields': '{count} fields are unavailable.',
  'form.automations': '{count} automations run after a response is saved.',
} satisfies Record<SpaceFormKey, string>
