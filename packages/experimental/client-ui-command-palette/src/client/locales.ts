/** Typed localization dictionaries for the command palette. */

/** Dictionary namespace owned by the command palette. */
export const NS = 'command-palette' as const

/** Chinese dictionary. */
export const zh = {
  title: '命令面板',
  placeholder: '输入以跳转、新建、运行命令或搜索',
  'aria.search': '搜索命令、页面与会话',
  'aria.clear': '清除搜索内容',
  'aria.filters': '按类别筛选',
  'aria.results': '结果',
  'filter.all': '全部',
  'section.navigate': '跳转',
  'section.create': '新建',
  'section.commands': '命令',
  'section.search': '搜索',
  'empty.title': '没有匹配结果',
  'empty.description': '换个关键词，或切换到“全部”。',
  searching: '正在搜索…',
  'error.run': '该项未能执行，请重试。',
  'error.search': '部分搜索来源不可用，结果可能不完整。',
  'hint.navigate': '移动',
  'hint.select': '选择',
  'hint.filter': '切换类别',
  'hint.close': '关闭',
  'key.esc': 'Esc',
  'key.tab': 'Tab',
  'item.navigate.conversation': '会话',
  'item.navigate.conversation.desc': '返回当前会话',
  'item.navigate.panel.desc': '打开此页面',
  'item.create.session': '新建会话',
  'item.create.session.desc': '开始一段新的对话',
  'item.command.sidebar': '切换侧边栏',
  'item.command.sidebar.desc': '展开或收起左侧导航',
  'item.search.session.desc': '会话',
  'command.palette.label': '命令面板',
  'command.palette.description': '跳转、新建、运行命令或搜索',
}

/** English dictionary with the same keys. */
export const en: Record<keyof typeof zh, string> = {
  title: 'Command palette',
  placeholder: 'Jump, create, run a command, or search',
  'aria.search': 'Search commands, pages and sessions',
  'aria.clear': 'Clear search',
  'aria.filters': 'Filter by section',
  'aria.results': 'Results',
  'filter.all': 'All',
  'section.navigate': 'Navigate',
  'section.create': 'Create',
  'section.commands': 'Commands',
  'section.search': 'Search',
  'empty.title': 'No matching results',
  'empty.description': 'Try another query or switch to All.',
  searching: 'Searching…',
  'error.run': 'That item could not run. Try again.',
  'error.search': 'Some search sources are unavailable; results may be incomplete.',
  'hint.navigate': 'Navigate',
  'hint.select': 'Select',
  'hint.filter': 'Section',
  'hint.close': 'Close',
  'key.esc': 'Esc',
  'key.tab': 'Tab',
  'item.navigate.conversation': 'Conversation',
  'item.navigate.conversation.desc': 'Return to the current conversation',
  'item.navigate.panel.desc': 'Open this page',
  'item.create.session': 'New session',
  'item.create.session.desc': 'Start a new conversation',
  'item.command.sidebar': 'Toggle sidebar',
  'item.command.sidebar.desc': 'Show or hide the left navigation',
  'item.search.session.desc': 'Session',
  'command.palette.label': 'Command palette',
  'command.palette.description': 'Jump, create, run a command, or search',
}

/** Union of all localized key names. */
export type CommandPaletteKey = keyof typeof zh
