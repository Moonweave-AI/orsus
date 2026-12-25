/** Locale bundles for the agent-preset hero chip, header label, and management section. */

import { guideEn, guideZh, type PresetGuideKey } from './guide-locales.ts'

/** Locale keys these surfaces render. */
export type AgentPresetSettingsKey =
  | PresetGuideKey
  | 'builtInGroup'
  | 'customGroup'
  | 'seatHint'
  | 'seatLocked'
  | 'headerHint'
  | 'nav'
  | 'sectionIntro'
  | 'loadingPresets'
  | 'retry'
  | 'loadFailedTitle'
  | 'loadFailedBody'
  | 'emptyTitle'
  | 'emptyBody'
  | 'setDefault'
  | 'view'
  | 'presetStandardName'
  | 'presetStandardDescription'
  | 'presetPtcName'
  | 'presetPtcDescription'
  | 'presetMinimalName'
  | 'presetMinimalDescription'
  | 'presetCordisName'
  | 'presetCordisDescription'
  | 'inUse'
  | 'noDescription'
  | 'brokenBadge'
  | 'switchRefused'
  | 'standardUnavailable'
  | 'close'
  | 'creatorDraft'
  | 'presetActions'
  | 'duplicatePreset'
  | 'editPreset'
  | 'deletePreset'
  | 'reviewDeletion'
  | 'reviewDeletionDescription'
  | 'presetPrompt.duplicate'
  | 'presetPrompt.edit'
  | 'presetPrompt.override'
  | 'presetPrompt.delete'
  | 'presetPrompt.create'
  | 'newPreset'
  | 'presetName'
  | 'presetDescription'
  | 'presetInstructions'
  | 'reviewPreset'
  | 'reviewPresetDescription'
  | 'savePreset'
  | 'savePresetFailed'
  | 'editManaged'
  | 'copyName'
  | 'deleteManagedDescription'
  | 'instructionsDescription'
  | 'presetTools'
  | 'presetDefaults'
  | 'presetTool.read'
  | 'presetTool.edit'
  | 'presetTool.search'
  | 'cancel'
  | 'createPlugin'
  | 'createPluginDescription'
  | 'createPluginChecking'
  | 'createPluginUnavailable'
  | 'createPluginMissing'

/** English copy. */
export const en: Record<AgentPresetSettingsKey, string> = {
  ...guideEn,
  builtInGroup: 'Built-in', customGroup: 'Custom',
  sectionIntro: 'Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to Orsus.',
  loadingPresets: 'Loading presets…',
  retry: 'Retry',
  loadFailedTitle: 'Presets did not load',
  loadFailedBody: 'Orsus could not read the preset list: {error}',
  emptyTitle: 'No presets to choose from',
  emptyBody: 'A preset sets an agent’s tools and how it works. None is available in this setup.',

  seatHint: 'Choose the session preset for your new task',
  seatLocked: 'This Session uses a dedicated session preset',
  headerHint: 'The session preset chosen when this task started',
  nav: 'Session presets',

  setDefault: 'Set as new task default',
  view: 'View configuration',

  presetStandardName: 'Standard mode',
  presetStandardDescription:
    'Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed.',
  presetPtcName: 'PTC mode',
  presetPtcDescription:
    'Includes all Standard mode capabilities. Better suited to tasks that call tools in batches and then filter, organize, deduplicate, count, or summarize the results.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',
  presetCordisName: 'Creator mode',
  presetCordisDescription:
    'Customize Orsus through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.',

  inUse: 'New task default',

  noDescription: 'No description.',
  brokenBadge: 'Failed to load',

  switchRefused: 'Could not switch to {name}: {reason}',
  standardUnavailable: 'Standard mode is unavailable. Restore it or choose another available mode.',

  close: 'Close',

  creatorDraft: 'Let the agent help me create a session preset',
  presetActions: 'Actions for {name}',
  duplicatePreset: 'Duplicate',
  editPreset: 'Edit with Creator',
  deletePreset: 'Delete preset',
  reviewDeletion: 'Open in Creator',
  reviewDeletionDescription: 'Open a Creator draft to review removing {name} from the profile.',
  'presetPrompt.duplicate': 'Help me duplicate the agent preset with ID {id}. Inspect its loaded declaration and ask for a new unique ID and name before editing the profile. Keep the original preset and the current default unchanged.',
  'presetPrompt.edit': 'Help me edit the custom agent preset with ID {id}. Inspect its loaded declaration and ask what I want to change before editing the profile.',
  'presetPrompt.override': 'Help me customize the built-in agent preset with ID {id} in this profile. Inspect its loaded declaration and ask what I want to change. Prepare a profile-local override that leaves the shipped preset declaration intact, and ask before applying it.',
  'presetPrompt.delete': 'Help me remove the custom agent preset with ID {id} from this profile. First confirm that the ID is custom and is not the default, then check for references. Describe the exact changes and ask before applying them.',
  'presetPrompt.create': 'Help me author a custom agent preset for this profile from the following requirements. Check the tools, model, and permission options in this profile and ask before applying the configuration.\n\n{spec}',
  newPreset: 'New session preset',
  presetName: 'Name',
  presetDescription: 'Description',
  presetInstructions: 'Instructions',
  reviewPreset: 'Open in Creator',
  reviewPresetDescription: 'Creator uses these fields to draft a preset and checks which models, permissions, and tools this profile supports.',
  savePreset: 'Save preset',
  savePresetFailed: 'Could not save. Copy your edits before reopening the form to load the latest settings.',
  editManaged: 'Edit preset',
  copyName: 'Copy of {name}',
  deleteManagedDescription: 'Remove {name} from this profile?',
  instructionsDescription: 'These instructions are added to the system prompt in sessions that use this preset.',
  presetTools: 'Tools',
  presetDefaults: 'The session uses its usual model and permission settings.',
  'presetTool.read': 'Read files',
  'presetTool.edit': 'Edit files',
  'presetTool.search': 'Search files',
  cancel: 'Cancel',
  createPlugin: 'Let the agent create a plugin',
  createPluginDescription: 'Opens a session in Creator mode',
  createPluginChecking: 'Checking whether Creator mode is available',
  createPluginUnavailable: 'Temporarily unavailable. Reopen this menu to retry',
  createPluginMissing: 'Creator mode is not included in this configuration',

}

/** Simplified Chinese copy. */
export const zh: Record<AgentPresetSettingsKey, string> = {
  ...guideZh,
  builtInGroup: '内置', customGroup: '自定义',
  sectionIntro: '选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 Orsus 的能力用「创造模式」。',
  loadingPresets: '正在读取预设…',
  retry: '重试',
  loadFailedTitle: '预设没有加载出来',
  loadFailedBody: 'Orsus 未能读取预设列表：{error}',
  emptyTitle: '没有可选的预设',
  emptyBody: '预设决定智能体可用的工具和工作方式。当前配置中没有可用的预设。',

  seatHint: '选择新任务使用的会话预设',
  seatLocked: '此会话使用专用会话预设',
  headerHint: '本任务的会话预设，在任务开始时确定',
  nav: '会话预设',

  setDefault: '设为新任务默认',
  view: '查看配置',

  presetStandardName: '标准模式',
  presetStandardDescription: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  presetPtcName: 'PTC 模式',
  presetPtcDescription: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  presetMinimalName: '极简模式',
  presetMinimalDescription: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  presetCordisName: '创造模式',
  presetCordisDescription: '用对话定制 Orsus：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',

  inUse: '新任务默认',

  noDescription: '暂无描述。',
  brokenBadge: '加载失败',

  switchRefused: '无法切换到「{name}」：{reason}',
  standardUnavailable: '标准模式不可用，请恢复该模式或选择其他可用模式。',

  close: '关闭',

  creatorDraft: '让 Agent 帮我创建会话预设',
  presetActions: '{name}的操作',
  duplicatePreset: '复制',
  editPreset: '用 Creator 编辑',
  deletePreset: '删除预设',
  reviewDeletion: '在 Creator 中打开',
  reviewDeletionDescription: '打开 Creator 草稿，确认如何从配置中移除「{name}」。',
  'presetPrompt.duplicate': '请帮我复制 ID 为 {id} 的 Agent 预设。先查看当前载入的声明，询问新的唯一 ID 和名称，再修改配置。保留原预设和当前默认值。',
  'presetPrompt.edit': '请帮我编辑 ID 为 {id} 的自定义 Agent 预设。先查看当前载入的声明，询问我要修改哪些内容，再修改配置。',
  'presetPrompt.override': '请帮我在当前配置中自定义 ID 为 {id} 的内置 Agent 预设。先查看当前载入的声明，并询问我要修改哪些内容。准备仅影响当前配置的覆盖项，保留产品随附的预设声明，并在应用前征求确认。',
  'presetPrompt.delete': '请帮我从当前配置中移除 ID 为 {id} 的自定义 Agent 预设。先核实它是自定义预设且并非默认预设，再检查是否有其他引用。说明具体修改内容，并在应用前征求确认。',
  'presetPrompt.create': '请根据以下要求帮我为当前配置编写自定义 Agent 预设。核实当前配置可用的工具、模型和权限选项，并在应用配置前征求确认。\n\n{spec}',
  newPreset: '新建会话预设',
  presetName: '名称',
  presetDescription: '描述',
  presetInstructions: '指令',
  reviewPreset: '在 Creator 中打开',
  reviewPresetDescription: 'Creator 会用这些内容起草预设，并核实当前配置支持的模型、权限和工具。',
  savePreset: '保存预设',
  savePresetFailed: '无法保存。请先复制已输入的内容，再重新打开表单以加载最新设置。',
  editManaged: '编辑预设',
  copyName: '{name}的副本',
  deleteManagedDescription: '从当前配置删除「{name}」？',
  instructionsDescription: '会追加到使用此预设的会话的系统提示词中。',
  presetTools: '工具',
  presetDefaults: '会话沿用当前模型和权限设置。',
  'presetTool.read': '读取文件',
  'presetTool.edit': '编辑文件',
  'presetTool.search': '搜索',
  cancel: '取消',
  createPlugin: '让 Agent 创建插件',
  createPluginDescription: '在创造模式中打开会话',
  createPluginChecking: '正在确认创造模式是否可用',
  createPluginUnavailable: '暂时不可用，请重新打开菜单重试',
  createPluginMissing: '当前配置未提供创造模式',

}

// The resolution itself is the shared fold in `orsus-agent-preset-registry/display`,
// re-exported here so every surface in this plugin reads one path; the
// Settings plugin list inlines the same fold over this plugin's dictionaries.
export { isBuiltInPreset, presetDisplayText } from '@moonweaveai/orsus-agent-preset-registry/display'
export type { PresetDisplaySource, PresetDisplayText } from '@moonweaveai/orsus-agent-preset-registry/display'
