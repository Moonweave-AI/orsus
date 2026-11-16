/** Organization chart Web dictionaries. */

/** Locale namespace owned by the organization chart. */
export const NS = 'org-chart'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'panel': '组织图',
  'nav': '组织架构',
  'pluginSummary': '按圈子查看成员、角色、心跳和自主权，并打开常驻智能体档案。',
  'page.loading': '正在加载组织图',
  'page.retry': '重试',
  'page.refresh': '刷新',
  'page.back': '返回组织图',
  'page.empty': '还没有圈子',
  'circle.select': '查看 {name}',
  'circle.list': '圈子',
  'circle.members': '{name} 的成员',
  'circle.roles': '角色 {names}',
  'circle.parent': '上级 {name}',
  'circle.membersEmpty': '没有你可以查看的成员',
  'member.coordinator': '协调人',
  'member.human': '成员',
  'member.openProfile': '打开 {name} 的档案',
  'autonomy.level': 'L{level}',
  'heartbeat.running': '运行中',
  'heartbeat.idle': '空闲',
  'heartbeat.warning': '需要关注',
  'warning.paused': '已暂停',
  'warning.budget-exceeded': '已超支',
  'warning.budget-near': '将超支',
  'profile.unavailable': '档案不可用，请启用常驻智能体档案插件',
  'error.unauthenticated': '请先以空间成员身份登录',
  'error.forbidden': '此 Space 成员无法查看该组织。',
  'error.generic': '无法加载组织图，请稍后重试',
  'error.transport': '无法连接本机服务，请稍后重试',
} satisfies Record<string, string>

/** Organization chart locale key union. */
export type OrgChartKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'panel': 'Organization',
  'nav': 'Org chart',
  'pluginSummary': 'See circles with members, roles, heartbeat, and autonomy, and open a resident profile.',
  'page.loading': 'Loading organization',
  'page.retry': 'Retry',
  'page.refresh': 'Refresh',
  'page.back': 'Back to organization',
  'page.empty': 'No circles yet.',
  'circle.select': 'View {name}',
  'circle.list': 'Circles',
  'circle.members': 'Members of {name}',
  'circle.roles': 'Roles {names}',
  'circle.parent': 'Parent {name}',
  'circle.membersEmpty': 'No members you can view.',
  'member.coordinator': 'Coordinator',
  'member.human': 'Member',
  'member.openProfile': 'Open {name}\'s profile',
  'autonomy.level': 'L{level}',
  'heartbeat.running': 'Running',
  'heartbeat.idle': 'Idle',
  'heartbeat.warning': 'Needs attention',
  'warning.paused': 'Paused',
  'warning.budget-exceeded': 'Over budget',
  'warning.budget-near': 'Near budget',
  'profile.unavailable': 'The profile is unavailable. Enable the resident profile plugin.',
  'error.unauthenticated': 'Sign in as a Space member first.',
  'error.forbidden': 'This Space member cannot view the organization.',
  'error.generic': 'Could not load the organization. Try again later',
  'error.transport': 'Could not reach the local service. Try again later.',
} satisfies Record<OrgChartKey, string>
