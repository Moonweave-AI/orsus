import { defineDict } from '../../i18n/index.ts'

defineDict('settings2', {
  title: 'Settings', close: 'Close settings', openConfig: 'Open config file',
  'nav.account': 'Account & usage', 'nav.appearance': 'Appearance', 'nav.autonomy': 'Autonomy', 'nav.privacy': 'Privacy', 'nav.general': 'General', 'nav.models': 'Models', 'nav.plugins': 'Built-in plugins', 'nav.presets': 'Agent presets', 'nav.shortcuts': 'Shortcuts',
  'stat.tokens': 'Total tokens', 'stat.peak': 'Peak day', 'stat.longest': 'Longest task', 'stat.streakMax': 'Longest streak', 'stat.streak': 'Current streak', 'unit.min': 'min', 'unit.day': 'days',
  activity: 'Token activity', 'range.daily': 'Daily', 'range.weekly': 'Weekly', 'range.total': 'Total', loading: 'Reading usage…',
  autonomy: 'Autonomy', autonomyDesc: 'How far agents may go before they ask you.', approvals: 'Approvals', approvalsDesc: 'Which actions pause for your approval.',
  privacy: 'Privacy', privacyDesc: 'What leaves this device.', 'p.usage': 'Share anonymous usage data', 'p.usageDesc': 'Counts of features used. Never conversation content.', 'p.crash': 'Send crash reports', 'p.crashDesc': 'Stack traces without file contents.', 'p.index': 'Index workspaces for search', 'p.indexDesc': 'Stays on this device.',
  'preset.pr-general': 'Balanced assistant for everyday work.', 'preset.pr-research': 'Reads and cites; never edits files.', 'preset.pr-review': 'Reviews diffs and leaves comments.', 'preset.pr-support': 'Answers customers with the team voice.',
  presetCreator: 'Create with Creator', presetCreatorDesc: 'Describe the agent you need; Creator drafts the preset in a conversation.',
}, {
  title: '设置', close: '关闭设置', openConfig: '打开配置文件',
  'nav.account': '账号与用量统计', 'nav.appearance': '外观', 'nav.autonomy': '自主程度', 'nav.privacy': '隐私', 'nav.general': '通用设置', 'nav.models': '模型', 'nav.plugins': '内置插件', 'nav.presets': 'Agent 预设', 'nav.shortcuts': '快捷键',
  'stat.tokens': '累计 Token 数', 'stat.peak': 'Token 使用峰值', 'stat.longest': '最长任务用时', 'stat.streakMax': '最长连续天数', 'stat.streak': '当前连续天数', 'unit.min': '分钟', 'unit.day': '天',
  activity: 'Token 活动', 'range.daily': '每天', 'range.weekly': '每周', 'range.total': '累计总量', loading: '正在读取用量…',
  autonomy: '自主程度', autonomyDesc: '智能体在询问你之前可以做到哪一步。', approvals: '审批', approvalsDesc: '哪些操作需要暂停等你批准。',
  privacy: '隐私', privacyDesc: '哪些数据会离开这台设备。', 'p.usage': '分享匿名使用数据', 'p.usageDesc': '只统计功能使用次数，不含对话内容。', 'p.crash': '发送崩溃报告', 'p.crashDesc': '只含堆栈，不含文件内容。', 'p.index': '为工作区建立搜索索引', 'p.indexDesc': '仅保存在这台设备上。',
  'preset.pr-general': '适合日常工作的均衡助手。', 'preset.pr-research': '阅读并引用资料，从不修改文件。', 'preset.pr-review': '审查改动并留下评论。', 'preset.pr-support': '以团队口吻回复客户。',
  presetCreator: '用 Creator 创建', presetCreatorDesc: '描述你需要的智能体，Creator 在对话中起草预设。',
})
