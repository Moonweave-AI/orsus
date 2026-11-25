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
import type {} from '@moonweaveai/dsh-client-ui-slots'

declare module '@moonweaveai/dsh-client-ui-slots' {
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
  truncated: '条目太多，只显示了一部分。',
  noWorkspace: '这个会话没有工作区目录。',
  reload: '重新读取',
  autoRefresh: '自动刷新',
  'autoRefresh.enable': '开启自动刷新',
  'autoRefresh.disable': '关闭自动刷新',
  'entry.other': '这不是文件或目录，没法打开。',
  'error.notFound': '这个目录不在了。可能已被移动或删除。',
  'error.outsideWorkspace': '这个目录在工作区之外，侧栏不会读取它。',
  'error.notDirectory': '这不是一个目录。',
  'error.unavailable': '读取失败：{message}',
  'space.title': '文件夹与文件预览',
  'space.subtitle': '{name} · 支持代码、Markdown、Excel/CSV、Word、PDF、HTML、图片与日志原生预览',
  'space.breadcrumb': '当前位置',
  'space.home': '空间',
  'space.files': '文件与预览',
  'space.mounts': '已挂载目录',
  'space.manageMounts': '管理挂载目录',
  'space.discuss': '在原生会话中讨论此文件',
  'space.noMounts': '此空间暂无挂载目录',
  'space.directory': '目录树',
  'space.fileCount': '{count} 个文件',
  'space.directoryFailed': '无法读取此目录',
  filter: '筛选文件夹与文件…',
  filterLabel: '筛选文件',
  noMatches: '没有匹配的条目',
  'space.preview': '文件预览',
  'space.fileFailed': '无法读取此文件',
  'space.selectFile': '选择文件以预览',
  'space.previewUnavailable': '文件预览暂不可用',
  'space.unavailable': '当前空间不可用',
  'space.retry': '重试',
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
  truncated: 'Too many entries, showing only some of them.',
  noWorkspace: 'This session has no workspace directory.',
  reload: 'Reload',
  autoRefresh: 'Auto refresh',
  'autoRefresh.enable': 'Enable auto refresh',
  'autoRefresh.disable': 'Disable auto refresh',
  'entry.other': 'Not a file or a directory, so it cannot be opened.',
  'error.notFound': 'That directory is gone. It may have been moved or deleted.',
  'error.outsideWorkspace': 'That directory is outside the workspace, so the sidebar will not read it.',
  'error.notDirectory': 'That is not a directory.',
  'error.unavailable': 'Read failed: {message}',
  'space.title': 'Folders & File Preview',
  'space.subtitle': '{name} · Native preview for Code, Markdown, Excel/CSV, Office, PDF, HTML, Images & Logs',
  'space.breadcrumb': 'Current location',
  'space.home': 'Space',
  'space.files': 'Files',
  'space.mounts': 'Mounted folders',
  'space.manageMounts': 'Manage mounts',
  'space.discuss': 'Discuss in Conversation',
  'space.noMounts': 'This Space has no mounted folders',
  'space.directory': 'Explorer',
  'space.fileCount': 'Files ({count})',
  'space.directoryFailed': 'Could not read this folder',
  filter: 'Filter folders & files…',
  filterLabel: 'Filter files',
  noMatches: 'No matching entries',
  'space.preview': 'File preview',
  'space.fileFailed': 'Could not read this file',
  'space.selectFile': 'Select a file to preview',
  'space.previewUnavailable': 'File preview is unavailable',
  'space.unavailable': 'The current Space is unavailable',
  'space.retry': 'Retry',
} satisfies Record<SidebarFilesKey, string>
