/** Locale bundles for the shell executor's settings page. */

import type { SettingsFormLabels } from '@moonweaveai/orsus-client-ui-primitives'

/** Locale keys the page renders. */
export type ShellSettingsLocaleKey =
  | 'title' | 'description' | 'executor' | 'bash' | 'pwsh'
  | 'sandboxAndApproval' | 'sessionPermissions' | 'secretRead' | 'secretReadAbsent'
  | 'timeoutMs' | 'timeoutMsHint' | 'maxOutputBytes' | 'maxOutputBytesHint'
  | 'overridden' | 'reset' | 'readOnly' | 'unavailable' | 'unavailableTitle'
  | 'save' | 'saving' | 'saveFailed' | 'invalidNumber'

/** English copy. */
export const en: Record<ShellSettingsLocaleKey, string> = {
  title: 'Shell',
  executor: 'Command shell',
  bash: 'Bash',
  pwsh: 'PowerShell',
  sandboxAndApproval: 'Sandbox and approval',
  sessionPermissions: 'Set by Session permissions',
  secretRead: 'Secret read protection',
  secretReadAbsent: 'Not available for PowerShell: commands can read key files on this computer.',
  description: 'Limit how long each command may run and how much it may output.',
  timeoutMs: 'Time limit per command (ms)',
  timeoutMsHint: 'A command that runs longer is stopped.',
  maxOutputBytes: 'Output limit (bytes)',
  maxOutputBytesHint: 'Longer output is saved to a temporary file.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailableTitle: 'These settings are not available',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
  invalidNumber: 'Enter a number, or leave blank to use the default.',
}

/** Simplified Chinese copy. */
export const zh: Record<ShellSettingsLocaleKey, string> = {
  title: '终端',
  executor: 'Shell',
  bash: 'Bash',
  pwsh: 'PowerShell',
  sandboxAndApproval: '沙箱与命令审批',
  sessionPermissions: '由会话权限决定',
  secretRead: '机密读取保护',
  secretReadAbsent: 'PowerShell 暂不支持：命令能读到本机的密钥文件。',
  description: '限制每条命令最多能跑多久、最多输出多少内容。',
  timeoutMs: '命令超时（毫秒）',
  timeoutMsHint: '单条命令允许运行多久，超时即终止。',
  maxOutputBytes: '输出上限（字节）',
  maxOutputBytesHint: '超出的部分会存到临时文件里。',
  overridden: '已覆盖',
  reset: '恢复默认',
  readOnly: '本部署的设置为只读。',
  unavailableTitle: '这些设置暂时不可用',
  unavailable: '该插件当前未加载，暂时无法配置。',
  save: '保存',
  saving: '保存中…',
  saveFailed: '本部署没有接受这些值，已保留供你修改。',
  invalidNumber: '请填数字；留空表示使用默认值。',
}

/**
 * The form frame's copy, read from this page's dictionary.
 * @param t - the page's locale reader.
 * @returns the labels the shared settings form renders.
 */
export function formLabels(t: (key: ShellSettingsLocaleKey) => string): SettingsFormLabels {
  return {
    unavailableTitle: t('unavailableTitle'), unavailable: t('unavailable'), readOnly: t('readOnly'),
    saveFailed: t('saveFailed'), save: t('save'), saving: t('saving'),
  }
}
