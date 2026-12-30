/**
 * `sidebarFiles` namespace dictionaries, and the namespace's declaration.
 *
 * The failure lines name what the tree could not list, one code each, because a
 * directory that is gone, one outside the workspace, and a path that is not a
 * directory each suggest a different next step.
 *
 * The namespace merge lives with its key set so that any module naming
 * `TranslateNS<'sidebarFiles'>` or `PropsLocale<'sidebarFiles'>` needs only this
 * file, whichever entry a program loads first.
 */
import type {} from '@moonweaveai/orsus-client-ui-slots'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** File-tree type name, guide entry, row states, and failure lines. */
    sidebarFiles: SidebarFilesKey
  }
}

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  'shortcut.noSession': '请先选择会话',
  'type.label': '文件',
  'guide.title': '工作区文件',
  'guide.description': '浏览会话工作区的文件',
  loading: '正在读取…',
  empty: '空目录',
  emptyBody: '这个目录里的文件和文件夹会显示在这里。',
  retry: '重试',
  failedTitle: '无法读取目录',
  truncated: '条目太多，只显示了一部分。',
  noWorkspace: '此会话没有工作区',
  noWorkspaceBody: '会话的工作目录中的文件会显示在这里。',
  reload: '重新读取',
  autoRefresh: '自动刷新',
  'autoRefresh.enable': '开启自动刷新',
  'autoRefresh.disable': '关闭自动刷新',
  'entry.other': '这不是文件或目录，没法打开。',
  'error.notFound': '这个目录不在了。可能已被移动或删除。',
  'error.outsideWorkspace': '这个目录在工作区之外，侧栏不会读取它。',
  'error.notDirectory': '这不是一个目录。',
  'error.unavailable': '无法读取这个文件夹，请检查连接后重试',
  filter: '筛选文件夹与文件…',
  filterLabel: '筛选文件',
  noMatches: '没有匹配的条目',
  noMatchesBody: '筛选只查找已展开目录中的文件。',
  clearFilter: '清除筛选',
  'folder.back': '返回文件树',
  'folder.path': '文件夹路径',
  'folder.items': '{count} 项',
  'row.toggle': '展开或收起 {name}',
  'location.host': '本机',
  'location.ssh': 'SSH · {host}',
  'location.environment': '智能体电脑',
  'location.environmentNamed': '智能体电脑 · {name}',
  chooseFolder: '选择文件夹',
  'status.refreshing': '正在刷新',
  'status.offline': '离线，上次读取于 {time}',
  'status.offlineNoTime': '离线，显示上次读取内容',
} satisfies Record<string, string>

/** Files dictionary key union. */
export type SidebarFilesKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  'shortcut.noSession': 'Select a session first',
  'type.label': 'Files',
  'guide.title': 'Workspace files',
  'guide.description': 'Browse files in this session\'s workspace',
  loading: 'Reading…',
  empty: 'Empty directory',
  emptyBody: 'Files and folders in this directory are listed here.',
  retry: 'Retry',
  failedTitle: 'The directory could not be read',
  truncated: 'Too many entries, showing only some of them.',
  noWorkspace: 'No workspace for this session',
  noWorkspaceBody: 'Files in the working directory of a session are listed here.',
  reload: 'Reload',
  autoRefresh: 'Auto refresh',
  'autoRefresh.enable': 'Enable auto refresh',
  'autoRefresh.disable': 'Disable auto refresh',
  'entry.other': 'Not a file or a directory, so it cannot be opened.',
  'error.notFound': 'That directory is gone. It may have been moved or deleted.',
  'error.outsideWorkspace': 'That directory is outside the workspace, so the sidebar will not read it.',
  'error.notDirectory': 'That is not a directory.',
  'error.unavailable': 'Could not read this folder. Check the connection and try again.',
  filter: 'Filter folders & files…',
  filterLabel: 'Filter files',
  noMatches: 'No matching entries',
  noMatchesBody: 'The filter searches files in the folders opened so far.',
  clearFilter: 'Clear filter',
  'folder.back': 'Back to the file tree',
  'folder.path': 'Folder path',
  'folder.items': '{count} items',
  'row.toggle': 'Expand or collapse {name}',
  'location.host': 'This computer',
  'location.ssh': 'SSH · {host}',
  'location.environment': 'Agent computer',
  'location.environmentNamed': 'Agent computer · {name}',
  chooseFolder: 'Choose folder',
  'status.refreshing': 'Refreshing',
  'status.offline': 'Offline, last read {time}',
  'status.offlineNoTime': 'Offline, showing last read',
} satisfies Record<SidebarFilesKey, string>
