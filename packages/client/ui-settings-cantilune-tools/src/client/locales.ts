/** Typed copy for native Cantilune plugin status and capabilities. */
import type { CantilunePluginGroup, NativePluginStatus } from './inventory.ts'

/** Dictionary keys owned by the companion cards. */
export type NativePluginLocaleKey = `${CantilunePluginGroup}.${'title' | 'description' | 'details'}`
  | `status.${NativePluginStatus}` | 'hostEntries' | 'enabled' | 'disabled' | 'phase.pending' | 'phase.loading'
  | 'phase.active' | 'phase.failed' | 'phase.unloading' | 'phase.unknown' | 'refresh' | 'loadFailed' | 'scopeHint' | 'absentHint' | 'staleHint' | 'tools'

/** English card copy. */
export const en: Record<NativePluginLocaleKey, string> = {
  tools: 'Tools',
  'space.title': 'Cantilune spaces and projects',
  'space.description': 'Manage logical spaces, projects, and formal project plans.',
  'space.details': 'Read and organize logical spaces, link existing project resources, and draft or activate project plans. Project bindings preserve existing file permissions.',
  'content.title': 'Cantilune content',
  'content.description': 'Find, read, edit, and organize authorized workspace content.',
  'content.details': 'Use explicit content references and pinned revisions to read pages, apply block edits, and organize content. Files and external providers retain their own access rules.',
  'work.title': 'Cantilune tasks and review',
  'work.description': 'Plan and assign tasks, track transitions, and record independent reviews.',
  'work.details': 'Manage business tasks, dependencies, assignments, and formal plans across execution attempts. Completion requires independent acceptance; runtime goals do not accept tasks.',
  'agency.title': 'Cantilune agent execution',
  'agency.description': 'Dispatch and observe native attempts and submit candidate artifacts.',
  'agency.details': 'Start authorized task attempts with explicit inputs and project bindings, observe their actual runtime, and submit existing candidate artifacts for review. Assignment, execution, and acceptance remain separate.',
  'status.loading': 'Loading status',
  'status.unavailable': 'Status unavailable',
  'status.notConfigured': 'Not configured',
  'status.disabled': 'Disabled',
  'status.active': 'Active',
  'status.starting': 'Starting',
  'status.failed': 'Failed',
  'status.unloading': 'Stopping',
  'status.inactive': 'Not active',
  hostEntries: 'Host entries', enabled: 'Enabled', disabled: 'Disabled',
  'phase.pending': 'Pending', 'phase.loading': 'Loading', 'phase.active': 'Active',
  'phase.failed': 'Failed', 'phase.unloading': 'Stopping', 'phase.unknown': 'No active lifecycle reported',
  refresh: 'Refresh status', loadFailed: 'Could not read the current Host plugin status. Refresh to try again.',
  scopeHint: 'These entries control native Cantilune tool availability. Other configured tools, filesystem access, and approval rules remain governed by the Session composition and current permissions.',
  absentHint: 'This capability group has no configured entry in the current Host profile.',
  staleHint: 'These entries reflect the last completed read; their current status is unconfirmed.',
}

/** Chinese card copy. */
export const zh: Record<NativePluginLocaleKey, string> = {
  tools: '工具',
  'space.title': 'Cantilune 空间与项目',
  'space.description': '管理逻辑空间、项目和正式项目计划。',
  'space.details': '读取和整理逻辑空间，关联已有项目资源，起草或激活项目计划。项目绑定保留既有文件权限。',
  'content.title': 'Cantilune 内容',
  'content.description': '查找、读取、编辑和整理获授权的工作空间内容。',
  'content.details': '通过明确的内容引用与固定修订读取页面、应用块编辑和整理内容。文件与外部提供方保留各自的访问规则。',
  'work.title': 'Cantilune 任务与审核',
  'work.description': '规划和分配任务，跟踪状态转换并记录独立审核。',
  'work.details': '跨执行尝试管理业务任务、依赖、分配和正式计划。完成任务需要独立验收；运行时目标不会验收任务。',
  'agency.title': 'Cantilune 代理执行',
  'agency.description': '派发和观察原生执行尝试，提交候选产物。',
  'agency.details': '使用明确的输入与项目绑定启动获授权任务尝试，观察真实运行时，并提交已有候选产物供审核。分配、执行与验收相互独立。',
  'status.loading': '正在读取状态', 'status.unavailable': '状态不可用', 'status.notConfigured': '未配置',
  'status.disabled': '已停用', 'status.active': '运行中', 'status.starting': '正在启动',
  'status.failed': '失败', 'status.unloading': '正在停止', 'status.inactive': '未运行',
  hostEntries: 'Host 条目', enabled: '已启用', disabled: '已停用',
  'phase.pending': '等待中', 'phase.loading': '正在加载', 'phase.active': '运行中',
  'phase.failed': '失败', 'phase.unloading': '正在停止', 'phase.unknown': '未报告活动生命周期',
  refresh: '刷新状态', loadFailed: '无法读取 Host 插件的当前状态，请刷新重试',
  scopeHint: '这些条目控制 Cantilune 原生工具的可用性。其他已配置工具、文件系统访问及审批规则仍由 Session 组合与当前权限决定。',
  absentHint: '当前 Host 配置中没有此能力分组的条目。',
  staleHint: '这些条目来自上次成功读取，当前状态尚未确认',
}
