/** `settings.permission` namespace dictionaries (the Permission row's copy). */

import {
  permissionPresetDefaultDescriptions, permissionPresetDefaultLabels,
} from '@moonweaveai/orsus-permission-presets/client'

/** Locale namespace shared by both current-session permission pickers. */
export const PERMISSION_ACCESS_NS = 'permission.access'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'title': '权限',
  'description': '选择新会话的默认权限模式',
  'page.title': '默认权限',
  'page.description': '智能体无需询问就能做的事。',
  'loading': '加载中',
  'unavailable': '不可用',
  'preset.readOnly': '请求批准',
  'preset.workspaceWrite': '帮我批准',
  'preset.fullAccess': '完全访问权限',
  'preset.readOnly.description': '读取、搜索和工作区内的操作直接进行，其余先问你',
  'preset.workspaceWrite.description': 'Agent 自行判断和批准，仅对检测到的风险操作请求批准',
  'preset.fullAccess.description': '可以不受限制地访问互联网和电脑上的任何文件',
  'badge.recommended': '推荐',
  'badge.highRisk': '高风险',
  'confirm.title': '确认启用完全访问权限？',
  'confirm.description': '启用完全访问权限后，新会话将可以不受限制地访问互联网和电脑上的任何文件，不再弹出确认步骤。仅建议在你信任后续任务时使用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全访问权限',
} satisfies Record<string, string>

/** The settings.permission namespace key union. */
export type PermissionSettingsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'title': 'Permission',
  'description': 'Choose the default permission mode for new sessions',
  'page.title': 'Default permission',
  'page.description': 'What agents can do without asking.',
  'loading': 'Loading',
  'unavailable': 'Unavailable',
  'preset.readOnly': permissionPresetDefaultLabels['preset.readOnly'],
  'preset.workspaceWrite': permissionPresetDefaultLabels['preset.workspaceWrite'],
  'preset.fullAccess': permissionPresetDefaultLabels['preset.fullAccess'],
  'preset.readOnly.description': permissionPresetDefaultDescriptions['preset.readOnly.description'],
  'preset.workspaceWrite.description': permissionPresetDefaultDescriptions['preset.workspaceWrite.description'],
  'preset.fullAccess.description': permissionPresetDefaultDescriptions['preset.fullAccess.description'],
  'badge.recommended': 'Recommended',
  'badge.highRisk': 'High risk',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access gives new sessions unrestricted access to the internet and any file on your computer without approval prompts. Only use it when you trust subsequent tasks.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionSettingsKey, string>

/** Simplified Chinese dictionary for the current-session popup gate. */
export const accessZh = {
  'mode': '访问模式，当前：{name}',
  'source.workspaceDefault': '继承自工作区默认',
  'source.agentOverride': '继承自智能体覆盖',
  'source.sessionOverride': '当前会话覆盖',
  'close': '关闭',
  'preset.readOnly': '请求批准',
  'preset.workspaceWrite': '帮我批准',
  'preset.fullAccess': '完全访问权限',
  'preset.readOnly.description': '读取、搜索和工作区内的操作直接进行，其余先问你',
  'preset.workspaceWrite.description': 'Agent 自行判断和批准，仅对检测到的风险操作请求批准',
  'preset.fullAccess.description': '可以不受限制地访问互联网和电脑上的任何文件',
  'badge.recommended': '推荐',
  'badge.highRisk': '高风险',
  'confirm.title': '确认启用完全访问权限？',
  'confirm.description': '启用完全访问权限后，智能体将可以不受限制地访问互联网和电脑上的任何文件，不再弹出确认步骤。仅建议在你信任当前任务时使用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全访问权限',
  'auto.label': '自动审查',
  'auto.badge': 'EXP',
  'auto.description': '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
  'auto.confirm.title': '确认启用自动审查（实验）？',
  'auto.confirm.description': '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
  'auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
  'auto.confirm.enable': '启用自动审查',
} satisfies Record<string, string>

/** Current-session popup-gate key union. */
export type PermissionAccessKey = keyof typeof accessZh

/** English dictionary for the current-session popup gate. */
export const accessEn = {
  'mode': 'Access mode, current: {name}',
  'source.workspaceDefault': 'From workspace default',
  'source.agentOverride': 'From agent override',
  'source.sessionOverride': 'Session override',
  'close': 'Close',
  'preset.readOnly': permissionPresetDefaultLabels['preset.readOnly'],
  'preset.workspaceWrite': permissionPresetDefaultLabels['preset.workspaceWrite'],
  'preset.fullAccess': permissionPresetDefaultLabels['preset.fullAccess'],
  'preset.readOnly.description': permissionPresetDefaultDescriptions['preset.readOnly.description'],
  'preset.workspaceWrite.description': permissionPresetDefaultDescriptions['preset.workspaceWrite.description'],
  'preset.fullAccess.description': permissionPresetDefaultDescriptions['preset.fullAccess.description'],
  'badge.recommended': 'Recommended',
  'badge.highRisk': 'High risk',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access gives the agent unrestricted access to the internet and any file on your computer without confirmation steps. Only use it when you trust the current task.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
  'auto.label': 'Auto review',
  'auto.badge': 'EXP',
  'auto.description': 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
  'auto.confirm.title': 'Enable Auto review (experimental)?',
  'auto.confirm.description': 'Auto review runs without a sandbox. Before every native tool call and PTC inner call, the same model as the current agent reviews whether to allow it; you approve or reject each call it denies. This feature is experimental, can falsely allow or deny actions, and uses additional tokens.',
  'auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'auto.confirm.enable': 'Enable Auto review',
} satisfies Record<PermissionAccessKey, string>
